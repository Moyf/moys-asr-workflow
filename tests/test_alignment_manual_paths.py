"""Shared manual aligner directories through Launcher preparation and inference."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from maw.alignment_models import (QWEN_FORCED_ALIGNER_MODEL_ID as QWEN,
    FIRERED_ASR2_CTC_MODEL_ID as CTC, inspect_alignment_model, configured_alignment_model_paths)
from maw.gui_web import LauncherApi, LauncherPaths, _request_from_payload
from maw.local_runtime import LocalRuntimeStatus
from maw.local_models import inspect_local_model, prepare_local_model
from maw.gui_config import provider_by_id


class ManualAlignmentPathsTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.env = self.root / '.env'
        self.cache = self.root / 'cache'
        self.env.write_text(f'MAW_MODEL_CACHE_ROOT={self.cache}\n', encoding='utf-8')
        env = patch.dict(os.environ, {'MAW_GUI_ALIGNMENT_MODEL_PATHS': '', 'MAW_MODEL_CACHE_ROOT': '',
                                     'MAW_APP_DATA_ROOT': str(self.root / 'app')})
        env.start()
        self.addCleanup(env.stop)
        self.api = LauncherApi(paths=LauncherPaths(self.root, self.env, self.root / 'ui'), window_getter=lambda: None)
        self.runtime = LocalRuntimeStatus('ready', True, str(self.root/'runtime'), 'python', str(self.cache), '')
        self.qwen = self.root / 'aligner'
        self.qwen.mkdir()
        for name in ('config.json', 'preprocessor_config.json', 'tokenizer_config.json', 'vocab.json'):
            (self.qwen/name).write_text('{}')
        for name in ('merges.txt', 'model.safetensors'):
            (self.qwen/name).write_bytes(b'fixture')

    def save(self, paths):
        self.assertTrue(self.api.save_prefs({'alignmentModelPaths': paths})['ok'])

    def test_saved_directory_status_and_prepare_reuse_no_download(self):
        self.save({QWEN: str(self.qwen)})
        with patch.object(self.api, '_local_runtime_status', return_value=self.runtime), \
             patch.object(self.api, '_launch_model_prepare') as launch:
            rows = self.api.get_alignment_models()['models']
            row = next(r for r in rows if r['id'] == QWEN)
            self.assertEqual(row['customPath'], str(self.qwen))
            self.assertTrue(row['installed'])
            result = self.api.prepare_alignment_model({'modelId': QWEN})
            self.assertTrue(result['alreadyInstalled'])
            launch.assert_not_called()
        self.assertEqual(configured_alignment_model_paths(self.env)[QWEN], str(self.qwen))
        self.save({})
        self.assertEqual(configured_alignment_model_paths(self.env), {})

    def test_missing_tokenizer_or_shard_is_actionable(self):
        (self.qwen/'merges.txt').unlink()
        status = inspect_alignment_model(QWEN, self.qwen, runtime_available=True)
        self.assertEqual(status.status, 'path_invalid')
        self.assertIn('merges.txt', status.detail)
        (self.qwen/'merges.txt').write_text('fixture')
        (self.qwen/'model.safetensors.index.json').write_text(json.dumps({'weight_map': {'a':'missing.safetensors'}}))
        self.assertIn('missing.safetensors', inspect_alignment_model(QWEN, self.qwen, runtime_available=True).detail)

    def test_qwen_plan_and_transcription_share_manual_aligner(self):
        self.save({QWEN: str(self.qwen)})
        main = self.root/'main'
        main.mkdir()
        (main/'config.json').write_text('{"model_type":"qwen3_asr"}')
        (main/'model.safetensors').write_bytes(b'fixture')
        media = self.root/'audio.wav'
        media.write_bytes(b'fixture')
        with patch.object(self.api, '_local_runtime_status', return_value=self.runtime), \
             patch('maw.local_models._missing_runtime_packages', return_value=()), \
             patch('maw.gui_web.managed_runtime_status', return_value=self.runtime):
            plan = self.api.get_local_prepare_plan({'modelId':'qwen3-asr-local','modelPath':str(main)})
            self.assertTrue(plan['ready'], plan)
            self.assertEqual(next(r for r in plan['rows'] if r['kind']=='aligner')['path'], str(self.qwen))
            request = _request_from_payload({'providerId':'local','modelId':'qwen3-asr-local',
                'localModelPath':str(main),'mediaPath':str(media),'srtPath':str(self.root/'out.srt'),
                'device':'cpu','language':'zh'}, self.env)
        self.assertEqual(request.forced_aligner, str(self.qwen))

    def test_cached_qwen_main_uses_manual_shared_component(self):
        snapshot = self.cache/'huggingface'/'hub'/'models--Qwen--Qwen3-ASR-0.6B'/'snapshots'/'fixture'
        snapshot.mkdir(parents=True)
        (snapshot/'config.json').write_text('{"model_type":"qwen3_asr"}')
        (snapshot/'model.safetensors').write_bytes(b'fixture')
        model = next(m for m in provider_by_id('local').models if m.id=='qwen3-asr-local')
        status = inspect_local_model(model, model_cache_root=self.cache, runtime_status=self.runtime,
                                     alignment_model_paths={QWEN:str(self.qwen)})
        self.assertTrue(status.installed, status)
        with patch('maw.local_models._missing_runtime_packages', return_value=()),              patch('maw.local_models.prepare_model_in_process') as worker:
            result = prepare_local_model(model, model_cache_root=self.cache, forced_aligner=str(self.qwen))
        self.assertTrue(result.installed, result)
        self.assertEqual(worker.call_args.kwargs['forced_aligner'], str(self.qwen))

    def test_invalid_saved_qwen_directory_returns_bridge_error(self):
        self.save({QWEN: str(self.root / 'missing')})
        result = self.api.prepare_local_model({'modelId':'qwen3-asr-local'})
        self.assertFalse(result['ok'])
        self.assertEqual(result['field'], 'alignmentModelPath')

    def test_firered_plan_reuses_shared_ctc_and_preserves_main_override(self):
        ctc = self.root/'ctc'
        ctc.mkdir()
        for name in ('model.int8.onnx','tokens.txt'):
            (ctc/name).write_bytes(b'fixture')
        self.save({CTC:str(ctc)})
        with patch.object(self.api,'_local_runtime_status',return_value=self.runtime):
            plan = self.api.get_local_prepare_plan({'modelId':'firered-asr2-ctc-local','fireredPunc':'none'})
            self.assertTrue(plan['ready'], plan)
            self.assertEqual(plan['rows'][1]['path'], str(ctc))
            bad = self.api.get_local_prepare_plan({'modelId':'firered-asr2-ctc-local','fireredPunc':'none',
                                                  'modelPath':str(self.root/'missing')})
            self.assertFalse(bad['ready'])
            self.assertTrue(bad['blocked'])

    def test_preferences_reject_unknown_model_and_control_characters(self):
        for paths in ({'unknown':str(self.qwen)}, {QWEN:'bad\npath'}):
            self.assertFalse(self.api.save_prefs({'alignmentModelPaths':paths})['ok'])
