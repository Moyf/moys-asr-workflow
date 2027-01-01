"""Disposable GitHub-hosted Windows only: exercise actual N and N+1 Lite installers."""
from __future__ import annotations

import ctypes
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
from urllib.request import urlopen
from zipfile import ZipFile

from smoke_editor import smoke
from windows_lite import APP_ID, MARKER, ROOT, compile_setup, marker, prepare, project_version

OLD = "1.13.0"
OLD_ZIP = "https://github.com/Moyf/moys-asr-workflow/releases/download/v1.13.0/MAW-lite-Windows-x64-v1.13.0.zip"
OLD_DIGEST = "8976a9b789d14c3fae2dbc45cae9896c90b2e483a83fe58538f19d4541f29162"
INNO = "https://github.com/jrsoftware/issrc/releases/download/is-6_7_4/innosetup-6.7.4.exe"
INNO_DIGEST = "a549929319f9120716677c685535ca4671e4b937b5fdc87e2585f32d8eb30e8c"
KEY = rf"Software\Microsoft\Windows\CurrentVersion\Uninstall\{APP_ID}_is1"
QUIET = ["/VERYSILENT", "/NORESTART", "/NOCLOSEAPPLICATIONS", "/NORESTARTAPPLICATIONS", "/SUPPRESSMSGBOXES"]


def download(url: str, sha256: str, path: Path) -> None:
    with urlopen(url, timeout=90) as response, path.open("xb") as out:
        while chunk := response.read(1024 * 1024):
            if out.tell() + len(chunk) > 96 * 1024 * 1024:
                raise RuntimeError("Unexpected installer fixture size")
            out.write(chunk)
    with path.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != sha256:
            raise RuntimeError("Fixture checksum mismatch")


def payload_check(path: Path | None) -> str:
    """Expose only fixed categories and counts, never paths, hashes or raw Inno log lines."""
    if path is None:
        return "no log"
    try:
        data = path.read_bytes()
    except FileNotFoundError:
        return "no log"
    except OSError:
        return "log unavailable"
    encoding = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    pattern = re.compile(r"MAW-LITE-CHECK: (empty|unreadable|exception|(?:ok|missing|link|digest) [0-9]{1,8}"
                         r"|count [0-9]{1,8}/[0-9]{1,8})$")
    for line in reversed(data.decode(encoding, errors="replace").splitlines()):
        if match := pattern.search(line):
            return match[1]
    return "no marker"


def run(exe: Path, *args: str, blocked: bool = False, corrupt: bool = False) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        log = next((Path(a[5:]) for a in args if a.upper().startswith("/LOG=")), None)
        if log is None and exe.name.endswith("-Setup.exe") and not any(a.upper() == "/LOG" for a in args):
            log = Path(tmp) / "setup.log"
            args = (*args, f"/LOG={log}")
        result = subprocess.run([str(exe), *QUIET, *args], timeout=150)
        check = payload_check(log)
        if check not in {"no marker", "no log"}:
            print(f"Lite payload: {check}", flush=True)
        if (result.returncode != 0) != blocked:
            raise RuntimeError(f"{exe.name}: unexpected exit {result.returncode}, expected blocked={blocked}; {check}")
        if corrupt and (result.returncode != 7 or check != "digest 1"):
            raise RuntimeError(f"Expected first digest rejection, got exit {result.returncode}; {check}")


def registry() -> tuple[Path, str] | None:
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, KEY, 0, winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as key:
            return Path(winreg.QueryValueEx(key, "InstallLocation")[0]), winreg.QueryValueEx(key, "DisplayVersion")[0]
    except FileNotFoundError:
        return None


def known_folder(csidl: int) -> Path:
    buffer = ctypes.create_unicode_buffer(260)
    if ctypes.windll.shell32.SHGetFolderPathW(None, csidl, None, 0, buffer):
        raise RuntimeError("Cannot resolve disposable user profile")
    return Path(buffer.value)


