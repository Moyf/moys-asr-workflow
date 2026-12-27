"""No network, installation, trust-store changes, real publisher keys or MAW user data."""

from __future__ import annotations

import copy
from dataclasses import replace
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock

from maw import launcher_lite_update as updates, launcher_update_bridge as bridge, windows_update_host as host
from maw.gui_web import LauncherApi, LauncherPaths


VERSION = "1.99.7"
BODY = b"fixture only"
DIGEST = hashlib.sha256(BODY).hexdigest()
CERT = hashlib.sha256(bytes([1, 2, 3])).hexdigest()
PACKAGE = updates.Package(VERSION, len(BODY), DIGEST)
RELEASE = {
    "tag_name": "v" + VERSION, "draft": False, "prerelease": False, "published_at": "2026-12-16T00:00:00Z",
    "assets": [{"name": PACKAGE.filename, "browser_download_url": PACKAGE.url, "size": PACKAGE.size,
                "state": "uploaded", "digest": "sha256:" + DIGEST}],
}


def response(body=BODY, status=200, **headers):
    reply = mock.MagicMock(status_code=status, headers={"Content-Length": str(len(body)), **headers})
    reply.__enter__.return_value = reply
    reply.iter_content.return_value = [body]
    return reply


class DownloadTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.local = Path(tmp).resolve()
        self.root = self.local / "Programs" / "MAW"
        self.root.mkdir(parents=True)
        self.real_active_root = updates.active_root
        self.active = self.enterContext(mock.patch.object(updates, "active_root", return_value=self.root))
        session = self.enterContext(mock.patch.object(updates.requests, "Session"))
        self.transport = session.return_value.__enter__.return_value
        self.cancel = threading.Event()
        if sys.platform == "win32":
            # Exercise the actual cleanup host only against the disposable fixture.
            command = host._command

            def isolated_command():
                options = command()
                options["env"]["FIXTURE_ROOT"] = str(self.local)
                options["args"][-1] = options["args"][-1].replace(
                    "[Environment]::GetFolderPath('LocalApplicationData')", "$env:FIXTURE_ROOT")
                options["stderr"] = subprocess.PIPE
                return options

            self.enterContext(mock.patch.object(host, "_command", isolated_command))

    def test_only_newer_stable_1x_is_installable(self):
        for current in ("1.14.0-beta.10", "1.14.0-beta.2", "1.13.9"):
            self.assertTrue(updates.newer_stable("1.14.0", current))
        for version in ("2.0.0", "1.14.0-beta.1", "1.13.9", "1.14.0", "../1.15.0", "1.15.0 /SILENT",
                        "1.15.0\n", "1.15.0\\MAW.exe", "1.15.0+debug", "1.15.00", [], None):
            self.assertFalse(updates.newer_stable(version, "1.14.0"))
        for current in ("1.13.0-rc.1", "0.9.0", "2.0.0", "dev"):
            self.assertFalse(updates.newer_stable("1.14.0", current))

    def test_native_platform_skips_are_exact_and_do_not_hide_missing_windows_capabilities(self):
        from scripts import test_policy

        guards = {test.id(): "Windows inbox host" for test in unittest.defaultTestLoader.loadTestsFromTestCase(
            WindowsHostTests)}
        guards[("tests.test_launcher_lite_update.DownloadTests."
                "test_native_lease_blocks_file_and_parent_substitution_until_release")] = (
            "Win32 file identity and deny-delete leases")
        for name, reason in guards.items():
            with mock.patch.object(test_policy.os, "name", "posix"):
                self.assertTrue(test_policy.allowed_platform_skip(name, reason))
                self.assertFalse(test_policy.allowed_platform_skip(name, "missing dependency"))
                self.assertFalse(test_policy.allowed_platform_skip(name + "extra", reason))
            with mock.patch.object(test_policy.os, "name", "nt"):
                self.assertFalse(test_policy.allowed_platform_skip(name, reason))

    def test_github_origin_and_digest_must_match_one_exact_asset(self):
        self.assertEqual(updates._package(RELEASE, VERSION), PACKAGE)
        for key, value in (("tag_name", "v2.0.0"), ("draft", True), ("prerelease", True),
                           ("published_at", None), ("assets", RELEASE["assets"] * 2)):
            with self.subTest(field=key), self.assertRaises(ValueError):
                updates._package({**RELEASE, key: value}, VERSION)
        for key, value in (("name", PACKAGE.filename.replace("-lite", "")),
                           ("name", PACKAGE.filename.replace("x64", "arm64")), ("name", "../setup.exe"),
                           ("browser_download_url", "https://example.invalid/setup.exe"), ("state", "new"),
                           ("digest", "sha256:abc"), ("digest", None), ("size", True), ("size", 2**40)):
            bad = copy.deepcopy(RELEASE)
            bad["assets"][0][key] = value
            with self.subTest(field=key), self.assertRaises(ValueError):
                updates._package(bad, VERSION)

    def test_constrained_redirect_and_stage_recheck(self):
        cdn = "https://release-assets.githubusercontent.com/github-production-release-asset/example"
        self.transport.get.side_effect = [response(json.dumps(RELEASE).encode()), response(status=302, Location=cdn), response()]
        staged = updates.stage(VERSION, self.cancel)
        self.assertEqual(staged.path.read_bytes(), BODY)
        self.assertTrue(staged.valid())
        self.assertIs(self.transport.trust_env, False)
        self.assertEqual([call.args[0] for call in self.transport.get.call_args_list], [updates._API, PACKAGE.url, cdn])
        for call in self.transport.get.call_args_list:
            self.assertIs(call.kwargs["allow_redirects"], False)
            self.assertIs(call.kwargs["verify"], True)
        self.assertFalse(replace(staged, expires=0).valid())
        self.assertFalse(replace(staged, token="../other").valid())
        self.active.return_value = None
        self.assertFalse(staged.valid())
        self.active.return_value = self.root
        staged.path.write_bytes(b"X" * len(BODY))
        self.assertFalse(staged.valid())
        staged.discard()
        self.assertFalse(staged.path.exists())
        self.assertFalse(staged.valid())

    def test_same_bytes_replaced_file_or_parent_is_never_launched_or_removed(self):
        self.transport.get.side_effect = [response(json.dumps(RELEASE).encode()), response()] * 2
        staged = updates.stage(VERSION, self.cancel)
        staged.path.rename(self.local / "saved.bin")
        staged.path.write_bytes(BODY)
        self.assertFalse(staged.valid())
        staged.discard()
        self.assertEqual(staged.path.read_bytes(), BODY)
        other = updates.stage(VERSION, self.cancel)
        saved = self.local / "saved-dir"
        other.path.parent.rename(saved)
        other.path.parent.mkdir()
        (saved / other.path.name).rename(other.path)
        self.assertFalse(other.valid())
        other.discard()
        self.assertEqual(other.path.read_bytes(), BODY)

    @unittest.skipUnless(sys.platform == "win32", "Win32 file identity and deny-delete leases")
    def test_native_lease_blocks_file_and_parent_substitution_until_release(self):
        self.transport.get.side_effect = [response(json.dumps(RELEASE).encode()), response()]
        staged = updates.stage(VERSION, self.cancel)
        command = host._command()
        command["args"][-1] = command["args"][-1].replace(
            "    Assert-Setup\n    if ($plan.action", """
    if ((Get-FileHash -InputStream $stream -Algorithm SHA256).Hash.ToLowerInvariant() -cne $plan.hash) {
        throw 'Wrong locked stream'
    }
    [Console]::WriteLine('LOCKED')
    [void][Console]::ReadLine()
    return
    if ($plan.action""", 1)
        with subprocess.Popen(**command, stdin=subprocess.PIPE) as child:
            try:
                child.stdin.write(host._request(staged, CERT, "verify"))
                child.stdin.flush()
                response_line = child.stdout.readline().strip()
                if response_line != b"LOCKED":
                    self.fail(child.communicate(input=b"\n", timeout=10)[1][:400])
                for path in (staged.path, staged.path.parent, staged.path.parent.parent):
                    with self.assertRaises(OSError):
                        path.rename(path.with_name("replaced"))
                with self.assertRaises(OSError):
                    staged.path.write_bytes(BODY)
            finally:
                if child.poll() is None:
                    child.communicate(input=b"\n", timeout=10)
        self.assertEqual(child.returncode, 0)
        self.assertTrue(staged.valid())
        staged.discard()
        self.assertFalse(staged.path.parent.exists())

    def test_no_partial_promotion_and_no_foreign_redirect(self):
        for reply in (response(status=302, Location="https://github.com.evil.invalid/a"),
                      response(status=307, Location="https://release-assets.githubusercontent.com@evil.invalid/a"),
                      response(status=302, Location="file:///a"), response(status=302, Location="http://localhost/a"),
                      response(status=206), response(BODY[:-1], **{"Content-Length": str(len(BODY))}),
                      response(b"_" * len(BODY)), response(BODY + b"!", **{"Content-Length": str(len(BODY))})):
            self.transport.get.reset_mock()
            self.transport.get.side_effect = [response(json.dumps(RELEASE).encode()), reply]
            with self.assertRaises(ValueError):
                updates.stage(VERSION, self.cancel)
            self.assertEqual(self.transport.get.call_count, 2)
            self.assertEqual(list((self.local / updates._CACHE).iterdir()), [])
        self.transport.get.reset_mock()
        self.cancel.set()
        with self.assertRaises(ValueError):
            updates.stage(VERSION, self.cancel)
        self.transport.get.assert_not_called()

    def test_installer_eligibility_requires_current_version_and_hkcu_install_location(self):
        registry = mock.MagicMock(REG_SZ=1)
        with mock.patch.object(updates.lite, "installed_root", return_value=self.root), \
             mock.patch.dict(sys.modules, {"winreg": registry}):
            self.assertIsNone(self.real_active_root(), "no stable shortcut selector")
            registry.OpenKey.assert_not_called()
            (self.root / "MAW-Lite.exe").write_bytes(BODY)
            for directory, version, expected in ((self.root, updates.BUNDLED_APP_VERSION, self.root),
                                                  (self.local, updates.BUNDLED_APP_VERSION, None),
                                                  (self.root, "0.0.0", None)):
                registry.QueryValueEx.side_effect = [(str(directory), 1), (version, 1)]
                self.assertEqual(self.real_active_root(), expected)


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        paths = LauncherPaths(root=self.root, env_path=self.root / "absent.ini", launcher_html=self.root / "launcher.html")
        with mock.patch.object(sys, "frozen", False, create=True), mock.patch("maw.gui_web._sync_local_runtime_root"):
            self.api = LauncherApi(paths=paths, window_getter=lambda: None)
        self.api._trusted_launcher_source = lambda: True
        self.controller = bridge.UpdateBridge(self.api, CERT)
        self.confirm = self.enterContext(mock.patch.object(bridge, "_confirm", return_value=True))
        self.notice = self.enterContext(mock.patch.object(bridge, "_notice"))
        self.socket = self.enterContext(mock.patch.object(bridge.socket, "socket"))
        self.staged = mock.Mock(package=PACKAGE)
        self.staged.valid.return_value = True
        self.stage = self.enterContext(mock.patch.object(updates, "stage", return_value=self.staged))
        self.verify = self.enterContext(mock.patch.object(host, "verified", return_value=True))
        self.commit = self.enterContext(mock.patch.object(host, "handoff", return_value=True))
        self.cancel = self.enterContext(mock.patch.object(self.api, "cancel_transcription"))
        self.stop = self.enterContext(mock.patch.object(self.api, "stop_server"))
        self.request = {"action": "download", "version": VERSION}
        window = mock.Mock()
        self.controller._expose(window)
        self.ui = {fn.__name__: fn for fn in window.expose.call_args.args}

    def test_exact_callbacks_not_a_navigable_controller_and_each_checks_origin(self):
        self.assertEqual(set(self.ui), {"release_installer", *bridge._UI_ENDPOINTS})
        self.assertIn("get_config", self.ui)
        self.assertIn("start_transcription", self.ui)
        self.assertTrue(all(hasattr(self.api, name) for name in bridge._UI_ENDPOINTS))
        for name in ("shutdown", "_on_closing", "_after_webview", "_pending", "_api", "handle_drop_paths"):
            self.assertNotIn(name, self.ui)
        self.api._trusted_launcher_source = lambda: False
        for callback in self.ui.values():
            self.assertFalse(hasattr(callback, "__self__"))
            self.assertEqual(callback({}), {"ok": False})

    def test_read_only_release_request_does_not_block_download_or_discard_on_later_work(self):
        def fetch(_):
            self.assertTrue(self.ui["release_installer"](self.request)["ok"])
            return {"ok": True}

        def verify(*_):
            self.api.media_tool_cancel_event = threading.Event()
            return True

        self.verify.side_effect = verify
        with mock.patch.object(self.api, "release_update_json", fetch):
            self.assertTrue(self.ui["release_update_json"]({})["ok"])
        self.staged.discard.assert_not_called()
        self.assertFalse(self.controller._on_closing())
        self.api.media_tool_cancel_event = None
        self.assertTrue(self.controller._on_closing())

    def test_completed_host_does_not_block_forever_but_live_server_still_vetoes(self):
        self.api._native_burn_host = mock.Mock(_closed=True)
        self.api.server_process = mock.Mock()
        self.api.server_process.poll.return_value = 0
        self.assertTrue(self.ui["release_installer"](self.request)["ok"])
        self.api.server_process.poll.return_value = None
        self.assertFalse(self.controller._on_closing())
        self.commit.assert_not_called()

    def test_disabled_by_default_and_untrusted_cannot_stage(self):
        with mock.patch.object(updates, "active_root", return_value=self.root):
            self.assertIsNone(bridge.installed_bridge(self.api))
        for data in ({**self.request, "url": PACKAGE.url}, {**self.request, "args": "/SILENT"},
                     {**self.request, "path": "../other.exe"}, {"action": "install"}, None):
            self.assertFalse(self.controller.release_installer(data)["ok"])
        self.api._trusted_launcher_source = lambda: False
        self.assertFalse(self.controller.release_installer(self.request)["ok"])
        self.stage.assert_not_called()
        self.confirm.assert_not_called()

    def test_no_shutdown_until_idle_and_confirmed_no_handoff_until_window_closes(self):
        self.assertTrue(self.controller.release_installer(self.request)["ok"])
        self.assertFalse(self.controller.release_installer(self.request)["ok"])
        self.assertEqual(self.stage.call_count, 1)
        self.confirm.return_value = False
        self.assertFalse(self.controller._on_closing())
        self.confirm.return_value = True
        self.assertTrue(self.controller._on_closing())
        self.commit.assert_not_called()
        self.assertFalse(self.ui["start_server"]({})["ok"])
        self.controller._after_webview(True)
        self.controller._after_webview(True)
        self.commit.assert_called_once_with(self.staged, CERT)
        self.cancel.assert_not_called()
        self.stop.assert_not_called()

    def test_later_veto_remains_reversible_and_uncommitted(self):
        with mock.patch.object(self.api, "_shutdown_for_install", return_value=False) as finish:
            self.assertTrue(self.ui["release_installer"](self.request)["ok"])
            self.assertTrue(self.controller._on_closing())
            finish.assert_not_called()
            # Simulate a later native veto. The user cancels instead.
            self.assertTrue(self.ui["release_installer"]({"action": "cancel"})["ok"])
            self.assertIn("busy", self.ui["get_prepare_plan_busy"]({}))
            self.controller._after_webview(True)
            finish.assert_not_called()
            self.commit.assert_not_called()
            self.assertTrue(self.ui["release_installer"](self.request)["ok"])
            self.assertTrue(self.controller._on_closing())
            self.controller._after_webview(True)
            finish.assert_called_once()
            self.commit.assert_not_called()

    def test_absent_closed_event_or_changed_trust_disarms_handoff(self):
        self.assertTrue(self.controller.release_installer(self.request)["ok"])
        self.api._trusted_launcher_source = lambda: False
        self.assertFalse(self.controller._on_closing())
        self.api._trusted_launcher_source = lambda: True
        self.staged.valid.return_value = False
        with mock.patch.object(self.api, "_emit") as emit:
            self.assertFalse(self.controller._on_closing())
            emit.assert_called_once_with({"type": "releaseInstallerInvalidated"})
            self.notice.assert_called_once()
            self.assertIsNone(self.controller._pending)
        self.staged.valid.return_value = True
        self.assertTrue(self.controller.release_installer(self.request)["ok"])
        self.assertTrue(self.controller._on_closing())
        self.controller._after_webview(False)
        self.commit.assert_not_called()

    def test_preflight_editor_batch_saving_model_burn_and_postprocess_do_not_get_cancelled(self):
        worker = mock.Mock()
        worker.is_alive.return_value = True
        child = mock.Mock()
        child.poll.return_value = None
        with mock.patch.object(self.api, "worker", worker):
            self.assertEqual(self.controller.release_installer(self.request)["code"], "busy")
        self.stage.assert_not_called()
        self.assertTrue(self.controller.release_installer(self.request)["ok"])
        for attr, value in (("worker", worker), ("batch_worker", worker), ("alignment_prepare_worker", worker),
                            ("ocr_runtime_worker", worker), ("local_runtime_worker", worker),
                            ("local_prepare_worker", worker), ("server_process", child), ("alignment_process", child),
                            ("media_tool_process", child), ("media_tool_cancel_event", threading.Event()),
                            ("_native_burn_host", object()), ("_postprocess_operations", {"test": object()}),
                            ("_desktop_editor_busy", lambda: True)):
            with self.subTest(attr=attr), mock.patch.object(self.api, attr, value, create=True):
                self.assertFalse(self.controller._on_closing())
        with self.api._asr_start_lock:
            self.assertFalse(self.controller._on_closing())
        self.socket.return_value.__enter__.return_value.bind.side_effect = OSError("external editor")
        self.assertFalse(self.controller._on_closing())
        self.cancel.assert_not_called()
        self.stop.assert_not_called()
        self.commit.assert_not_called()

    def test_desktop_close_veto_inflight_save_and_close_event_are_not_process_exit(self):
        # A synthetic editor has no real projects, secrets or browser. Simulate
        # the native close protocol without coupling the updater to WebView2.
        self.api._stop_server_lock = threading.RLock()
        self.assertTrue(self.controller.release_installer(self.request)["ok"])
        child_script = """
for state in ('dirty:close-vetoed', 'saving', 'closed-event'):
    print(state, flush=True)
    input()
"""
        with subprocess.Popen([sys.executable, "-I", "-c", child_script], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, text=True) as editor:
            try:
                with mock.patch.object(self.api, "_desktop_window", editor, create=True), \
                     mock.patch.object(self.api, "_shutdown_for_install") as shutdown:
                    for state in ("dirty:close-vetoed", "saving", "closed-event"):
                        self.assertEqual(editor.stdout.readline().strip(), state)
                        self.assertIsNone(editor.poll())
                        self.assertFalse(self.controller._on_closing())
                        self.controller._after_webview(True)
                        shutdown.assert_not_called()
                        self.commit.assert_not_called()
                        self.assertEqual(self.confirm.call_count, 1, "no exit prompt while editor is alive")
                        editor.stdin.write("\n")
                        editor.stdin.flush()
                    self.assertEqual(editor.wait(timeout=5), 0)
                    self.assertTrue(self.controller._on_closing())
                    shutdown.assert_not_called()
                    self.commit.assert_not_called()
                    self.controller._after_webview(True)
                    shutdown.assert_called_once()
                    self.commit.assert_called_once()
            finally:
                if editor.poll() is None:
                    editor.communicate(input="\n\n\n", timeout=5)
        self.cancel.assert_not_called()
        self.stop.assert_not_called()

    def test_desktop_start_and_another_threads_reentrant_server_lock_veto_install(self):
        self.api._stop_server_lock = threading.RLock()
        self.assertTrue(self.controller.release_installer(self.request)["ok"])
        for flag in ("_editor_starting", "_editor_quitting"):
            with mock.patch.object(self.api, flag, True, create=True):
                self.assertFalse(self.controller._on_closing())
        admitted = threading.Event()
        finish = threading.Event()

        def start():
            with self.api._stop_server_lock:
                admitted.set()
                finish.wait(5)

        thread = threading.Thread(target=start)
        thread.start()
        try:
            self.assertTrue(admitted.wait(3))
            self.assertFalse(self.controller._on_closing())
            self.commit.assert_not_called()
            self.assertEqual(self.confirm.call_count, 1)
        finally:
            finish.set()
            thread.join(timeout=5)
        self.assertFalse(thread.is_alive())
        self.assertTrue(self.controller._on_closing())

    def test_busy_transition_during_confirmation_and_cancelled_plan(self):
        self.assertTrue(self.controller.release_installer(self.request)["ok"])

        def task_raced(_):
            self.api.media_tool_cancel_event = threading.Event()
            return True

        self.confirm.side_effect = task_raced
        self.assertFalse(self.controller._on_closing())
        self.assertTrue(self.controller.release_installer({"action": "cancel"})["ok"])
        self.staged.discard.assert_called_once()
        self.assertIsNone(self.controller._pending)
        self.commit.assert_not_called()

    def test_bad_signature_cancel_and_hidden_exceptions(self):
        self.verify.return_value = False
        self.assertFalse(self.controller.release_installer(self.request)["ok"])
        self.staged.discard.assert_called_once()
        self.verify.return_value = True

        def cancel_during_verification(*_):
            self.controller.release_installer({"action": "cancel"})
            return True

        self.verify.side_effect = cancel_during_verification
        self.assertFalse(self.controller.release_installer(self.request)["ok"])
        self.assertIsNone(self.controller._pending)
        self.stage.side_effect = OSError("must not echo this")
        self.assertEqual(self.controller.release_installer(self.request), {"ok": False})
        self.commit.assert_not_called()

    def test_a_call_in_preflight_blocks_close_before_it_has_a_worker(self):
        admitted = threading.Event()
        finish = threading.Event()

        def save(payload):
            admitted.set()
            finish.wait(5)
            return {"ok": True}

        with mock.patch.object(self.api, "save_settings", save):
            controller = self.controller
            self.assertTrue(controller.release_installer(self.request)["ok"])
            thread = threading.Thread(target=self.ui["save_settings"], args=({},))
            thread.start()
            try:
                self.assertTrue(admitted.wait(3))
                self.assertFalse(controller._on_closing())
                self.assertEqual(self.confirm.call_count, 1, "no confirmation while the save is pending")
            finally:
                finish.set()
                thread.join(timeout=5)
            self.assertFalse(thread.is_alive())
            controller._on_navigation()
            self.assertIsNone(controller._pending)
            self.staged.discard.assert_called_once()
            self.commit.assert_not_called()


