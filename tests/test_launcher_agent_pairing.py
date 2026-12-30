import ctypes
import os
import subprocess
import unittest
from ctypes import wintypes
from unittest.mock import Mock, call, patch

from maw.gui_web import LauncherApi, _copy_agent_approval_windows, _independent_app_child_environment


class LauncherAgentPairingTests(unittest.TestCase):
    def setUp(self):
        self.window = Mock()
        with patch('maw.gui_web._sync_local_runtime_root'):
            self.api = LauncherApi(window_getter=lambda: self.window)
        self.api._trusted_launcher_source = lambda: True

    @patch('maw.gui_web.sys.platform', 'win32')
    @patch('maw.gui_web._copy_agent_approval_windows')
    @patch('maw.gui_web.secrets.token_urlsafe', return_value='a' * 43)
    def test_native_confirmation_and_secret_only_to_child_launch(self, random_code, copy):
        self.window.create_confirmation_dialog.side_effect = [True, True]
        self.api._start_server = Mock(return_value={'ok': True, 'url': 'http://127.0.0.1:8250/'})
        result = self.api.start_server_with_agent({'allowBlank': True})
        self.assertNotIn('a' * 43, repr(result))
        self.assertEqual(self.api._start_server.call_args.kwargs['agent_approval'], 'a' * 43)
        self.assertFalse(self.api._start_server.call_args.kwargs['replace_running'])
        copy.assert_called_once_with(self.window, 'a' * 43)
        random_code.assert_called_once_with(32)

    @patch('maw.gui_web._copy_agent_approval_windows')
    @patch('maw.gui_web.secrets.token_urlsafe', return_value='B' * 43)
    def test_manual_entry_without_copy(self, random_code, copy):
        for platform in ('win32', 'darwin', 'linux'):
            with self.subTest(platform=platform), patch('maw.gui_web.sys.platform', platform):
                self.window.create_confirmation_dialog.side_effect = [True, False]
                self.api._start_server = Mock(return_value={'ok': True, 'url': 'local'})
                result = self.api.start_server_with_agent({'allowBlank': True, 'guiLang': 'en'})
                self.assertTrue(result['ok'])
                message = self.window.create_confirmation_dialog.call_args.args[1]
                self.assertIn('BBBB BBBB', message)
                self.assertEqual('clipboard' in message, platform == 'win32')
                self.assertNotIn('BBBB', repr(result))
                copy.assert_not_called()

    @patch('maw.gui_web.sys.platform', 'win32')
    @patch('maw.gui_web._copy_agent_approval_windows', side_effect=[OSError(), None])
    @patch('maw.gui_web.secrets.token_urlsafe', return_value='C' * 43)
    def test_retry_only_after_explicit_permission(self, random_code, copy):
        self.window.create_confirmation_dialog.side_effect = [True, True, True]
        self.api._start_server = Mock(return_value={'ok': True, 'url': 'local'})
        events = Mock()
        events.attach_mock(self.window.create_confirmation_dialog, 'dialog')
        events.attach_mock(self.api._start_server, 'launch')
        events.attach_mock(copy, 'copy')
        result = self.api.start_server_with_agent({'allowBlank': True})
        self.assertEqual(result, {'ok': True, 'url': 'local'})
        self.assertEqual([c[0] for c in events.mock_calls], ['dialog', 'launch', 'dialog', 'copy', 'dialog', 'copy'])
        self.assertIn('CCCC CCCC', self.window.create_confirmation_dialog.call_args.args[1])
        random_code.assert_called_once_with(32)

    @patch('maw.gui_web.secrets.token_urlsafe')
    def test_no_dialog_or_lost_trust_never_generates(self, random_code):
        self.window.create_confirmation_dialog.side_effect = [RuntimeError(), 1, True]
        self.assertEqual(self.api.start_server_with_agent({})['agentPairingError'], 'unavailable')
        self.assertEqual(self.api.start_server_with_agent({})['agentPairingError'], 'cancelled')
        self.api._trusted_launcher_source = Mock(side_effect=[True, False])
        self.assertEqual(self.api.start_server_with_agent({})['agentPairingError'], 'unavailable')
        random_code.assert_not_called()

    @patch('maw.gui_web.sys.platform', 'win32')
    @patch('maw.gui_web._copy_agent_approval_windows', side_effect=OSError())
    @patch('maw.gui_web.secrets.token_urlsafe', return_value='D' * 43)
    def test_declining_retry_keeps_manual_entry(self, random_code, copy):
        self.window.create_confirmation_dialog.side_effect = [True, True, False]
        self.api._start_server = Mock(return_value={'ok': True, 'url': 'local'})
        result = self.api.start_server_with_agent({'allowBlank': True})
        self.assertEqual(result, {'ok': True, 'url': 'local'})
        self.assertIn('DDDD DDDD', self.window.create_confirmation_dialog.call_args.args[1])
        copy.assert_called_once_with(self.window, 'D' * 43)
        self.api._start_server.assert_called_once()

    @patch('maw.gui_web._copy_agent_approval_windows')
    @patch('maw.gui_web.secrets.token_urlsafe', return_value='E' * 43)
    def test_failed_launch_or_dialog_does_not_disclose_to_bridge(self, random_code, copy):
        self.window.create_confirmation_dialog.side_effect = [True, True, RuntimeError('E' * 43)]
        self.api._start_server = Mock(side_effect=[{'ok': False}, {'ok': True, 'url': 'local'}])
        self.assertEqual(self.api.start_server_with_agent({}), {'ok': False})
        self.window.create_confirmation_dialog.assert_called_once()
        self.assertEqual(self.api.start_server_with_agent({}),
                         {'ok': True, 'url': 'local', 'agentPairingError': 'display_failed'})
        copy.assert_not_called()

    @patch('maw.gui_web._child_environment', return_value={'MAW_EDITOR_AGENT_APPROVAL': 'stub'})
    def test_ordinary_launch_does_not_inherit_pairing(self, child):
        self.assertNotIn('MAW_EDITOR_AGENT_APPROVAL', _independent_app_child_environment())

    @patch('maw.gui_web._open_external')
    @patch('maw.editor_protocol.focus_desktop_editor', return_value=False)
    @patch('maw.gui_web._is_editor_listener', return_value=True)
    def test_running_service_uses_unprivileged_webview_without_browser_fallback(self, listener, focus, external):
        from unittest.mock import MagicMock
        import sys
        view = MagicMock()
        closed = view.create_window.return_value.events.closed
        closed.__iadd__.return_value = closed
        closed.is_set.return_value = False
        payload = {'url': 'http://127.0.0.1:8250/?lang=system', 'editor': True, 'uiLocale': 'zh-TW'}
        with patch.dict(sys.modules, {'webview': view}):
            view.create_window.side_effect = OSError()
            self.assertEqual(self.api.open_url(payload), {'ok': False, 'code': 'editor_window_failed'})
            view.create_window.side_effect = None
            self.assertTrue(self.api.open_url({**payload, 'url': 'http://127.0.0.1:8251/', 'uiLocale': 'zh'})['ok'])
            self.assertEqual(view.create_window.call_args.kwargs['localization']['global.quitConfirmation'],
                             '关闭编辑器？未保存的更改可能会丢失。')
            self.assertTrue(self.api.open_url(payload)['ok'])
            self.assertEqual(view.create_window.call_args.args[0], '墨嗷字幕編輯器')
            self.assertEqual(view.create_window.call_args.kwargs['localization']['global.quitConfirmation'],
                             '關閉編輯器？尚未儲存的變更可能會遺失。')
            self.assertNotIn('js_api', view.create_window.call_args.kwargs)
            self.assertTrue(self.api.open_url({**payload, 'uiLocale': 'en'})['ok'])
            view.create_window.return_value.show.assert_called_once()
            view.create_window.return_value.set_title.assert_not_called()
            self.assertFalse(self.api.shutdown())
            self.assertEqual(self.api.stop_server({'port': 8250})['code'], 'webview_editor_already_open')
            self.assertFalse(self.api.open_url({**payload, 'url': 'http://example.com:8250/'})['ok'])
            listener.return_value = False
            self.assertFalse(self.api.open_url(payload)['ok'])
        external.assert_not_called()

    @patch('maw.gui_web.os.startfile', create=True)
    @patch('maw.gui_web._project_association_registered', return_value=True)
    def test_windows_defaults_command_requires_trust_and_ignores_user_supplied_url(self, registered, start):
        self.assertTrue(self.api.open_project_defaults({'url': 'https://example.org/'})['ok'])
        start.assert_called_once_with('ms-settings:defaultapps?registeredAppUser=MAW.Starlight')
        registered.return_value = False
        self.assertFalse(self.api.open_project_defaults({})['ok'])
        registered.return_value = True
        self.api._trusted_launcher_source = lambda: False
        self.assertFalse(self.api.open_project_defaults({})['ok'])
        start.assert_called_once()

    @patch('maw.gui_web.sys.platform', 'win32')
    @patch('maw.gui_web.secrets.token_urlsafe')
    def test_cancel_or_untrusted_never_generates(self, random_code):
        self.window.create_confirmation_dialog.return_value = False
        self.assertEqual(self.api.start_server_with_agent({})['agentPairingError'], 'cancelled')
        self.api._trusted_launcher_source = lambda: False
        self.assertEqual(self.api.start_server_with_agent({})['agentPairingError'], 'unavailable')
        random_code.assert_not_called()

    @patch('maw.gui_web.sys.platform', 'win32')
    def test_running_server_is_not_replaced(self):
        self.api.server_process = Mock()
        self.api.server_process.poll.return_value = None
        self.assertEqual(self.api.start_server_with_agent({})['agentPairingError'], 'running')
        self.window.create_confirmation_dialog.assert_not_called()

    @patch('maw.gui_web._wait_for_server', return_value=True)
    def test_occupied_port_refused_before_stopping(self, wait):
        self.api._stop_owned_server = Mock()
        result = self.api._start_server({'allowBlank': True}, replace_running=False, agent_approval='a' * 43)
        self.assertEqual(result['agentPairingError'], 'running')
        self.api._stop_owned_server.assert_not_called()

    @patch('maw.gui_web._is_editor_listener', return_value=True)
    @patch('maw.gui_web._wait_for_server', side_effect=[False, True])
    @patch('maw.gui_web.tempfile.TemporaryFile')
    @patch('maw.gui_web.popen_process_tree')
    @patch('maw.gui_web._independent_app_child_environment', return_value={'OTHER': 'value'})
    def test_generated_code_only_in_child_environment(self, environment, popen, temporary, wait, listener):
        popen.return_value.poll.return_value = None
        result = self.api._start_server({'allowBlank': True}, replace_running=False, agent_approval='x' * 43)
        self.assertTrue(result['ok'])
        args, kwargs = popen.call_args
        self.assertEqual(kwargs['env']['MAW_EDITOR_AGENT_APPROVAL'], 'x' * 43)
        self.assertEqual(kwargs['stdout'], subprocess.DEVNULL)
        self.assertNotIn('x' * 43, repr(args))
        self.assertNotIn('x' * 43, repr(result))

    @patch('maw.gui_web._is_editor_listener', return_value=True)
    @patch('maw.gui_web._wait_for_server', side_effect=[False, True, False, True])
    @patch('maw.gui_web.popen_process_tree')
    @patch('maw.gui_web._independent_app_child_environment', return_value={})
    def test_another_listener_cannot_pass_for_new_child(self, environment, popen, wait, listener):
        for exit_code in (1, None):
            popen.return_value.poll.return_value = exit_code
            self.api.server_process = None
            self.api._native_burn_host = Mock()
            self.api._native_burn_host.owns_editor.return_value = False
            self.api._stop_owned_server = Mock()
            with patch('maw.gui_web.threading.Thread'):
                result = self.api._start_server({'allowBlank': True}, replace_running=False, agent_approval='stub')
            self.assertEqual(result['code'], 'server_start_failed')
            self.api._stop_owned_server.assert_called_once()

    @patch('maw.gui_web._wait_for_server')
    @patch('maw.gui_web.popen_process_tree')
    @patch('maw.gui_web._independent_app_child_environment', return_value={})
    def test_server_changed_during_probe_is_left_alone(self, environment, popen, wait):
        other = Mock()
        self.api._stop_owned_server = Mock()

        def probe(*args, **kwargs):
            if kwargs.get('retry') is False:
                return False
            self.api.server_process = other
            return True

        wait.side_effect = probe
        result = self.api._start_server({'allowBlank': True}, replace_running=False, agent_approval='stub')
        self.assertEqual(result['code'], 'server_start_failed')
        self.assertIs(self.api.server_process, other)
        self.api._stop_owned_server.assert_not_called()


