
"""Committed managed outputs: sibling staging + one no-replace directory rename."""

from __future__ import annotations

import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
from collections.abc import Iterable, Mapping
from dataclasses import dataclass

from maw.output_naming import sanitize_component
from maw.project_io import rebase_project_media


MANIFEST = "completion.json"
MAX_MANIFEST = 256 * 1024
_VALID_TASK = re.compile("[0-9a-f]{32}")
# One report per normalized step (eight distinct operations). Keep the
# original single-report receipt compatible and forbid arbitrary role names.
COMPARISON_ROLES = ("comparisonPath", *(f"comparisonPath{i}" for i in range(2, 9)))
OUTPUT_FILES = {
    "mosp": ("jsonPath", ".mosp"), "srt": ("srtPath", ".srt"),
    "video": ("videoPath", ".mp4"), "txt": ("txtPath", ".txt"),
}
PRIMARY_ROLES = {role for role, _ in OUTPUT_FILES.values()}
ASR_FILES = {"txtPath": ".txt", "asrReportPath": ".asr-differences.html", "asrSmartPath": ".smart.mosp",
             "asrSmartSrtPath": ".smart.srt",
             **{f"asrSource{i}Path": f".asr-{i}.mosp" for i in range(1, 7)},
             **{f"asrSubtitle{i}Path": f".asr-{i}.srt" for i in range(1, 7)}}
ARTIFACT_ROLES = frozenset({"jsonPath", "srtPath", "translatedSrtPath", "videoPath", "rawPath",
                            *COMPARISON_ROLES, *ASR_FILES})


@dataclass(frozen=True)
class Artifact:
    role: str
    source: Path
    filename: str
    digest: str


def result_directory(output: Path, task_id: str, *, suffix: str = "") -> Path:
    if not _VALID_TASK.fullmatch(task_id):
        raise ValueError("Invalid publication task identifier")
    stem = artifact_stem(output)[:90]
    ending = f"-{sanitize_component(suffix, 'result')}" if suffix else ""
    return output.resolve().parent / f"{stem}{ending}-MAW-{task_id}"


def artifact_stem(output: Path) -> str:
    return sanitize_component(output.stem, "subtitles")[:120]


def raw_filename(output: Path, *, local: bool) -> str:
    return artifact_stem(output) + (".local-debug.json" if local else ".asr-response.json")


def _safe_name(name: object) -> bool:
    return isinstance(name, str) and bool(name) and name not in (".", "..") and sanitize_component(name, "") == name


def output_filenames(raw: object, formats: list[str], base: Path, *, batch: bool) -> dict[str, str]:
    """Resolve only file names. User input never sets the task directory or extension."""
    if not isinstance(raw, Mapping):
        raise ValueError("文件名设置无效。")
    names = {}
    for key, value in raw.items():
        if key not in formats or key not in OUTPUT_FILES or not isinstance(value, str):
            raise ValueError("文件名设置无效。")
        role, suffix = OUTPUT_FILES[key]
        stem = value.strip()
        if stem.lower().endswith(suffix):
            stem = stem[:-len(suffix)].rstrip()
        if batch:
            stem = stem.replace("{name}", artifact_stem(base))
        if not _safe_name(stem) or not _safe_name(stem + suffix):
            raise ValueError("请输入有效的文件名，不要包含路径或特殊字符。")
        names[role] = stem + suffix
    return names


def _source_file(path: Path):
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_size <= 0
            or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise ValueError("Missing, empty or linked task artifact")
    return info


