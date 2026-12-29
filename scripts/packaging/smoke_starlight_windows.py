"""Exercise two real programs and uninstallers in a disposable Actions user profile only."""

from __future__ import annotations

from contextlib import contextmanager
from hashlib import sha256
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import ProxyHandler, build_opener
from zipfile import ZipFile

from starlight_windows import INSTALL_MARKER, PRODUCT_ID, PROGRAM, PROG_ID, ROOT, build

FIXTURE = "671df20c8d894892f2a62203789e4da78d3d2d72"
CLASSES = r"Software\Classes"
OPEN_WITH = CLASSES + r"\.mosp\OpenWithProgids"
UNINSTALL = "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{" + PRODUCT_ID + "}_is1"
START = "MAW Starlight Preview.lnk"


def registry(key: str, name: str = "") -> str | None:
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key, 0, winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as handle:
            return winreg.QueryValueEx(handle, name)[0]
    except FileNotFoundError:
        return None


def fingerprint(path: Path) -> str:
    return sha256(path.read_bytes()).hexdigest()


def bound_loopback_port(process: subprocess.Popen, deadline: float) -> int:
    """Discover only this launch's OS-assigned port. Never probe an unrelated editor."""
    while time.monotonic() < deadline and process.poll() is None:
        lines = subprocess.check_output(["netstat.exe", "-ano", "-p", "tcp"], timeout=8).splitlines()
        matches = set()
        for line in lines:
            fields = line.split()
            if (len(fields) == 5 and fields[1].startswith(b"127.0.0.1:") and fields[3] == b"LISTENING"
                    and fields[4] == str(process.pid).encode("ascii")):
                matches.add(int(fields[1].split(b":")[1]))
        if len(matches) == 1:
            return matches.pop()
        time.sleep(0.25)
    raise RuntimeError("Could not identify the registered command's loopback listener")


@contextmanager
def running(executable: Path, port: int, project: Path, environment: dict[str, str], *, starlight: bool):
    client = build_opener(ProxyHandler({}))
    command = (["--serve", "--port", str(port), "--no-open", "--no-waveform", "--", str(project)]
               if starlight else ["--server", str(port), str(project), "--no-open", "--no-waveform"])
    process = subprocess.Popen([str(executable), *command], env=environment, cwd=project.parent,
                               stdin=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        limit = time.monotonic() + 75
        if port == 0:
            port = bound_loopback_port(process, limit)
            assert port not in {8250, 8350}
        url = f"http://127.0.0.1:{port}"
        while True:
            if process.poll() is not None or time.monotonic() >= limit:
                raise RuntimeError("Installed editor did not start")
            try:
                with client.open(url + "/", timeout=2) as response:
                    page = response.read().decode()
                if project.name in page:
                    break
            except (OSError, URLError):
                pass
            time.sleep(0.3)
        if starlight:
            with client.open(url + "/api/startup-status", timeout=3) as response:
                assert json.load(response)["service"] == "maw-starlight-editor"
        yield process
        subprocess.run([str(executable), "--stop-server", str(port)], check=True, timeout=25, env=environment)
        assert process.wait(timeout=20) == 0
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=10)


def setup_diagnostic(path: Path) -> str:
    """Expose only classified setup events. Logs may contain environment and local paths."""
    if not path.is_file():
        return "log missing"
    data = path.read_bytes()
    encoding = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    log = data.decode(encoding, errors="replace").casefold()
    events = {
        "folder guard": "cannot verify the installation folder",
        "version guard": "a newer or equal version",
        "in use": "is in use",
        "payload verification": "could not verify the installer",
        "preflight exception": "payload failed preflight",
        "preview location guard": "requires its own empty location",
        "preview in use": "close all maw starlight windows",
        "not a clean fixture": "requires a clean 1.x fixture",
        "missing file": "cannot find the file",
        "access denied": "access is denied",
        "preparation": "preparing to install",
        "installation": "installation process starting",
        "rollback": "rolling back changes",
        "uninstall started": "original uninstall exe:",
        "uninstall data cleanup": "deleting uninstall data files.",
        "uninstall aborted": "initializeuninstall returned false",
        "uninstall handler exception": "curuninstallstepchanged raised an exception",
    }
    seen = [name for name, phrase in events.items() if phrase in log]
    return ", ".join(seen) or "no recognized event"


