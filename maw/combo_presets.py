"""Local named AI workflows; only explicit task parameters are persisted."""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path
from threading import RLock

from send2trash import send2trash
from maw.asr_presets import preset_path, validate_preset_name
from maw.postprocess_resegment import normalize_max_chars
from maw.combo_validation import validate_requirements

SCHEMA = "maw.combo-preset.v1"
_LOCK = RLock()
_FIELDS = {"proofread", "resegment", "bold", "maxChars", "customPrompt", "generateComparison"}


def validate_parameters(raw: object) -> dict:
    if not isinstance(raw, dict) or set(raw) != _FIELDS:
        raise ValueError("Invalid workflow fields")
    for name in ("proofread", "resegment", "bold", "generateComparison"):
        if type(raw[name]) is not bool:
            raise ValueError("Workflow switches must be boolean")
    if not any(raw[k] for k in ("proofread", "resegment", "bold")):
        raise ValueError("Select at least one workflow task")
    if type(raw["maxChars"]) is not int:
        raise ValueError("Invalid maximum length")
    maximum = normalize_max_chars(raw["maxChars"])
    prompt = validate_requirements(raw["customPrompt"])
    return {"proofread": raw["proofread"], "resegment": raw["resegment"], "bold": raw["bold"],
            "maxChars": maximum, "customPrompt": prompt, "generateComparison": raw["generateComparison"]}


def _name(value: object) -> str:
    name = validate_preset_name(value)
    if name.casefold() in {"__proto__", "constructor", "prototype"}:
        raise ValueError("Invalid workflow name")
    return name


def _existing_path(root: Path, value: object) -> Path:
    name = _name(value)
    if value != name:
        raise ValueError("Workflow name is not canonical")
    expected = f"{name}.json"
    if not any(path.name == expected for path in root.iterdir()):
        raise FileNotFoundError("Workflow identity not found")
    return preset_path(root, name)


def _root(directory: Path, *, create: bool) -> Path:
    root = Path(directory)
    if root.is_symlink():
        raise ValueError("Workflow folder cannot be a symbolic link")
    if create:
        root.mkdir(parents=True, exist_ok=True)
    if root.exists() and not root.is_dir():
        raise ValueError("Workflow folder is not a directory")
    return root


def _read(path: Path) -> dict:
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 16000:
        raise ValueError("Invalid workflow file")
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Duplicate workflow key")
            result[key] = value
        return result
    try:
        document = json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=unique)
    except RecursionError as error:
        raise ValueError("Invalid workflow format") from error
    if not isinstance(document, dict) or set(document) != {"schema", "parameters"} or document["schema"] != SCHEMA:
        raise ValueError("Invalid workflow format")
    return validate_parameters(document["parameters"])


def list_presets(directory: Path) -> list[dict]:
    with _LOCK:
        root = _root(directory, create=False)
        if not root.exists():
            return []
        result = []
        for path in root.iterdir():
            if path.suffix.casefold() != ".json":
                continue
            try:
                if _name(path.stem) != path.stem or path.suffix != ".json":
                    raise ValueError("Noncanonical workflow filename")
                _read(path)
                valid = True
            except (OSError, UnicodeError, ValueError):
                valid = False
            result.append({"name": path.stem, "valid": valid})
        return sorted(result, key=lambda item: (item["name"].casefold(), item["name"]))


def read_preset(directory: Path, name: object) -> dict:
    with _LOCK:
        root = _root(directory, create=False)
        return _read(_existing_path(root, name))


def save_preset(directory: Path, name: object, parameters: object, *, overwrite: bool = False) -> str:
    safe_name, data = _name(name), validate_parameters(parameters)
    if type(overwrite) is not bool:
        raise ValueError("Overwrite confirmation must be boolean")
    with _LOCK:
        root = _root(directory, create=True)
        collisions = [path for path in root.iterdir() if path.name.casefold() == f"{safe_name}.json".casefold()]
        if collisions:
            if not overwrite or len(collisions) != 1:
                raise FileExistsError("Workflow name already exists")
            target = _existing_path(root, name)
            _read(target)  # Never replace a damaged or unrecognized file.
            safe_name = target.stem
        else:
            if overwrite:
                raise FileNotFoundError("Workflow to update was not found")
            target = preset_path(root, safe_name, allow_missing=True)
        text = json.dumps({"schema": SCHEMA, "parameters": data}, ensure_ascii=False, indent=2) + "\n"
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", prefix=".combo-", suffix=".tmp", dir=root, delete=False) as stream:
                temporary = Path(stream.name)
                stream.write(text)
                stream.flush()
                os.fsync(stream.fileno())
            if overwrite:
                os.replace(temporary, target)
            else:
                try:
                    os.link(temporary, target)
                except OSError:
                    if os.name != "nt":
                        raise
                    os.rename(temporary, target)
                if temporary.exists():
                    temporary.unlink()
        finally:
            if temporary is not None and temporary.exists():
                temporary.unlink()
        return safe_name


def delete_preset(directory: Path, name: object, *, confirmed: bool) -> None:
    if confirmed is not True:
        raise ValueError("Deletion requires confirmation")
    with _LOCK:
        root = _root(directory, create=False)
        path = _existing_path(root, name)
        _read(path)  # Preserve damaged files for recovery.
        send2trash(str(path))


def rename_preset(directory: Path, old: object, new: object) -> str:
    with _LOCK:
        data = read_preset(directory, old)
        name = save_preset(directory, new, data)
        # If moving the old file to Trash fails, both copies remain available.
        delete_preset(directory, old, confirmed=True)
        return name
