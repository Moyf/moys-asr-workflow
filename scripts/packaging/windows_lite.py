"""Build a per-user Inno Setup preview from a clean *Windows Lite* onedir.

This does not modify the input, sign anything by default, or publish artifacts.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[2]
APP_ID = "{36E19BCC-B940-4F46-A17B-3F36D26836FB}"
MARKER = "maw-install.json"
VERSION = re.compile(r"1\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})(?:-(beta|rc)\.([1-9][0-9]{0,3}))?")
REQUIRED = ("MAW.exe", "_internal/base_library.zip", "bootstrap/get-pip.py",
            "bootstrap/python-3.11.9-embed-amd64.zip")
BLOCKED = {"ffmpeg.exe", "ffplay.exe", "ffprobe.exe", "asr-presets", "server-editor-settings.json",
           "new-features.sqlite3", "model-cache", MARKER}


def windows_version(version: str) -> str:
    """Map beta < rc < stable to ordered Windows build numbers (1.x only)."""
    match = VERSION.fullmatch(version)
    if not match:
        raise ValueError("Expected a canonical MAW 1.x version (without v)")
    minor, patch, stage, serial = match.groups()
    build = 65535 if not stage else int(serial) + (30000 if stage == "rc" else 0)
    return f"1.{minor}.{patch}.{build}"


def marker(version: str) -> str:
    windows_version(version)
    return json.dumps({"schema": 1, "channel": "lite", "platform": "windows-x64",
                       "installer": "inno", "version": version, "app_id": APP_ID},
                      separators=(",", ":"))


def payload_files(bundle: Path) -> list[Path]:
    """Enumerate explicitly, never pass a recursive wildcard to the compiler."""
    paths: list[Path] = []
    pending = [bundle]
    while pending:
        path = pending.pop()
        info = path.lstat()
        if (stat.S_ISLNK(info.st_mode)
                or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
            raise ValueError("Lite payload may not contain links or reparse points")
        if path != bundle:
            relative = path.relative_to(bundle)
            name = path.name.casefold()
            if (relative.parts[0] not in {"MAW.exe", "_internal", "bootstrap", "docs", "FAQ-常见问题.txt"}
                    or name.startswith(".") or name in BLOCKED or name.endswith((".env", ".key"))
                    or (name.endswith(".mosp") and relative.as_posix() != "_internal/assets/sample-project/sample.mosp")
                    or (name.endswith(".pem") and relative.as_posix() != "_internal/certifi/cacert.pem")
                    or any(c in name for c in '"{}:\r\n')):
                raise ValueError("Not a clean PyInstaller Lite bundle; refuse to package local or full data")
        if stat.S_ISDIR(info.st_mode):
            pending.extend(path.iterdir())
        elif stat.S_ISREG(info.st_mode):
            paths.append(path.relative_to(bundle))
        else:
            raise ValueError("Expected regular files in the Lite payload")
    if not all(Path(name) in paths for name in REQUIRED):
        raise ValueError("Missing required files in the Lite bundle")
    return sorted(paths)


def prepare(bundle: Path, version: str, stage: Path) -> None:
    """Generate a private file list and hashes; keep the portable ZIP marker-free."""
    header = marker(version)
    files = payload_files(bundle)
    (stage / MARKER).write_text(header, encoding="ascii")
    entries, digests = [], []
    for path in [*files, Path(MARKER)]:
        source = (stage if path.name == MARKER else bundle) / path
        with source.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if path.suffix == ".mosp":
            with (ROOT / "assets/sample-project/sample.mosp").open("rb") as reference:
                if digest != hashlib.file_digest(reference, "sha256").hexdigest():
                    raise ValueError("The bundled sample must match the repository example")
        rel = path.as_posix().replace("/", "\\")
        digests.append(f"{digest} {rel}")
        subdir = "" if path.parent == Path(".") else "\\" + str(path.parent).replace("/", "\\")
        root = "Stage" if path.name == MARKER else "Bundle"
        entries.append(f'Source: "{{#{root}}}\\{rel}"; DestDir: "{{app}}\\{{#Version}}{subdir}"; Flags: ignoreversion')
    for filename, lines in [("files.iss", entries), ("payload.sha256", digests)]:
        (stage / filename).write_text("\n".join(lines) + "\n", encoding="utf-8-sig", newline="\n")


def build_selector(stage: Path) -> str:
    """Build the fixed, no-arguments Start Menu target using the Windows .NET compiler."""
    compiler = Path(os.environ["SystemRoot"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    selector = stage / "MAW-Lite.exe"
    subprocess.run([str(compiler), "/nologo", "/target:winexe", "/platform:x64", "/optimize+",
                    f"/win32icon:{ROOT / 'assets/maw.ico'}", f"/out:{selector.resolve()}",
                    str(Path(__file__).with_name("WindowsLiteSelector.cs").resolve())],
                   timeout=60, check=True)
    with selector.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def compile_setup(iscc: Path, bundle: Path, stage: Path, output: Path,
                  version: str, *, sign: bool = False) -> Path:
    """Signed builds require the external 'maw' SignTool; no fallback or credentials."""
    number = windows_version(version)
    output.mkdir(parents=True, exist_ok=True)
    setup = output / f"MAW-lite-Windows-x64-v{version}-Setup.exe"
    if setup.exists():
        raise FileExistsError("Refusing to replace an existing installer")
    with tempfile.TemporaryDirectory(dir=output) as temp:
        candidate = Path(temp).resolve() / setup.name
        command = [str(iscc), "/Qp", f"/O{candidate.parent}", f"/DBundle={bundle.resolve()}",
                   f"/DStage={stage.resolve()}", f"/DVersion={version}", f"/DNumericVersion={number}",
                   f"/DProductId={APP_ID[1:-1]}", f"/DSelectorHash={build_selector(stage)}"]
        if sign:
            command.append("/DSignRelease=1")
        subprocess.run([*command, str(Path(__file__).with_name("windows_lite.iss"))],
                       check=True, timeout=360)
        if not candidate.is_file():
            raise RuntimeError("ISCC did not emit the expected Lite setup")
        if sign:
            # Never expose an unsigned result from a missing or broken SignTool.
            # Publisher pinning is a separate mandatory check in the consumer.
            subprocess.run(
                ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                 "if ((Get-AuthenticodeSignature -LiteralPath $env:MAW_SETUP).Status -ne 'Valid') { exit 1 }"],
                env={**os.environ, "MAW_SETUP": str(candidate)}, check=True, timeout=90)
        candidate.rename(setup)
    return setup


def project_version() -> str:
    return tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]["version"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--iscc", type=Path, required=True, help="Path to Inno Setup 6.7.4 ISCC.exe")
    parser.add_argument("--output", type=Path, default=ROOT / ".artifacts/windows-lite-installer")
    parser.add_argument("--sign", action="store_true", help="Requires external Inno SignTool 'maw'")
    args = parser.parse_args()
    version = project_version()
    bundle = ROOT / "dist/MAW"
    with tempfile.TemporaryDirectory() as temp:
        stage = Path(temp)
        prepare(bundle, version, stage)
        setup = compile_setup(args.iscc, bundle, stage, args.output, version, sign=args.sign)
        print(f"Local installer only: {setup.name}")


if __name__ == "__main__":
    main()