def install_runner(legacy, work: Path):
    step = 0

    def run(exe: Path, *args: str, blocked: bool = False) -> None:
        nonlocal step
        step += 1
        path = work / f"setup-{step:02}.log"
        if path.exists():
            raise RuntimeError("Refusing to overwrite a diagnostic log")
        try:
            legacy.run(exe, *args, f"/LOG={path}", blocked=blocked)
        finally:
            print(f"Setup {step}: {exe.name}; {setup_diagnostic(path)}", flush=True)

    return run


def build_fixture(iscc: Path, lite, portable: Path, stage: Path, version: str) -> Path:
    """One known layout with real 1.x binaries. Not a test of the draft 1.x installer."""
    lite.build_selector(stage)
    script = ROOT / "tests/fixtures/starlight_1x.iss"
    subprocess.run([str(iscc), "/Qp", f"/O{stage}", f"/DVersion={version}", f"/DBundle={portable}",
                    f"/DStage={stage}", f"/DProductId={lite.APP_ID[1:-1]}", str(script)],
                   timeout=360, check=True)
    return stage / "MAW-1x-CI-fixture.exe"


def main() -> None:
    if (not __debug__ or sys.platform != "win32" or os.getenv("GITHUB_ACTIONS") != "true"
            or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted" or os.getenv("GITHUB_BASE_REF") != "2.0dev"
            or os.getenv("GITHUB_REPOSITORY") != "Moyf/moys-asr-workflow"
            or os.getenv("GITHUB_EVENT_NAME") != "pull_request"):
        raise SystemExit("Refusing to install outside a disposable GitHub-hosted Windows PR runner")
    import winreg

    # Only as a test fixture, never a base branch, product dependency or released 1.x installer.
    fixture = ROOT / ".artifacts/lite-fixture"
    assert subprocess.check_output(["git", "-C", str(fixture), "rev-parse", "HEAD"], text=True).strip() == FIXTURE
    sys.path.insert(0, str(fixture / "scripts/packaging"))
    import smoke_windows_lite as legacy
    import windows_lite as lite

    local = legacy.known_folder(28)
    programs = legacy.known_folder(2)
    old_root, new_root = local / "Programs/MAW", local / "Programs" / PROGRAM
    old_data, new_data = local / "MAW", local / PROGRAM
    old_link, new_link = programs / "MAW Lite.lnk", programs / START
    if (any(os.path.lexists(path) for path in (old_root, new_root, old_data, new_data, old_link, new_link))
            or legacy.registry() is not None or registry(UNINSTALL, "InstallLocation") is not None
            or registry(CLASSES + r"\.mosp") is not None or registry(OPEN_WITH, PROG_ID) is not None):
        raise RuntimeError("Not a clean disposable profile")
    work = Path(os.environ["RUNNER_TEMP"]) / "starlight-coexist"
    work.mkdir()
    if sys.argv[1:] not in ([], ["--check-1x"]):
        raise SystemExit("Unknown test mode")
    run_setup = install_runner(legacy, work)
    legacy.download(legacy.INNO, legacy.INNO_DIGEST, work / "inno.exe")
    run_setup(work / "inno.exe", "/PORTABLE=1", "/CURRENTUSER", "/NOICONS", "/TASKS=", f"/DIR={work / 'iscc'}")
    iscc = work / "iscc/ISCC.exe"
    legacy.download(legacy.OLD_ZIP, legacy.OLD_DIGEST, work / "1x.zip")
    with ZipFile(work / "1x.zip") as archive:
        archive.extractall(work / "portable")
    portable = work / "portable/MAW-lite"
    stage = work / "1x"
    stage.mkdir()
    lite.prepare(portable, legacy.OLD, stage)
    old_uninstall = old_root / "unins000.exe"
    if sys.argv[1:] == ["--check-1x"]:
        print("Independent baseline: unmodified 1.x installer, no preview installed", flush=True)
        old = lite.compile_setup(iscc, portable, stage, work / "legacy", legacy.OLD)
        run_setup(old)
        legacy.check_active(old_root, old_link, legacy.OLD)
        run_setup(old_uninstall)
        # Wait for deferred cleanup just as in the standalone 1.x rehearsal.
        deadline = time.monotonic() + 12
        while True:
            registered = legacy.registry() is not None
            shortcut = old_link.exists()
            if not registered and not shortcut and not old_root.exists():
                break
            if time.monotonic() < deadline:
                time.sleep(0.25)
                continue
            raise RuntimeError(
                f"1.x uninstall incomplete: registered={registered}, shortcut={shortcut}, "
                f"root={old_root.exists()}, uninstaller={old_uninstall.exists()}, "
                f"selector={(old_root / 'MAW-Lite.exe').exists()}"
            )
        print("PASS: unmodified 1.x fixture installed and removed")
        return

    print("Isolation: minimal test wrapper, actual 1.13.0 app and selector, not the #585 installer", flush=True)
    old = build_fixture(iscc, lite, portable, stage, legacy.OLD)
    preview = build(iscc, work / "preview")
    old_exe, new_exe = old_root / legacy.OLD / "MAW.exe", new_root / "MAW-Starlight.exe"
    new_uninstall = new_root / "unins000.exe"
    old_data.mkdir()
    project = work / "两个入口.mosp"
    project.write_text('{"segments": []}\n', encoding="utf-8")
    (old_data / ".env").write_text("MAW_GUI_LANG=en\nMAW_GUI_THEME=dark\nPRIVATE_VALUE=synthetic\n", encoding="ascii")
    (old_data / "server-editor-settings.json").write_text('{"recent_projects":[]}', encoding="ascii")
    (portable / ".env").write_text("MAW_GUI_LANG=zh\n", encoding="ascii")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, CLASSES + r"\.mosp") as key:
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, "Existing.Project.Handler")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, OPEN_WITH) as key:
        winreg.SetValueEx(key, "Other.Project", 0, winreg.REG_SZ, "")
    snapshots = {path: fingerprint(path) for path in [
        project, old_data / ".env", old_data / "server-editor-settings.json",
        portable / ".env", portable / "MAW.exe", ROOT / "dist/MAW/MAW.exe",
    ]}

    def preserved() -> None:
        assert all(fingerprint(path) == expected for path, expected in snapshots.items())
        assert not (ROOT / "dist/MAW" / INSTALL_MARKER).exists()
        assert registry(CLASSES + r"\.mosp") == "Existing.Project.Handler"
        assert registry(OPEN_WITH, "Other.Project") == ""

    # Exercise a foreign directory, an occupied root, and the default opt-out before coexistence.
    run_setup(old)
    legacy.check_active(old_root, old_link, legacy.OLD)
    old_identity = (fingerprint(old_exe), fingerprint(old_link))
    run_setup(preview, f"/DIR={old_root}", blocked=True)
    new_root.mkdir()
    sentinel = new_root / "unowned"
    sentinel.write_bytes(b"keep")
    run_setup(preview, blocked=True)
    assert sentinel.read_bytes() == b"keep"
    sentinel.unlink()
    new_root.rmdir()
    run_setup(preview)
    assert new_link.is_file() and new_exe.is_file() and not (new_data / ".env").exists()
    assert registry(OPEN_WITH, PROG_ID) is None
    assert Path(registry(UNINSTALL, "InstallLocation")) == new_root
    marker = json.loads((new_root / INSTALL_MARKER).read_text("ascii"))
    assert marker["channel"] == "starlight-preview" and marker["auto_install"] is False
    assert marker["app_id"] != lite.APP_ID
    preserved()

    # Even if 1.x's portable overrides leak into the preview, no settings/keys are inherited.
    common = {**os.environ, "MAW_ENV_FILE": str(old_data / ".env"), "MAW_APP_DATA_ROOT": str(old_data)}
    old_env = {**common, "MAW_APP_DATA_ROOT": str(work / "1x-runtime")}
    # The final ZIP uses a different executable name too: older 1.x can use
    # a taskkill fallback matched by the basename MAW.exe, not its path.
    packed = work / "MAW-Starlight-Lite"
    shutil.copytree(ROOT / "dist/MAW", packed)
    portable_exe = (packed / "MAW.exe").rename(packed / "MAW-Starlight-Portable.exe")
    portable_env = {**os.environ, "MAW_APP_DATA_ROOT": str(work / "portable-runtime"), "MAW_ENV_FILE": ""}
    (packed / ".env").write_text("MAW_GUI_LANG=zh\n", encoding="ascii")
    snapshots[packed / ".env"] = fingerprint(packed / ".env")
    with running(old_exe, 8250, project, old_env, starlight=False) as first:
        with running(new_exe, 8350, project, common, starlight=True) as second:
            for exe, port in ((new_exe, 8250), (old_exe, 8350)):
                assert subprocess.run([str(exe), "--stop-server", str(port)], env=common, timeout=25).returncode != 0
            assert first.poll() is None and second.poll() is None
            run_setup(new_uninstall, blocked=True)
            assert new_exe.is_file()
        with running(portable_exe, 8350, project, portable_env, starlight=True) as isolated:
            assert subprocess.run([str(old_exe), "--stop-server", "8350"], env=old_env, timeout=25).returncode != 0
            assert isolated.poll() is None and first.poll() is None
        assert (new_data / "server-editor-settings.json").is_file()
        assert not (new_data / ".env").exists()
        run_setup(new_uninstall)
        assert not new_exe.exists() and not new_link.exists() and registry(UNINSTALL, "DisplayVersion") is None
        assert first.poll() is None
        assert old_identity == (fingerprint(old_exe), fingerprint(old_link))
        preserved()
    print("PASS: side by side; foreign stops blocked; removing preview leaves running 1.x intact")

    run_setup(preview, "/TASKS=openwith")
    assert registry(OPEN_WITH, PROG_ID) == ""
    opener = registry(CLASSES + "\\" + PROG_ID + r"\shell\open\command")
    assert opener == f'"{new_exe}" --open-project "%1"'
    assert registry(r"Software\RegisteredApplications", "MAW.Starlight") == CLASSES + "\\" + PROG_ID + r"\Capabilities"
    assert registry(CLASSES + "\\" + PROG_ID + r"\Capabilities\FileAssociations", ".mosp") == PROG_ID
    assert (new_root / "_internal/assets/mose.ico").is_file()
    # Exercise the headless service separately from the desktop command above.
    with running(old_exe, 8250, project, old_env, starlight=False) as first:
        with running(new_exe, 0, project, common, starlight=True) as transient:
            assert first.poll() is None and transient.poll() is None
        assert first.poll() is None
    subprocess.run([str(new_exe), "--import-v1-appearance"], env=common, timeout=30, check=True)
    assert (new_data / ".env").read_text("ascii") == "MAW_GUI_LANG=en\nMAW_GUI_THEME=dark\n"
    snapshots[new_data / ".env"] = fingerprint(new_data / ".env")
    with running(new_exe, 8350, project, common, starlight=True) as second:
        run_setup(old_uninstall)
        assert not old_exe.exists() and not old_link.exists() and legacy.registry() is None
        assert new_exe.is_file() and new_link.is_file() and second.poll() is None
        assert registry(OPEN_WITH, PROG_ID) == ""
        preserved()
    run_setup(new_uninstall)
    assert registry(OPEN_WITH, PROG_ID) is None
    assert registry(r"Software\RegisteredApplications", "MAW.Starlight") is None
    assert not new_exe.exists() and not new_link.exists()
    preserved()
    run_setup(old)
    legacy.check_active(old_root, old_link, legacy.OLD)
    with running(old_exe, 8250, project, old_env, starlight=False):
        preserved()
    run_setup(old_uninstall)
    preserved()
    print("PASS: optional Open With and appearance import; removing 1.x leaves 2.0 intact; rollback to 1.x")


if __name__ == "__main__":
    main()