def check_active(root: Path, shortcut: Path, version: str) -> None:
    assert registry() == (root, version), "Wrong active version or installation root"
    assert (root / version / MARKER).read_text("utf-8") == marker(version)
    assert shortcut.is_file()
    selector = root / "MAW-Lite.exe"
    assert selector.is_file()
    resolved = subprocess.check_output(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
         "$ErrorActionPreference='Stop';"
         "$link=(New-Object -ComObject WScript.Shell).CreateShortcut($env:TEST_LINK);"
         "if ($link.TargetPath -ne $env:TEST_SELECTOR -or $link.Arguments) {throw 'Unexpected shortcut'};"
         "$null=[Reflection.Assembly]::LoadFile($link.TargetPath); [MawLite]::Resolve()"],
        env={**os.environ, "TEST_LINK": str(shortcut), "TEST_SELECTOR": str(selector)}, timeout=20, text=True)
    assert Path(resolved.strip()) == root / version / "MAW.exe", "Shortcut selector and registration disagree"


def read_blocked_by_lock(path: Path) -> bool:
    # CPython's CRT open() loses winerror 32. Probe GENERIC_READ with all
    # sharing allowed so only the existing handle can deny the read.
    import _winapi

    try:
        handle = _winapi.CreateFile(str(path), 0x80000000, 7, 0, 3, 0x80, 0)
    except OSError as error:
        if error.winerror == 32:  # ERROR_SHARING_VIOLATION
            return True
        raise
    _winapi.CloseHandle(handle)
    return False


def incomplete_copy(stage: Path) -> None:
    # Only the test wrapper skips a required runtime file at [Files] time.
    # Inno ExtractTemporaryFiles ignores Check, so the preflight still passes.
    listing = stage / "files.iss"
    lines = listing.read_text("utf-8-sig").splitlines()
    matches = [i for i, line in enumerate(lines) if r'\_internal\base_library.zip";' in line]
    assert len(matches) == 1
    lines[matches[0]] += "; Check: not IsWin64"
    listing.write_text("\n".join(lines) + "\n", encoding="utf-8-sig", newline="\n")


