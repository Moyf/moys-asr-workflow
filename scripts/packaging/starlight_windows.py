"""Build a fresh-only, per-user 2.x Lite preview. Never publish, sign or install it."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[2]
PRODUCT_ID = "7CBE9B5C-03E2-4BC5-AB6C-40C22659A1C3"
PROGRAM = "MAW-Starlight"
PROG_ID = "Moyf.MAW.Starlight.Project"
INSTALL_MARKER = "starlight-install.json"
REQUIRED = {"MAW.exe", "_internal/base_library.zip", "_internal/assets/mose.ico", "bootstrap/get-pip.py", "bootstrap/python-3.11.9-embed-amd64.zip"}
EXCLUDED = {"ffmpeg.exe", "ffprobe.exe", "ffplay.exe", "server-editor-settings.json",
            "new-features.sqlite3", "model-cache", "asr-presets", INSTALL_MARKER, "maw-install.json"}


def metadata(version: str) -> str:
    if not re.fullmatch(r"2\.(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})-(?:beta|rc)\.[1-9]\d{0,3}", version, re.ASCII):
        raise ValueError("Expected a canonical 2.x beta or release candidate")
    return json.dumps({
        "schema": 1, "app_id": "{" + PRODUCT_ID + "}", "channel": "starlight-preview",
        "platform": "windows-x64", "version": version, "auto_install": False,
    }, separators=(",", ":"))


def payload(directory: Path) -> list[Path]:
    """Use the distribution, never a portable user's installation or a linked subtree."""
    files: list[Path] = []
    pending = [directory]
    while pending:
        path = pending.pop()
        info = path.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("Linked paths are not allowed in a preview")
        relative = path.relative_to(directory)
        if relative.parts:
            name = path.name.casefold()
            if (relative.parts[0] not in {"MAW.exe", "_internal", "bootstrap", "docs", "FAQ-常见问题.txt"}
                    or name.startswith(".") or name in EXCLUDED
                    or name.endswith((".key", ".env", ".pem", ".pfx", ".p12", ".mosp", ".db", ".sqlite"))
                    and relative.as_posix() not in {"_internal/certifi/cacert.pem", "_internal/assets/sample-project/sample.mosp"}
                    or any(c in name for c in '"{}:\r\n')):
                raise ValueError("Unexpected files in the Windows Lite build")
            if name.endswith(".mosp") and path.read_bytes() != (ROOT / "assets/sample-project/sample.mosp").read_bytes():
                raise ValueError("Not the repository sample project")
        if stat.S_ISDIR(info.st_mode):
            pending.extend(path.iterdir())
        elif stat.S_ISREG(info.st_mode):
            files.append(relative)
        else:
            raise ValueError("Expected a regular payload")
    if REQUIRED.difference(p.as_posix() for p in files):
        raise ValueError("Incomplete Windows Lite bundle")
    return sorted(files)


def stage_files(directory: Path, stage: Path, version: str) -> None:
    (stage / INSTALL_MARKER).write_text(metadata(version), encoding="ascii")
    lines = []
    for file in payload(directory):
        # Do not modify the source onedir. Portable packaging assigns its own name later.
        folder = str(file.parent).replace("/", "\\")
        destination = "{app}" + ("\\" + folder if folder != "." else "")
        source = str(file).replace("/", "\\")
        rename = '; DestName: "MAW-Starlight.exe"' if source == "MAW.exe" else ""
        lines.append(f'Source: "{{#Bundle}}\\{source}"; DestDir: "{destination}"{rename}; Flags: ignoreversion')
    (stage / "files.iss").write_text("\n".join(lines) + "\n", encoding="utf-8-sig", newline="\n")


def build(iscc: Path, output: Path) -> Path:
    directory = ROOT / "dist/MAW"
    version = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]["version"]
    metadata(version)
    output.mkdir(parents=True, exist_ok=True)
    setup = output / f"MAW-Starlight-Lite-Windows-x64-v{version}-Setup.exe"
    if setup.exists():
        raise FileExistsError("An installer already exists")
    with tempfile.TemporaryDirectory(dir=output) as scratch:
        stage = Path(scratch).resolve()
        stage_files(directory, stage, version)
        subprocess.run([str(iscc), "/Qp", f"/O{stage}", f"/DVersion={version}", f"/DBundle={directory}",
                        f"/DStage={stage}", f"/DProductId={PRODUCT_ID}", f"/DProgId={PROG_ID}",
                        str(Path(__file__).with_name("starlight_windows.iss"))], timeout=360, check=True)
        (stage / setup.name).rename(setup)
    return setup


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--iscc", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    print(build(args.iscc, args.output))
