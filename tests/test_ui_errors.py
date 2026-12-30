"""Keep desktop error identifiers and interpolation arguments in sync with the UI."""

import ast
import json
import unittest
from pathlib import Path
from string import Formatter

from maw.ui_errors import editor_error


ROOT = Path(__file__).resolve().parents[1]


class UiErrorTests(unittest.TestCase):
    def test_editor_errors_have_catalog_entries_and_matching_slots(self):
        # The JS catalog tests already enforce parity across all languages.
        catalog = json.loads((ROOT / "web/shared/locales/editor/zh.json").read_text(encoding="utf-8"))
        for path in ("maw/editor_ai.py", "server-editor/serve.py"):
            tree = ast.parse((ROOT / path).read_text(encoding="utf-8"))
            calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call)
                     and isinstance(n.func, ast.Name) and n.func.id in ("editor_error", "AiTaskError")
                     and isinstance(n.args[0], ast.Constant)]
            self.assertTrue(calls, path)
            for call in calls:
                with self.subTest(path=path, line=call.lineno):
                    code, fallback, *values = call.args
                    key = next((kw.value.value for kw in call.keywords if kw.arg == "message_id"),
                               f"editor.error.{code.value}")
                    for template in (fallback.value, catalog[key]):
                        slots = {int(name) for _, name, _, _ in Formatter().parse(template) if name is not None}
                        self.assertEqual(slots, set(range(len(values))))

    def test_diagnostic_is_not_interpreted_as_a_template(self):
        detail = "Device {0} / {1} / $&"
        result = editor_error("project_load", "Load failed: {0}", detail, missing=True)
        self.assertEqual(result, {
            "ok": False, "code": "project_load", "messageId": "editor.error.project_load",
            "args": [detail], "error": "Load failed: " + detail, "missing": True,
        })