def main() -> None:
    if (not __debug__ or sys.platform != "win32" or os.getenv("GITHUB_ACTIONS") != "true"
            or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted"
            or os.getenv("GITHUB_EVENT_NAME") != "workflow_dispatch"):
        raise SystemExit("Refusing to run outside an explicitly requested disposable GitHub Windows runner")

    local = known_folder(28)
    root = local / "Programs/MAW"
    data = local / "MAW"
    shortcut = known_folder(2) / "MAW Lite.lnk"
    if any(path.exists() for path in (root, data, shortcut, ROOT / "dist")) or registry() is not None:
        raise RuntimeError("Not a clean runner; will not touch a preexisting installation or profile")
    work = Path(os.environ["RUNNER_TEMP"]) / "maw-installer-test"
    work.mkdir()
    download(INNO, INNO_DIGEST, work / "is.exe")
    run(work / "is.exe", "/PORTABLE=1", "/CURRENTUSER", "/NOICONS", "/TASKS=", f"/DIR={work / 'iscc'}")
    iscc = work / "iscc/ISCC.exe"
    download(OLD_ZIP, OLD_DIGEST, work / "old.zip")
    with ZipFile(work / "old.zip") as previous:
        previous.extractall(work / "input")
    with ZipFile(sys.argv[1]) as archive:
        archive.extractall(ROOT / "dist")
    portable = work / "input/MAW-lite"
    bundle = ROOT / "dist/MAW"
    current = project_version()
    old_exe, new_exe = root / OLD / "MAW.exe", root / current / "MAW.exe"
    uninstall = root / "unins000.exe"

    def package(source: Path, version: str, name: str) -> Path:
        stage = work / name
        stage.mkdir()
        prepare(source, version, stage)
        if name == "incomplete":
            incomplete_copy(stage)
        if name == "corrupt":
            manifest = stage / "payload.sha256"
            lines = manifest.read_text("utf-8-sig")
            manifest.write_text("0" * 64 + lines[64:], encoding="utf-8-sig", newline="\n")
        return compile_setup(iscc, source, stage, stage / "out", version)

    first = package(portable, OLD, "old")
    broken = package(bundle, current, "corrupt")
    partial = package(bundle, current, "incomplete")
    subprocess.run([sys.executable, str(Path(__file__).with_name("windows_lite.py")), "--iscc", str(iscc),
                    "--output", str(work / "new")], check=True, timeout=370)
    second = work / "new" / f"MAW-lite-Windows-x64-v{current}-Setup.exe"
    samples = [data / name for name in ("server-editor-settings.json", "new-features.sqlite3",
                                       "model-cache/sample", "asr-presets/sample", "local-runtime/sample")]
    samples += [portable / "synthetic-key-file", work / "media/_maw/demo.mosp"]
    for sample in samples:
        sample.parent.mkdir(parents=True, exist_ok=True)
        with sample.open("xb") as stream:
            stream.write(b"synthetic only")
    original = (portable / "MAW.exe").read_bytes()

    def preserved() -> None:
        assert all(sample.read_bytes() == b"synthetic only" for sample in samples)
        assert (portable / "MAW.exe").read_bytes() == original
        assert not (portable / MARKER).exists() and not (bundle / MARKER).exists()

    run(first, "/NOICONS", blocked=True)
    run(first, f"/DIR={portable}", blocked=True)
    assert not root.exists() and registry() is None and not shortcut.exists()
    run(first)
    check_active(root, shortcut, OLD)
    preserved()
    prior = (shortcut.read_bytes(), (root / "MAW-Lite.exe").read_bytes())

    def check_stable() -> None:
        assert prior == (shortcut.read_bytes(), (root / "MAW-Lite.exe").read_bytes())

    smoke(old_exe, work / "old-smoke", while_running=lambda: run(second, blocked=True))
    check_active(root, shortcut, OLD)
    run(broken, blocked=True, corrupt=True)
    check_active(root, shortcut, OLD)
    assert not new_exe.parent.exists(), "Failed setup left a partial version behind"
    preserved()
    check_stable()
    print("PASS: clean install, /DIR and /NOICONS refusal, live editor guard and preflight rejection")

    # Probe after setup has entered the copy phase, not merely before it.
    # The pre-mutex 1.13 binary must remain closed to reads and execution.
    process = subprocess.Popen([str(partial), *QUIET])
    locked = False
    deadline = time.monotonic() + 120
    while process.poll() is None and time.monotonic() < deadline:
        if new_exe.parent.exists():
            if read_blocked_by_lock(old_exe):
                locked = True
                break
        time.sleep(0.02)
    code = process.wait(timeout=30)
    assert code == 12 and locked, f"Expected guarded activation failure, got exit={code}, locked={locked}"
    assert new_exe.is_file() and not (new_exe.parent / "_internal/base_library.zip").exists()
    check_active(root, shortcut, OLD)
    check_stable()
    smoke(old_exe, work / "after-failure")
    preserved()
    print("PASS: rejected post-copy activation with prior shortcut and working editor intact")

    run(second)
    check_active(root, shortcut, current)
    check_stable()
    assert (new_exe.parent / "_internal/base_library.zip").is_file()
    run(first, blocked=True)
    check_active(root, shortcut, current)
    smoke(new_exe, work / "new-smoke", while_running=lambda: run(uninstall, blocked=True))
    check_active(root, shortcut, current)
    smoke(old_exe, work / "rollback-smoke", while_running=lambda: run(uninstall, blocked=True))
    check_active(root, shortcut, current)
    preserved()
    print("PASS: new MAW.exe, reject downgrade and uninstall while busy, launch retained prior version")

    run(uninstall)
    deadline = time.monotonic() + 12
    while root.exists() and time.monotonic() < deadline:
        time.sleep(0.25)
    assert registry() is None and not shortcut.exists() and not root.exists()
    preserved()
    root.mkdir(parents=True)
    foreign = root / "foreign"
    foreign.write_bytes(b"untouched")
    run(second, blocked=True)
    assert foreign.read_bytes() == b"untouched" and not new_exe.exists() and registry() is None
    print("PASS: removed both versions, retained user data and portable ZIP, refused foreign directory")


if __name__ == "__main__":
    main()
