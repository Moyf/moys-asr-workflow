from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from maw.project import PROJECT_SCHEMA
from maw.postprocess_io import _available_output, write_artifacts


class PostprocessOutputNamingTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.project_path = self.root / "clip.mosp"
        self.project_path.write_text(
            json.dumps({"segments": [{"start": 0, "end": 1000, "text": "字幕"}]}, ensure_ascii=False),
            encoding="utf-8",
        )

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_available_output_localizes_known_operations(self) -> None:
        source = self.project_path

        self.assertEqual(
            _available_output(source, "ocr-dedup", ".srt", lang="zh").name,
            "clip.OCR去重.srt",
        )
        self.assertEqual(
            _available_output(source, "ocr-dedup", ".srt", lang="en").name,
            "clip.ocr-dedup.srt",
        )
        self.assertEqual(
            _available_output(source, "postprocess", ".srt", lang="zh").name,
            "clip.后处理.srt",
        )
        self.assertEqual(
            _available_output(source, "postprocess", ".srt", lang="en").name,
            "clip.postprocess.srt",
        )
        self.assertEqual(
            _available_output(source, "match", ".srt", lang="zh").name,
            "clip.文稿匹配.srt",
        )
        self.assertEqual(
            _available_output(source, "match", ".srt", lang="en").name,
            "clip.match.srt",
        )
        self.assertEqual(
            _available_output(source, "proofread", ".srt", lang="zh").name,
            "clip.校对文本.srt",
        )
        self.assertEqual(
            _available_output(source, "proofread", ".srt", lang="en").name,
            "clip.proofread.srt",
        )
        self.assertEqual(
            _available_output(source, "replace", ".srt", lang="zh").name,
            "clip.批量替换.srt",
        )
        self.assertEqual(
            _available_output(source, "resegment", ".srt", lang="zh").name,
            "clip.重新断句.srt",
        )
        self.assertEqual(
            _available_output(source, "custom", ".srt", lang="zh").name,
            "clip.自定义.srt",
        )
        self.assertEqual(
            _available_output(source, "replace.traditional", ".srt", lang="zh").name,
            "clip.批量替换.转繁体.srt",
        )
        self.assertEqual(
            _available_output(source, "replace.traditional", ".srt", lang="en").name,
            "clip.replace.traditional.srt",
        )

    def test_available_output_unknown_operation_keeps_legacy_ascii_token(self) -> None:
        source = self.project_path
        for lang in ("zh", "en"):
            # 不在命名契约内、也不是翻译形态的 operation 两种界面都走 legacy ASCII。
            self.assertEqual(
                _available_output(source, "custom-op", ".srt", lang=lang).name,
                "clip.custom-op.srt",
            )

    def test_available_output_localizes_hyphenated_translation_in_zh_only(self) -> None:
        source = self.project_path
        # zh 界面：纯翻译段与 bilingual/combined 组合都本地化（标记本地化并保留点分隔）。
        self.assertEqual(
            _available_output(source, "translate-zh", ".srt", lang="zh").name,
            "clip.翻译为中文.srt",
        )
        self.assertEqual(
            _available_output(source, "translate-en", ".srt", lang="zh").name,
            "clip.翻译为英文.srt",
        )
        self.assertEqual(
            _available_output(source, "translate-zh-bilingual", ".srt", lang="zh").name,
            "clip.翻译为中文.双语合一.srt",
        )
        self.assertEqual(
            _available_output(source, "translate-en-combined", ".mosp", lang="zh").name,
            "clip.翻译为英文.整合.mosp",
        )
        # 未知 target 原样保留英文段。
        self.assertEqual(
            _available_output(source, "translate-ja", ".srt", lang="zh").name,
            "clip.translate-ja.srt",
        )
        # en 界面：与改动前逐字节一致（连字符原样）。
        self.assertEqual(
            _available_output(source, "translate-zh", ".srt", lang="en").name,
            "clip.translate-zh.srt",
        )
        self.assertEqual(
            _available_output(source, "translate-en", ".srt", lang="en").name,
            "clip.translate-en.srt",
        )
        self.assertEqual(
            _available_output(source, "translate-zh-bilingual", ".srt", lang="en").name,
            "clip.translate-zh-bilingual.srt",
        )
        self.assertEqual(
            _available_output(source, "translate-en-combined", ".mosp", lang="en").name,
            "clip.translate-en-combined.mosp",
        )

    def test_available_output_localizes_underscore_bases_in_zh_and_keeps_legacy_in_en(self) -> None:
        source = self.project_path
        # zh 界面：下划线 base（工具箱 ID）与混合形态同样本地化。
        self.assertEqual(
            _available_output(source, "translate_zh", ".srt", lang="zh").name,
            "clip.翻译为中文.srt",
        )
        self.assertEqual(
            _available_output(source, "translate_en", ".mosp", lang="zh").name,
            "clip.翻译为英文.mosp",
        )
        self.assertEqual(
            _available_output(source, "translate_zh-bilingual", ".srt", lang="zh").name,
            "clip.翻译为中文.双语合一.srt",
        )
        # en 界面：沿用 legacy ASCII 清洗，输出与改动前逐字节一致。
        self.assertEqual(
            _available_output(source, "translate_zh", ".srt", lang="en").name,
            "clip.translate-zh.srt",
        )
        self.assertEqual(
            _available_output(source, "translate_en", ".mosp", lang="en").name,
            "clip.translate-en.mosp",
        )
        self.assertEqual(
            _available_output(source, "translate_zh-bilingual", ".srt", lang="en").name,
            "clip.translate-zh-bilingual.srt",
        )

    def test_conflict_counter_applies_to_localized_names(self) -> None:
        output_directory = self.root / "out"
        output_directory.mkdir()
        source = self.project_path

        first = _available_output(source, "ocr-dedup", ".srt", output_directory=output_directory, lang="zh")
        self.assertEqual(first.name, "clip.OCR去重.srt")
        first.touch()

        second = _available_output(source, "ocr-dedup", ".srt", output_directory=output_directory, lang="zh")
        self.assertEqual(second.name, "clip.OCR去重-2.srt")
        second.touch()

        third = _available_output(source, "ocr-dedup", ".srt", output_directory=output_directory, lang="zh")
        self.assertEqual(third.name, "clip.OCR去重-3.srt")

    def test_project_and_srt_share_input_validation_and_keep_final_validation(self) -> None:
        from maw.project import validate_project
        from maw.project_io import serialize_mosp

        project = json.loads(self.project_path.read_text(encoding="utf-8"))
        project["segments"][0].update(_dirty=True, vendor={"_dirty": 42})
        before = json.dumps(project)
        with mock.patch("maw.project.validate_project", wraps=validate_project) as validate:
            artifact = write_artifacts(
                project, source_project_path=self.project_path, source_srt_path=None,
                operation="ai_cleanup", write_project=True, write_srt=True,
            )
        self.assertEqual(validate.call_count, 2)
        self.assertNotIn("_dirty", validate.call_args.args[0]["tracks"][0]["segments"][0])
        self.assertEqual(json.dumps(project), before)
        assert artifact.project_path and artifact.srt_path
        self.assertEqual(artifact.project_path.read_text(encoding="utf-8"), serialize_mosp(project))
        self.assertIn("字幕", artifact.srt_path.read_text(encoding="utf-8"))

    def test_separate_srt_input_still_validates_before_writing_either_file(self) -> None:
        from maw.project import ProjectValidationFailed

        project = json.loads(self.project_path.read_text(encoding="utf-8"))
        options = dict(source_project_path=self.project_path, source_srt_path=None,
                       operation="ai_cleanup", write_project=True, write_srt=True)
        before = set(self.root.iterdir())
        with self.assertRaises(ProjectValidationFailed):
            write_artifacts(project, **options, srt_project={"schema": "unsupported", "segments": []})
        self.assertEqual(set(self.root.iterdir()), before)

        separate = {"segments": [{"start": 0, "end": 1000, "text": "译文"}]}
        artifact = write_artifacts(project, **options, srt_project=separate)
        assert artifact.project_path and artifact.srt_path
        saved = json.loads(artifact.project_path.read_text(encoding="utf-8"))
        self.assertEqual(saved["tracks"][0]["segments"][0]["text"], "字幕")
        self.assertIn("译文", artifact.srt_path.read_text(encoding="utf-8"))
    def test_grouped_pair_partial_publication_preserves_public_files_on_collision(self):
        import os
        import errno
        from maw import postprocess_io
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            project, srt = root / "result.mosp", root / "result.srt"
            original_link = os.link
            def collide(source, target):
                if target == srt:
                    srt.write_bytes(b"concurrent user file")
                return original_link(source, target)
            with mock.patch.object(postprocess_io.os, "link", side_effect=collide):
                with self.assertRaisesRegex(OSError, postprocess_io.ARTIFACT_PAIR_PARTIAL_PUBLISH):
                    postprocess_io._publish_artifact_pair(((project, "{}"), (srt, "subtitle")))
            self.assertEqual(project.read_text(), "{}")
            self.assertEqual(srt.read_bytes(), b"concurrent user file")
            self.assertEqual(set(root.iterdir()), {project, srt})
            project.unlink()
            srt.unlink()
            # The same protections must hold on filesystems without hard links.
            with mock.patch.object(postprocess_io.os, "link", side_effect=OSError(errno.ENOTSUP, "no hard links")):
                postprocess_io._publish_artifact_pair(((project, "{}"), (srt, "subtitle")))
            self.assertEqual(project.read_text(), "{}")
            self.assertEqual(srt.read_text(encoding="utf-8-sig"), "subtitle")

    def test_grouped_pair_partial_publication_never_deletes_replaced_output(self):
        import os
        from maw import postprocess_io
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            project, srt = root / "result.mosp", root / "result.srt"
            original_link = os.link
            def replaced(source, target):
                if target == srt:
                    project.unlink()
                    project.write_bytes(b"user replacement")
                    raise OSError("second publication failed")
                return original_link(source, target)
            with mock.patch.object(postprocess_io.os, "link", side_effect=replaced):
                with self.assertRaisesRegex(OSError, postprocess_io.ARTIFACT_PAIR_PARTIAL_PUBLISH):
                    postprocess_io._publish_artifact_pair(((project, "{}"), (srt, "subtitle")))
            self.assertEqual(project.read_bytes(), b"user replacement")
            self.assertFalse(srt.exists())

    def test_partial_publication_never_calls_unlink_even_if_path_could_swap_at_unlink(self):
        import os
        from maw import postprocess_io
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            project, srt = root / "result.mosp", root / "result.srt"
            real_link, real_unlink = os.link, Path.unlink
            attempted = []
            def fail_second(source, target):
                if target == srt:
                    raise OSError("publication failed")
                return real_link(source, target)
            def swap_at_unlink(path, *args, **kwargs):
                if path == project:
                    attempted.append(path)
                    real_unlink(path)
                    project.write_bytes(b"concurrent user replacement")
                return real_unlink(path, *args, **kwargs)
            with (mock.patch.object(postprocess_io.os, "link", side_effect=fail_second),
                  mock.patch.object(Path, "unlink", autospec=True, side_effect=swap_at_unlink)):
                with self.assertRaisesRegex(OSError, postprocess_io.ARTIFACT_PAIR_PARTIAL_PUBLISH):
                    postprocess_io._publish_artifact_pair(((project, "{}"), (srt, "subtitle")))
            self.assertFalse(attempted)
            self.assertEqual(project.read_text(), "{}")
            self.assertFalse(srt.exists())
            self.assertEqual(set(root.iterdir()), {project})

    def test_write_artifacts_localizes_known_operation_file_names(self) -> None:
        output_directory = self.root / "out"
        output_directory.mkdir()
        project = json.loads(self.project_path.read_text(encoding="utf-8"))

        with mock.patch("maw.output_naming.resolve_lang", return_value="zh"):
            zh = write_artifacts(
                project,
                source_project_path=self.project_path,
                source_srt_path=None,
                operation="ocr-dedup",
                write_project=True,
                write_srt=True,
                output_directory=output_directory,
            )
        self.assertEqual(zh.project_path.name, "clip.OCR去重.mosp")
        self.assertEqual(zh.srt_path.name, "clip.OCR去重.srt")
        self.assertEqual(json.loads(zh.project_path.read_text(encoding="utf-8"))["schema"], PROJECT_SCHEMA)

        with mock.patch("maw.output_naming.resolve_lang", return_value="en"):
            en = write_artifacts(
                project,
                source_project_path=self.project_path,
                source_srt_path=None,
                operation="ocr-dedup",
                write_project=True,
                write_srt=True,
                output_directory=output_directory,
            )
        self.assertEqual(en.project_path.name, "clip.ocr-dedup.mosp")
        self.assertEqual(en.srt_path.name, "clip.ocr-dedup.srt")

    def test_write_artifacts_unknown_operation_keeps_existing_file_names(self) -> None:
        output_directory = self.root / "out"
        output_directory.mkdir()
        project = json.loads(self.project_path.read_text(encoding="utf-8"))

        with mock.patch("maw.output_naming.resolve_lang", return_value="zh"):
            artifact = write_artifacts(
                project,
                source_project_path=self.project_path,
                source_srt_path=None,
                operation="custom-op",
                write_project=True,
                write_srt=True,
                output_directory=output_directory,
            )
        self.assertEqual(artifact.project_path.name, "clip.custom-op.mosp")
        self.assertEqual(artifact.srt_path.name, "clip.custom-op.srt")

    def test_write_artifacts_localizes_translation_operation_file_names(self) -> None:
        output_directory = self.root / "out"
        output_directory.mkdir()
        project = json.loads(self.project_path.read_text(encoding="utf-8"))

        with mock.patch("maw.output_naming.resolve_lang", return_value="zh"):
            zh = write_artifacts(
                project,
                source_project_path=self.project_path,
                source_srt_path=None,
                operation="translate-zh-bilingual",
                write_project=True,
                write_srt=True,
                output_directory=output_directory,
            )
        self.assertEqual(zh.project_path.name, "clip.翻译为中文.双语合一.mosp")
        self.assertEqual(zh.srt_path.name, "clip.翻译为中文.双语合一.srt")

        with mock.patch("maw.output_naming.resolve_lang", return_value="en"):
            en = write_artifacts(
                project,
                source_project_path=self.project_path,
                source_srt_path=None,
                operation="translate-zh-bilingual",
                write_project=True,
                write_srt=True,
                output_directory=output_directory,
            )
        self.assertEqual(en.project_path.name, "clip.translate-zh-bilingual.mosp")
        self.assertEqual(en.srt_path.name, "clip.translate-zh-bilingual.srt")