def directory_identity(path: Path) -> tuple[int, int]:
    """Reject symlinks and Windows junctions anywhere in the directory chain."""
    if not path.is_absolute():
        raise ValueError("Task directory is not absolute")
    for part in (*reversed(path.parents), path):
        info = part.lstat()
        if (not stat.S_ISDIR(info.st_mode)
                or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
            raise ValueError("Task directory includes a link or is not a directory")
    return info.st_dev, info.st_ino


def _assert_identity(path: Path, identity: tuple[int, int]) -> None:
    if directory_identity(path) != identity:
        raise ValueError("Task staging directory has been replaced")


def file_digest(path: Path) -> str:
    _source_file(path)
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def _same_file(before, after):
    return (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) == (
        after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns
    )


def _write_artifact(artifact: Artifact, destination: Path, final: Path, cancel) -> str:
    source = artifact.source
    before = _source_file(source)
    digest = hashlib.sha256()
    with source.open("rb") as current, destination.open("xb") as staged:
        if not _same_file(before, os.fstat(current.fileno())):
            raise RuntimeError("Task artifact changed before staging")
        if artifact.role == "jsonPath" or ASR_FILES.get(artifact.role, "").endswith(".mosp"):
            raw = current.read()
            if hashlib.sha256(raw).hexdigest() != artifact.digest:
                raise ValueError("Saved task project changed")
            value = json.loads(raw)
            if not isinstance(value, dict) or not ("tracks" in value or "segments" in value):
                raise ValueError("Task project is not a subtitle project")
            from maw.project import normalize_project

            normalize_project(value)
            rebased = rebase_project_media(value, final, source_project_path=source)
            serialized = (json.dumps(rebased, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")
            staged.write(serialized)
            digest.update(serialized)
        else:
            while block := current.read(1024 * 1024):
                if cancel():
                    raise PublicationCancelled("Publication cancelled")
                staged.write(block)
                digest.update(block)
            if digest.hexdigest() != artifact.digest:
                raise ValueError("Saved task artifact changed")
        if not _same_file(before, os.fstat(current.fileno())) or not _same_file(before, _source_file(source)):
            raise RuntimeError("Task artifact changed during staging")
        staged.flush()
        os.fsync(staged.fileno())
    if artifact.role in {"srtPath", "translatedSrtPath"} or ASR_FILES.get(artifact.role, "").endswith(".srt"):
        from maw.postprocess_io import read_srt

        read_srt(destination, strict=True)
    return digest.hexdigest()


class PublicationCancelled(RuntimeError):
    pass


def _sync_directory(directory: Path) -> None:
    if os.name != "nt":
        descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)


def _rename_no_replace(source: Path, target: Path) -> None:
    if os.name == "nt":
        # MoveFileEx without REPLACE_EXISTING or COPY_ALLOWED: never
        # overwrite a path that arrived after preflight; never copy piecewise.
        move = ctypes.WinDLL("kernel32", use_last_error=True).MoveFileExW
        move.argtypes = (ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_uint)
        move.restype = ctypes.c_int
        if not move(str(source), str(target), 8):  # MOVEFILE_WRITE_THROUGH
            raise ctypes.WinError(ctypes.get_last_error())
        return
    library = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "darwin":
        rename = getattr(library, "renamex_np", None)
        prefix = ()
        arguments = (os.fsencode(source), os.fsencode(target), 4)  # RENAME_EXCL
    else:
        rename = getattr(library, "renameat2", None)
        prefix = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int)
        arguments = (-100, os.fsencode(source), -100, os.fsencode(target), 1)  # RENAME_NOREPLACE
    if rename is None:
        raise OSError(errno.ENOTSUP, "Atomic no-replace directory publication is unavailable")
    rename.argtypes = prefix + (ctypes.c_char_p, ctypes.c_uint) if prefix else (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint)
    rename.restype = ctypes.c_int
    if rename(*arguments) != 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), str(target))