class ClipboardTests(unittest.TestCase):
    def setUp(self):
        self.window = Mock()
        self.hwnd = 2**33 + 10
        self.window.native.Handle.ToInt64.return_value = self.hwnd
        self.dll = Mock()
        self.user = self.dll.user32
        self.kernel = self.dll.kernel32
        self.user.IsWindow.return_value = 1

        def owner(hwnd, pid):
            pid._obj.value = os.getpid()
            return 1

        self.user.GetWindowThreadProcessId.side_effect = owner
        self.kernel.GlobalAlloc.return_value = 17
        self.kernel.GlobalLock.return_value = 19
        self.kernel.GlobalUnlock.return_value = 0
        self.enterContext(patch.object(ctypes, 'windll', self.dll, create=True))
        self.enterContext(patch.object(ctypes, 'WinDLL', create=True,
                                       side_effect=lambda name, **kw: getattr(self.dll, name)))
        self.last_error = self.enterContext(patch.object(ctypes, 'get_last_error', create=True, return_value=0))
        self.move = self.enterContext(patch.object(ctypes, 'memmove'))

    def test_invalid_or_foreign_owner_never_opens_clipboard(self):
        for handle, valid, thread in [(0, 1, 1), (10, 0, 1), (10, 1, 0), (10, 1, 1)]:
            self.window.native.Handle.ToInt64.return_value = handle
            self.user.IsWindow.return_value = valid
            self.user.GetWindowThreadProcessId.side_effect = None
            self.user.GetWindowThreadProcessId.return_value = thread
            with self.assertRaises(OSError):
                _copy_agent_approval_windows(self.window, 'stub')
            self.user.OpenClipboard.assert_not_called()
            self.user.EmptyClipboard.assert_not_called()

    def test_copy_transfers_ownership(self):
        _copy_agent_approval_windows(self.window, 'stub')
        self.assertEqual(self.user.OpenClipboard.argtypes, [wintypes.HWND])
        self.assertIs(self.kernel.GlobalLock.restype, ctypes.c_void_p)
        self.assertIs(self.user.SetClipboardData.restype, wintypes.HANDLE)
        self.move.assert_called_once_with(19, 'stub\0'.encode('utf-16-le'), 10)
        self.assertEqual(self.user.method_calls[-4:], [
            call.OpenClipboard(self.hwnd), call.EmptyClipboard(), call.SetClipboardData(13, 17), call.CloseClipboard()])
        self.kernel.GlobalUnlock.assert_called_once_with(17)
        self.kernel.GlobalFree.assert_not_called()

    def test_cleanup_on_failure(self):
        for failure in ('GlobalLock', 'OpenClipboard', 'EmptyClipboard', 'SetClipboardData'):
            with self.subTest(failure=failure):
                self.dll.reset_mock()
                target = self.kernel if failure == 'GlobalLock' else self.user
                with patch.object(target, failure, return_value=0), self.assertRaises(OSError):
                    _copy_agent_approval_windows(self.window, 'stub')
                self.kernel.GlobalFree.assert_called_once_with(17)
                self.assertEqual(self.user.CloseClipboard.call_count, int(failure in ('EmptyClipboard', 'SetClipboardData')))

    def test_unlock_failure_stops_before_open(self):
        self.last_error.return_value = 6
        with self.assertRaises(OSError):
            _copy_agent_approval_windows(self.window, 'stub')
        self.user.OpenClipboard.assert_not_called()
        self.kernel.GlobalFree.assert_called_once_with(17)

    def test_close_failure_does_not_free_transferred_memory(self):
        self.user.CloseClipboard.return_value = 0
        with self.assertRaises(OSError):
            _copy_agent_approval_windows(self.window, 'stub')
        self.kernel.GlobalFree.assert_not_called()


if __name__ == '__main__':
    unittest.main()
