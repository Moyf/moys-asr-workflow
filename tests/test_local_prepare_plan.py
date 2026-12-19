"""Selected local transcription readiness, independent of downloads or GPUs."""
from __future__ import annotations

import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from maw.alignment_models import alignment_model_by_id, FIRERED_ASR2_CTC_MODEL_FILE, FIRERED_ASR2_CTC_TOKENS_FILE, FIRERED_ASR2_CTC_MODEL_ID
from maw.gui_config import provider_by_id
from maw.gui_web import LauncherApi, LauncherPaths
from maw.local_prepare_plan import model_prepare_plan
from maw.local_runtime import LocalRuntimeStatus
from maw.prepare_recovery import attempt_marker, mark_pending


class PreparePlanTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.cache = str(self.root / "cache")
        # The planner recognizes SDK fallback caches as well as the MAW cache.
        # Do not let a developer's actual models influence fixture readiness.
        home = str(self.root / "home")
        env = patch.dict(os.environ, {
            "HOME": home, "USERPROFILE": home, "LOCALAPPDATA": str(self.root / "appdata"),
            "HF_HOME": "", "HF_HUB_CACHE": "", "HUGGINGFACE_HUB_CACHE": "",
            "MODELSCOPE_CACHE": "", "MODELSCOPE_HOME": "", "MAW_MODEL_CACHE_ROOT": "",
            "MAW_APP_DATA_ROOT": str(self.root / "appdata"),
        })
        env.start()
        self.addCleanup(env.stop)
        self.models = {m.id: m for m in provider_by_id("local").models}
        self.managed = True

    def runtime(self, root, engine=""):
        path = self.root / ("moss-runtime" if engine == "moss" else "shared-runtime")
        return LocalRuntimeStatus("ready" if self.managed else "missing", self.managed, str(path),
                                  str(path / "python"), self.cache, "")

    def plan(self, key, **options):
        with patch("maw.local_models._missing_runtime_packages", return_value=("test_missing",)), \
             patch("maw.alignment_models._missing_runtime_packages", return_value=("test_missing",)):
            return model_prepare_plan(self.models[key], options, self.cache, self.runtime)

    def material(self, dir, *files):
        dir.mkdir(parents=True, exist_ok=True)
        for name in files:
            (dir / name).write_text('{"model_type":"qwen3_asr"}' if name.endswith(".json") else ("model: SenseVoiceSmall" if name == "config.yaml" else "test"))
        return str(dir)

    def test_open_resource_resolves_trusted_plan_not_caller_path(self):
        api = LauncherApi(paths=LauncherPaths(self.root, self.root / "test.env", self.root / "index.html"))
        api._trusted_launcher_source = lambda: True
        model_id = "firered-asr2-ctc-local"
        directories = [self.root / name for name in ("runtime", "weights", "punctuation")]
        for directory in directories:
            directory.mkdir()
        rows = [dict(kind=kind, label=kind, ready=True, path=str(path))
                for kind, path in zip(("runtime", "weights", "punctuation"), directories)]
        with patch("maw.gui_web._local_model_paths_config", return_value={}), \
             patch("maw.gui_web.model_prepare_plan", return_value={"rows": rows}) as plan, \
             patch("maw.gui_web._open_existing_path", return_value={"ok": True}) as opened:
            for index, row in enumerate(rows):
                result = api.open_local_prepare_resource({"modelId": model_id, "resourceIndex": index,
                    "kind": row["kind"], "label": row["label"], "path": str(self.root)})
                self.assertTrue(result["ok"])
                opened.assert_called_with(directories[index].resolve())
            self.assertFalse(api.open_local_prepare_resource({"modelId": model_id, "resourceIndex": 999})["ok"])
            self.assertFalse(api.open_local_prepare_resource({"modelId": model_id, "resourceIndex": 1,
                "kind": "weights", "label": "weights", "modelPath": str(self.root)})["ok"])
            rows[1]["path"] = str(self.root / "absent")
            self.assertFalse(api.open_local_prepare_resource({"modelId": model_id, "resourceIndex": 1,
                "kind": "weights", "label": "weights"})["ok"])
            rows[1]["path"] = str(directories[1])
            opened.return_value = {"ok": False, "error": "open failed"}
            self.assertFalse(api.open_local_prepare_resource({"modelId": model_id, "resourceIndex": 1,
                "kind": "weights", "label": "weights"})["ok"])
            self.assertEqual(plan.call_args.args[1]["modelPath"], "")

    def test_firered_selected_punctuation_changes_one_click_plan(self):
        custom = self.material(self.root / "ctc", FIRERED_ASR2_CTC_TOKENS_FILE, FIRERED_ASR2_CTC_MODEL_FILE)
        key = "firered-asr2-ctc-local"
        off = self.plan(key, modelPath=custom, fireredPunc="none")
        self.assertTrue(off["ready"])
        self.assertEqual([r["kind"] for r in off["rows"]], ["runtime", "weights"])
        on = self.plan(key, modelPath=custom, fireredPunc="ct-punc")
        self.assertEqual(on["nextStep"], {"action":"model","target":key})
        self.assertEqual(on["rows"][-1]["kind"], "punctuation")
        blank = self.plan(key, fireredPunc="none")
        self.assertEqual(blank["nextStep"], {"action":"alignment","target":FIRERED_ASR2_CTC_MODEL_ID})

    def test_qwen_manual_weights_need_aligner_even_if_main_installed(self):
        custom = self.material(self.root / "qwen", "config.json", "weights.safetensors")
        self.managed = False
        key = "qwen3-asr-local"
        plan = self.plan(key, modelPath=custom)
        self.assertEqual(plan["nextStep"], {"action":"runtime", "target":key})
        self.assertTrue(plan["rows"][1]["ready"])
        self.managed = True
        self.assertEqual(self.plan(key, modelPath=custom)["nextStep"]["action"], "alignment")

    def test_sensevoice_vad_checked_not_assumed_then_reuses_ready_files(self):
        key = "sensevoice-small-local"
        def fixture(ref):
            return self.material(Path(self.cache) / "modelscope" / "iic" / ref, "config.yaml", "model.pt")
        fixture("SenseVoiceSmall")
        first = self.plan(key)
        self.assertTrue(first["rows"][1]["ready"])
        self.assertFalse(first["rows"][2]["ready"])
        self.assertEqual(first["nextStep"], {"action":"model","target":key})
        fixture("speech_fsmn_vad_zh-cn-16k-common-pytorch")
        ready = self.plan(key)
        self.assertTrue(ready["ready"])
        self.assertTrue(all(r["ready"] for r in ready["rows"]))
        mark_pending(attempt_marker(self.models[key], self.cache))
        again = self.plan(key)
        self.assertFalse(again["ready"])
        self.assertEqual(again["recovery"]["mode"], "providerManaged")
        self.assertEqual(again["nextStep"], {"action":"model","target":key})

    def test_lone_weight_in_an_incomplete_cache_is_not_ready(self):
        self.material(Path(self.cache) / "modelscope" / "iic" / "SenseVoiceSmall", "model.pt")
        self.material(Path(self.cache) / "modelscope" / "iic" / "speech_fsmn_vad_zh-cn-16k-common-pytorch",
                      "config.yaml", "model.pt")
        result = self.plan("sensevoice-small-local")
        self.assertFalse(result["ready"])
        self.assertFalse(result["rows"][1]["ready"])
        self.assertTrue(result["rows"][2]["ready"])
        self.assertEqual(result["nextStep"]["action"], "model")

    def test_invalid_explicit_folder_never_offers_another_download(self):
        invalid = self.plan("qwen3-asr-local", modelPath=str(self.root / "missing"))
        self.assertTrue(invalid["blocked"])
        self.assertIsNone(invalid["nextStep"])

    def test_moss_does_not_use_moss_runtime_for_selected_firered_aligner(self):
        key = "moss-transcribe-diarize-local"
        custom = self.material(self.root / "moss", "config.json", "weight.safetensors")
        (Path(custom) / "config.json").write_text('{"model_type":"moss"}')
        def separate(root, engine):
            self.managed = engine == "moss"
            return self.runtime(root, engine)
        with patch("maw.local_models._missing_runtime_packages", return_value=("test_missing",)), \
             patch("maw.alignment_models._missing_runtime_packages", return_value=("test_missing",)):
            plan = model_prepare_plan(self.models[key], {"modelPath":custom, "alignmentModel":"firered"}, self.cache, separate)
        self.assertEqual(plan["nextStep"], {"action":"runtime","target":""})
        self.assertIn("shared-runtime", next(r["path"] for r in plan["rows"] if r["kind"]=="runtime" and not r["ready"]))

    def test_actual_launcher_bridge_uses_distinct_manual_and_managed_firered_resources(self):
        key = "firered-asr2-ctc-local"
        custom = self.material(self.root / "manual", FIRERED_ASR2_CTC_MODEL_FILE, FIRERED_ASR2_CTC_TOKENS_FILE)
        env = self.root / ".env"
        env.write_text(f"MAW_MODEL_CACHE_ROOT={self.cache}\n")
        api = LauncherApi(paths=LauncherPaths(root=self.root, env_path=env, launcher_html=self.root / "ui"),
                          window_getter=lambda: None)
        options = dict(modelId=key, modelPath=custom, fireredPunc="none", alignmentModel="firered")
        with patch.object(api, "_local_runtime_status", side_effect=self.runtime), \
             patch("maw.local_models._missing_runtime_packages", return_value=("test_missing",)):
            self.assertTrue(api.get_local_prepare_plan(options | {"alignmentModel":"none"})["ready"])
            needs_managed = api.get_local_prepare_plan(options)
            self.assertFalse(needs_managed["busy"])
            self.assertEqual(needs_managed["nextStep"], {"action":"alignment","target":FIRERED_ASR2_CTC_MODEL_ID})
            mark_pending(attempt_marker(alignment_model_by_id(FIRERED_ASR2_CTC_MODEL_ID), self.cache, custom))
            needs_both = api.get_local_prepare_plan(options)
            self.assertEqual(needs_both["nextStep"], needs_managed["nextStep"] | {"modelPath":custom})

    def test_start_entries_reject_stale_plans_and_use_the_revalidated_root(self):
        api = LauncherApi(paths=LauncherPaths(root=self.root, env_path=self.root / "settings.env", launcher_html=self.root / "ui"),
                          window_getter=lambda: None)
        options = {"modelId": "qwen3-asr-local"}
        def save(root):
            self.assertTrue(api.save_settings({"providerId": "local", "modelCacheRoot": root})["ok"])
            return api.get_local_prepare_plan(options)["cacheRoot"]

        self.enterContext(patch.object(api, "_local_runtime_status", side_effect=self.runtime))
        self.enterContext(patch("maw.local_models._missing_runtime_packages", return_value=("test_missing",)))
        old = save(self.cache)
        for root in (str(self.root / "new"), ""):
            current = save(root)
            self.assertNotEqual(old, current)
            with patch.object(api.pump, "start"), patch("maw.gui_web.threading.Thread") as thread, \
                 patch.object(api, "_launch_model_prepare", return_value={"ok": True}) as launch, \
                 patch("maw.gui_web.inspect_local_model", return_value=SimpleNamespace(status="missing")), \
                 patch("maw.gui_web.inspect_alignment_model", return_value=SimpleNamespace(status="missing", runtime_available=True)):
                thread.return_value.is_alive.return_value = False
                for start, model_id in ((api.install_local_runtime, options["modelId"]),
                                        (api.prepare_local_model, options["modelId"]),
                                        (api.prepare_alignment_model, FIRERED_ASR2_CTC_MODEL_ID)):
                    with self.subTest(root=root, method=start.__name__):
                        for invalid in (old, "", None):
                            result = start({"modelId": model_id, "expectedCacheRoot": invalid})
                            self.assertFalse(result["ok"])
                            self.assertEqual(result["code"], "plan_changed")
                        thread.assert_not_called()
                        launch.assert_not_called()
                        self.assertTrue(start({"modelId": model_id, "expectedCacheRoot": current})["ok"])
                        if start == api.install_local_runtime:
                            self.assertEqual(thread.call_args.kwargs["args"][1], current)
                            thread.return_value.start.assert_called_once()
                            thread.reset_mock()
                        else:
                            self.assertEqual(launch.call_args.args[2], current)
                            launch.reset_mock()
            old = current

    def test_bridge_does_not_fallback_on_unknown_id(self):
        api = LauncherApi(paths=LauncherPaths(root=self.root, env_path=self.root / ".env", launcher_html=self.root / "ui"),
                          window_getter=lambda: None)
        self.assertFalse(api.get_local_prepare_plan({"modelId":"bogus"})["ok"])
        self.assertEqual(api.get_prepare_plan_busy(), {"ok":True, "busy":False})
        self.assertFalse(api.get_local_prepare_plan({"modelId":"qwen3-asr-local", "alignmentModel":"bogus"})["ok"])