def committed_result(directory: Path, task_id: str, *, receipt_digest: str | None = None) -> dict[str, str]:
    """Recover only a complete validated receipt for this exact task."""
    path = directory / MANIFEST
    info = _source_file(path)
    if info.st_size > MAX_MANIFEST or directory.resolve() != directory or path.resolve() != path:
        raise ValueError("Invalid publication receipt")
    body = path.read_bytes()
    if receipt_digest is not None and hashlib.sha256(body).hexdigest() != receipt_digest:
        raise ValueError("Publication receipt differs from the committed intent")
    record = json.loads(body)
    if (not isinstance(record, dict) or record.get("schemaVersion") != 1 or record.get("state") != "committed"
            or record.get("taskId") != task_id or not isinstance(record.get("artifacts"), list)):
        raise ValueError("Publication receipt does not match the task")
    result = {"completionManifestPath": str(path)}
    filenames = {MANIFEST.casefold()}
    for artifact in record["artifacts"]:
        if not isinstance(artifact, dict):
            raise ValueError("Invalid publication artifact")
        role, name = artifact.get("role"), artifact.get("file")
        if role not in ARTIFACT_ROLES or role in result or not _safe_name(name) or name.casefold() in filenames:
            raise ValueError("Invalid or duplicate publication artifact")
        filenames.add(name.casefold())
        target = directory / name
        if target.stat().st_size != artifact.get("bytes") or file_digest(target) != artifact.get("sha256"):
            raise ValueError("Published artifact is missing or changed")
        result[role] = str(target)
    if PRIMARY_ROLES.isdisjoint(result) or set(p.name.casefold() for p in directory.iterdir()) != filenames:
        raise ValueError("Incomplete publication")
    return result


def publish(
    destination: Path,
    task_id: str,
    artifacts: Iterable[Artifact],
    *,
    partial: bool = False,
    cancel=lambda: False,
    begin_commit=lambda _digest: True,
    receipt_digest: str | None = None,
) -> Mapping[str, str]:
    """Never expose the final directory until all artifacts and receipt are durable.

    A committed receipt may outlive a crash before the ledger update. In that
    case resuming verifies the same directory rather than copying anything
    again. We do not delete or overwrite an existing destination.
    """
    if not _VALID_TASK.fullmatch(task_id) or not destination.is_absolute():
        raise ValueError("Invalid publication destination")
    if os.path.lexists(destination):
        if receipt_digest is None:
            raise FileExistsError("The delivery directory already exists.")
        return committed_result(destination, task_id, receipt_digest=receipt_digest)
    destination.parent.mkdir(parents=True, exist_ok=True)
    parent_id = directory_identity(destination.parent)
    prefix = f".maw-incomplete-{task_id}-"
    if sum(path.name.startswith(prefix) for path in destination.parent.iterdir()) >= 2:
        raise ValueError("Two earlier staging attempts remain. Move the matching incomplete folders aside before retrying.")
    pending = Path(tempfile.mkdtemp(prefix=prefix, dir=destination.parent))
    pending_id = directory_identity(pending)
    # A path cleanup in an attacker/user-replaced directory is not safe.
    # Failed staging remains inert and bounded; no unlink of any pathname.
    records = []
    roles, names = set(), {MANIFEST.casefold()}
    for artifact in artifacts:
        role, name = artifact.role, artifact.filename
        if cancel():
            raise PublicationCancelled("Publication cancelled")
        if role not in ARTIFACT_ROLES or role in roles or not _safe_name(name) or name.casefold() in names:
            raise ValueError("Invalid or duplicate artifact")
        _assert_identity(destination.parent, parent_id)
        _assert_identity(pending, pending_id)
        roles.add(role)
        names.add(name.casefold())
        staged = pending / name
        checksum = _write_artifact(artifact, staged, destination / name, cancel)
        records.append({"role": role, "file": name, "bytes": staged.stat().st_size, "sha256": checksum})
    if PRIMARY_ROLES.isdisjoint(roles):
        raise ValueError("A delivery needs at least one primary output")
    _assert_identity(destination.parent, parent_id)
    _assert_identity(pending, pending_id)
    receipt = pending / MANIFEST
    with receipt.open("x", encoding="utf-8", newline="\n") as handle:
        json.dump({"schemaVersion": 1, "taskId": task_id, "state": "committed",
                   "partial": partial, "artifacts": records}, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    _sync_directory(pending)
    digest = file_digest(receipt)
    committed_result(pending, task_id, receipt_digest=digest)
    if cancel() or not begin_commit(digest):
        raise PublicationCancelled("Publication cancelled")
    _assert_identity(destination.parent, parent_id)
    _assert_identity(pending, pending_id)
    _rename_no_replace(pending, destination)
    _sync_directory(destination.parent)
    return committed_result(destination, task_id, receipt_digest=digest)