@unittest.skipUnless(sys.platform == "win32", "Windows inbox host")
class WindowsHostTests(unittest.TestCase):
    def setUp(self):
        self.plan = {"token": "0" * 32, "pin": CERT, "hash": DIGEST, "version": VERSION, "parent": 0}

    def command(self, probe):
        # Definitions only; this harness does not pass Setup invocation code to PowerShell.
        command = host._command()
        command["args"][-1] = host._CHECK + "\n" + probe
        command["stderr"] = subprocess.PIPE
        return command

    def test_certificate_and_signed_product_are_both_bound(self):
        script = """
$sig = [PSCustomObject]@{Status='Valid'; SignatureType='Authenticode'; SignerCertificate=@{RawData=[byte[]]@(1,2,3)}}
$info = [PSCustomObject]@{CompanyName='Moyf'; ProductName='MAW Lite'; ProductVersion=$plan.version}
Assert-Publisher $sig $info
"""
        for probe, pin, valid in ((script, CERT, True), (script, "0" * 64, False),
                                  (script.replace("'Valid'", "'NotSigned'"), CERT, False),
                                  (script.replace("'MAW Lite'", "'MAW'"), CERT, False)):
            request = json.dumps({**self.plan, "pin": pin}) + "\n"
            result = subprocess.run(**self.command(probe), input=request.encode("ascii"), timeout=15)
            self.assertEqual(result.returncode == 0, valid, result.stderr[:160])

    def test_host_script_parses_and_native_authenticode_rejects_an_unsigned_fixture(self):
        # Parse the complete broker, but execute only its definitions and this probe.
        # A text file named .exe can produce UnknownError, not NotSigned. Build
        # a real unsigned PE with the broker's own Add-Type prerequisite; never run it.
        probe = """
[Console]::Error.WriteLine('Compiling unsigned fixture')
Add-Type -TypeDefinition 'public static class Empty { public static void Main() {} }' -OutputType ConsoleApplication -OutputAssembly $plan.path
[Console]::Error.WriteLine('Checking Authenticode')
$sig = Get-AuthenticodeSignature -LiteralPath $plan.path
if ($sig.Status -ne 'NotSigned') { throw "Unexpected signature status: $($sig.Status)" }
try { Assert-Publisher $sig $null } catch {
    if ($_.Exception.Message -cne 'Bad signature') { throw }
    [Console]::WriteLine('REJECTED')
}
"""
        options = self.command("if ($false) {\n" + host._HOST.removeprefix(host._CHECK) + "\n}\n" + probe)
        with tempfile.TemporaryDirectory() as temp:
            options["env"].update(TEMP=temp, TMP=temp)
            fixture = Path(temp) / PACKAGE.filename
            # ASCII JSON avoids reliance on a Windows console's OEM code page.
            raw = (json.dumps({**self.plan, "path": str(fixture)}) + "\n").encode("ascii")
            try:
                # Match verified()'s bounded budget for PowerShell startup, Add-Type and native trust checks.
                result = subprocess.run(**options, input=raw, timeout=45)
            except subprocess.TimeoutExpired as exc:
                raise self.failureException(
                    f"Windows trust probe exceeded {exc.timeout}s; last stage: {(exc.stderr or b'not started')[:300]!r}"
                ) from None
        self.assertEqual(result.returncode, 0, result.stderr[:300])
        self.assertEqual(result.stdout.strip(), b"REJECTED", result.stderr[:300])

    def test_host_does_not_inherit_private_runtime_environment(self):
        with mock.patch.dict("os.environ", {"MAW_FAKE_CREDENTIAL": "not-forwarded", "MAW_ENV_FILE": "absent"}):
            opts = host._command()
        self.assertNotIn("MAW_FAKE_CREDENTIAL", opts["env"])
        self.assertNotIn("MAW_ENV_FILE", opts["env"])
        self.assertNotIn("shell", opts)
        self.assertTrue(Path(opts["args"][0]).is_absolute())

    def test_real_exit_codes_and_installed_version_are_required(self):
        # A harmless local child, not Setup. The last probe simulates an
        # apparently successful process that did not switch versions.
        completion = """
function Assert-Installed($version) { if ($version -cne $plan.observed) { throw 'unchanged' } }
$child = [Diagnostics.Process]::GetProcessById($plan.parent)
$null = $child.Handle
[Console]::WriteLine('READY')
Assert-Complete $child
"""
        for probe, code, observed in (("Wait-ForParent", 0, VERSION), ("Wait-ForParent", 9, VERSION),
                                       (completion, 0, VERSION), (completion, 7, VERSION), (completion, 0, "1.0.0")):
            with subprocess.Popen([sys.executable, "-I", "-S", "-c", f"input(); raise SystemExit({code})"],
                                  stdin=subprocess.PIPE) as parent:
                try:
                    with subprocess.Popen(**self.command(probe), stdin=subprocess.PIPE) as broker:
                        request = json.dumps({**self.plan, "parent": parent.pid, "observed": observed})
                        broker.stdin.write((request + "\n").encode("ascii"))
                        broker.stdin.flush()
                        line = broker.stdout.readline().strip()
                        self.assertEqual(line, b"READY")
                        self.assertIsNone(broker.poll())
                        if probe == "Wait-ForParent":
                            broker.stdin.write(b"CONFIRM\n")
                            broker.stdin.flush()
                        parent.communicate(input=b"\n", timeout=10)
                        # Let the broker's real 60s parent-exit deadline, not
                        # a shorter fixture deadline, report an abnormal exit.
                        _, error = broker.communicate(timeout=65)
                        self.assertEqual(broker.returncode == 0, code == 0 and observed == VERSION, error[:160])
                finally:
                    if parent.poll() is None:
                        parent.communicate(input=b"\n", timeout=10)
