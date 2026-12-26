from __future__ import annotations
from typing import ClassVar

from tests.compact_assertions import CompactContainerAssertions

import sys
import base64
import json
import re
from unittest.mock import patch
import tempfile
import unittest
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import edit  # noqa: E402


class EditorAssetContractTests(CompactContainerAssertions, unittest.TestCase):
    def test_inline_project_json_keeps_literal_script_tags_as_text(self) -> None:
        data = {"segments": [{"text": "原文 </script><script>window.__bad=true</script> & >"}],
                "markers": {"note": "[AI] 注：字面 </script>"}}
        template = '<script>const data=__DATA_JSON__;const filename=__FILENAME_BASE_JSON__;</script>'
        with patch.object(edit, "read_web_asset", side_effect=lambda name: template if name == "editor-template.html" else ""), patch.object(edit, "build_editor_scripts", return_value=""):
            page = edit.render_editor_page(title="", media_html="", data_json=json.dumps(data, ensure_ascii=False),
                filename_base_json=json.dumps("原文&译文"), stickers_json="[]", sticker_root_json='""', app_version="test",
                json_display="", json_name_class="", media_name_display="", media_name_title="", media_name_class="",
                server_config_json="{}")
        self.assertEqual(page.count("</script>"), 1)
        encoded = page.split('const data=', 1)[1].split(';const filename=', 1)[0]
        self.assertEqual(json.loads(encoded), data)
        self.assertNotIn("<", encoded)

    def test_generated_html_does_not_implicitly_clean_project_punctuation(self) -> None:
        # Generated 1.x HTML embeds the same startup as Server mode. Do not
        # regenerate the tracked release snapshot to verify this contract.
        page = edit.build_blank_html()
        self.assertNotIn("MaweTextCleanup.cleanPunctuation();", page)
        self.assertIn("cleanPunctuation", page)  # explicit cleanup stays available

    def test_portable_about_gif_is_self_contained(self) -> None:
        page = edit.build_blank_html()
        match = re.search(r'src="data:image/gif;base64,([^"]+)"', page)
        self.assertIsNotNone(match)
        self.assertEqual(base64.b64decode(match.group(1)), (edit.WEB_DIR / 'assets/moi_dancing.gif').read_bytes())

    def test_feature_mascot_uses_the_packaged_png(self) -> None:
        page = edit.build_blank_html()
        match = re.search(r'data-mascot-url="data:image/png;base64,([^"]+)"', page)
        self.assertIsNotNone(match)
        self.assertEqual(base64.b64decode(match.group(1)), (edit.WEB_DIR / 'assets/moy_pride.png').read_bytes())

    def test_about_credits_footer_keeps_single_source_line(self) -> None:
        # 关于页署名与其它 UI 字符串走同一套 i18n 单源翻译：模板只保留
        # 中文原文，英文由 editor-i18n 词条提供，不再双语并列两行。
        template = edit.read_web_asset("editor-template.html")
        self.assertIn("<p>来自 Moy 的用爱发电 ❤️</p>", template)
        self.assertNotIn("Made with love by Moy", template)
        i18n = edit.read_web_asset("shared/editor-i18n.js")
        self.assertIn("'来自 Moy 的用爱发电 ❤️': 'Made with love by Moy ❤️'", i18n)

    def test_command_palette_entry_and_list_are_rendered(self) -> None:
        page = edit.build_blank_html()
        self.assertIn('id="command-palette-open" aria-haspopup="dialog" aria-controls="command-palette"', page)
        self.assertIn('<dialog id="command-palette"', page)
        self.assertIn('id="command-palette-results" role="listbox"', page)

    # G06 后这些 composition 模块不再出现在清单里，
    # 但仍是 waveform.js 的显式 import 与源码契约。
    WAVEFORM_COMPOSITION_SOURCES: ClassVar[tuple[str, ...]] = (
        "editor/media/editor-thumbnails.js",
        "editor/media/waveform/thumbnails.js",
        "editor/media/waveform/media.js",
        "editor/media/waveform/render.js",
        "editor/media/waveform/cue-blocks.js",
        "editor/media/waveform/word-blocks.js",
        "editor/media/waveform/canvas.js",
        "editor/media/waveform/input.js",
    )

    def source_contract_text(self) -> str:
        """Historical source-shape checks inspect sources, not esbuild printing."""
        names = list(edit.read_editor_script_manifest()) + list(self.WAVEFORM_COMPOSITION_SOURCES)
        return "\n\n".join(edit.read_web_asset(name) for name in names)

    def test_editor_script_manifest_is_complete(self) -> None:
        manifest = edit.read_editor_script_manifest()
        self.assertEqual(len(manifest), len(set(manifest)))
        self.assertEqual(
            set(manifest),
            {
                "editor/boot/editor-boot.js",
                "editor/boot/editor-runtime.js",
                "editor/state/editor-state.js",
                "editor/state/editor-view-updates.js",
                "editor/state/editor-commands.js",
                "editor/boot/editor-host.js",
                "shared/gap-remove-core.js",
                "shared/editor-utils.js",
                "shared/editor-ja.js",
                "shared/editor-i18n.js",
                "shared/tooltip.js",
                "editor/media/waveform/constants.js",
                "editor/media/waveform/labels.js",
                "editor/media/waveform/scale.js",
                "editor/media/waveform/layout.js",
                "editor/media/waveform/settings.js",
                "editor/media/waveform/payload.js",
                "editor/media/waveform/colors.js",
                "editor/media/waveform/timing.js",
                "editor/media/waveform/visibility.js",
                "editor/media/waveform/controls.js",
                "editor/media/waveform/pointer.js",
                "editor/media/waveform/workspace.js",
                "editor/media/waveform/scale-controls.js",
                "editor/media/waveform/cue-drag.js",
                "editor/media/waveform/cue-commands.js",
                "editor/media/waveform/gap-drag.js",
                "editor/media/waveform/markers.js",
                "editor/media/waveform/cue-drag-update.js",
                "editor/media/waveform/playback.js",
                "editor/media/waveform.js",
                "editor/ui/editor-hint.js",
                "editor/media/editor-jkl.js",
                "editor/state/editor-settings.js",
                "editor/state/editor-project-settings.js",
                "editor/state/editor-multi-subtitle-core.js",
                "editor/ui/editor-gap-remove-data.js",
                "editor/styles/editor-colors.js",
                "editor/ui/editor-dom.js",
                "editor/state/editor-cue-panel-state.js",
                "editor/state/editor-history.js",
                "editor/state/editor-core-state.js",
                "editor/cues/editor-split-trim.js",
                "editor/cues/editor-split-mode.js",
                "editor/ui/editor-display-settings.js",
                "editor/ui/editor-floating-panel.js",
                "editor/ui/editor-settings-panels.js",
                "editor/ui/editor-ninja.js",
                "editor/media/editor-audio-processing.js",
                "editor/media/editor-preview-audio.js",
                "editor/media/editor-gap-playback.js",
                "editor/media/editor-media-playback.js",
                "editor/cues/editor-keyboard-targets.js",
                "editor/cues/editor-shortcuts.js",
                "editor/cues/editor-merge-adjacent.js",
                "editor/styles/editor-appearance.js",
                "editor/media/editor-preview-geometry.js",
                "editor/media/editor-playback-loop.js",
                "editor/media/editor-sticker-overlay.js",
                "editor/io/editor-export-srt.js",
                "editor/io/editor-export-timeline.js",
                "editor/io/editor-server-save.js",
                "editor/ui/editor-workspaces.js",
                "editor/io/editor-project-save.js",
                "editor/io/editor-dynamic-exports.js",
                "editor/ui/editor-export-menus.js",
                "editor/io/editor-project-media-inputs.js",
                "editor/io/editor-project-load.js",
                "editor/io/editor-loading-progress.js",
                "editor/io/editor-multi-import.js",
                "editor/media/editor-media-load.js",
                "editor/io/editor-sticker-root.js",
                "editor/cues/editor-text-process.js",
                "editor/cues/editor-text-presets.js",
                "editor/cues/editor-timed-text-edit.js",
                "editor/cues/editor-sticker-picker.js",
                "editor/cues/editor-add-cue.js",
                "editor/cues/editor-bound-drag.js",
                "editor/ui/editor-context-menus.js",
                "editor/cues/editor-text-cleanup.js",
                "editor/media/editor-waveform-init.js",
                "editor/media/editor-text-timing.js",
                "editor/cues/editor-word-timing.js",
                "editor/media/editor-media-step.js",
                "editor/styles/editor-appearance-inputs.js",
                "editor/ui/editor-behavior-hints.js",
                "editor/io/editor-server-connection.js",
                "editor/io/editor-drag-drop.js",
                "editor/io/editor-sticker-otio-export.js",
                "editor/io/editor-json-repair.js",
                "editor/ui/editor-help-panel.js",
                "editor/ui/editor-theme.js",
                "editor/ui/editor-gap-remove-ui.js",
                "editor/markers/editor-marker-editing.js",
                "editor/markers/editor-markers-panel.js",
                "editor/cues/editor-selection.js",
                "editor/cues/editor-binding-align.js",
                "editor/cues/editor-cue-panel.js",
                "editor/cues/editor-cue-elements.js",
                "editor/cues/editor-color-filter.js",
                "editor/cues/editor-search.js",
                "editor/cues/editor-inline-edit.js",
                "editor/cues/editor-split-core.js",
                "editor/cues/editor-split-context.js",
                "editor/cues/editor-segment-ops.js",
                "editor/cues/editor-nav-preview.js",
                "editor/cues/editor-cue-events.js",
                "editor/cues/editor-cue-list-anchor.js",
                "editor/cues/editor-timeline.js",
                "editor/styles/editor-speaker-labels.js",
                "editor/boot/editor.js",
                "editor/cues/editor-wiring-overlay-transfer.js",
                "editor/styles/editor-wiring-ass-font-aliases.js",
                "editor/styles/editor-wiring-ass-storage.js",
                "editor/boot/editor-wiring-initial-config.js",
                "editor/ui/editor-dom-panels.js",
                "editor/ui/editor-wiring-dom-panels.js",
                "editor/styles/editor-wiring-ass-cue-sync.js",
                "editor/styles/editor-wiring-ass-manager.js",
                "editor/styles/editor-wiring-ass-transfer.js",
                "editor/ui/editor-wiring-settings-init.js",
                "editor/ui/editor-wiring-settings-help.js",
                "editor/ui/editor-wiring-theme-split-settings.js",
                "editor/ui/editor-wiring-display-behavior.js",
                "editor/styles/editor-wiring-appearance-settings.js",
                "editor/ui/editor-wiring-gap-panel.js",
                "editor/markers/editor-wiring-markers.js",
                "editor/cues/editor-wiring-cue-panel.js",
                "editor/cues/editor-wiring-search-filter.js",
                "editor/cues/editor-wiring-overlay-split-merge.js",
                "editor/cues/editor-wiring-list-navigation.js",
                "editor/media/editor-ass-preview-refresh.js",
                "editor/media/editor-safe-area-guides.js",
                "editor/media/editor-wiring-keyboard-guards.js",
                "editor/cues/editor-wiring-word-timing.js",
                "editor/media/editor-wiring-media-controls.js",
                "editor/cues/editor-wiring-edit-shortcuts.js",
                "editor/styles/editor-wiring-font-geometry.js",
                "editor/styles/editor-wiring-ass-preview.js",
                "editor/styles/editor-wiring-ass-canvas.js",
                "editor/styles/editor-wiring-ass-frame.js",
                "editor/styles/editor-wiring-ass-cue-position.js",
                "editor/media/editor-wiring-sticker-preview.js",
                "editor/io/editor-wiring-export-context.js",
                "editor/io/editor-wiring-export-actions.js",
                "editor/io/editor-sticker-burn-plan.js",
                "editor/io/editor-wiring-burn-video.js",
                "editor/ui/editor-wiring-toolbar-menus.js",
                "editor/io/editor-wiring-project-inputs.js",
                "editor/media/editor-wiring-media-inputs.js",
                "editor/io/editor-wiring-sticker-root.js",
                "editor/cues/editor-wiring-text-tools.js",
                "editor/cues/editor-wiring-overlay-actions.js",
                "editor/ui/editor-wiring-context-menus.js",
                "editor/media/editor-wiring-waveform-hints.js",
                "editor/io/editor-wiring-server-events.js",
                "editor/io/editor-wiring-file-drop.js",
                "editor/boot/editor-startup.js",
                "editor/boot/editor-onboarding.js",
                "editor/ui/editor-command-palette.js",
                "shared/new-feats/gallery.js",
                "editor/ui/editor-new-features.js",
            },
        )

    # bundle 是构建产物（不入库）：本地未跑 pnpm install 时跳过，CI / 开发机在
    # postinstall 或显式 build 之后一定存在。
    @unittest.skipUnless(
        (ROOT / "web" / "editor" / "boot" / "editor-bundle.js").is_file(),
        "editor-bundle.js 未构建（pnpm install 的 postinstall 会自动构建）",
    )
    def test_editor_script_payload_is_one_complete_artifact(self) -> None:
        with patch.object(edit, "read_editor_script_manifest", side_effect=AssertionError("runtime source assembly")):
            payload = edit.build_editor_scripts()
            page = edit.build_blank_html()
        self.assertEqual(payload, edit.read_web_asset("editor/boot/editor-bundle.js").rstrip())
        self.assertIn(payload.splitlines()[0], page)
        metadata = json.loads(edit.read_web_asset("editor/boot/editor-bundle.meta.json"))
        self.assertEqual(metadata["sourceFiles"], list(edit.read_editor_script_manifest()))
        # G04 后清单不再是全部输入：retired 工厂经 import graph
        # 进入 bundle，inputs 是 sourceFiles 的超集。
        self.assertTrue(set(metadata["sourceFiles"]) <= set(metadata["inputs"]))
        modules = json.loads(edit.read_web_asset("editor-modules.json"))["modules"]
        # init 条目没有 MAWE.register 字面量（minify 也剥掉构建器注释）；
        # 统一用 __mawEsmInitializationTrace.push 序列核对执行顺序，
        # trace 覆盖全部清单文件且顺序即清单位次。
        trace = re.findall(r'__mawEsmInitializationTrace\.push\("([^"]+)"\)', payload)
        positions = [trace.index(item["file"]) for item in modules]
        self.assertEqual(positions, sorted(positions))

    def test_ass_pop_animation_binds_template_profile_fields_and_unlocks_params(self) -> None:
        # 单句放大出现：模板 pop 卡片、解析/导出/预览接线与 fad/pop 参数解耦
        # 必须同时存在；解耦逻辑按组名放行，fade/move/t 保持开关联动。
        template = (ROOT / "web" / "editor-template.html").read_text(encoding="utf-8")
        self.assertIn('data-ass-animation="pop.enabled"', template)
        self.assertIn('data-ass-animation="pop.fromScale"', template)
        # 放大出现允许 fromScale < 1：输入下限 0.3（防 0/负值）。
        self.assertIn('data-ass-animation="pop.fromScale" min="0.3"', template)
        self.assertIn('data-ass-animation="pop.inMs"', template)
        self.assertIn('data-ass-animation="pop.accel"', template)
        manager = edit.read_web_asset("editor/styles/editor-wiring-ass-manager.js")
        self.assertIn("group !== 'fad' && group !== 'pop'", manager)
        self.assertIn("data-ass-animation", manager)
        animation = edit.read_web_asset("shared/utils/ass-animation.js")
        self.assertIn("assSentenceAnimationTags", animation)
        self.assertIn("assPopTransformTag", animation)
        preview = edit.read_web_asset("editor/styles/editor-wiring-ass-preview.js")
        self.assertIn("stripSentencePopMarkers", preview)
        self.assertIn("pop: item.pop || null", preview)
        canvas = edit.read_web_asset("editor/styles/editor-wiring-ass-canvas.js")
        self.assertIn("animation.popScale", canvas)
        styles_py = (ROOT / "maw" / "ass_styles.py").read_text(encoding="utf-8")
        self.assertIn('"pop": {"enabled": False, "fromScale": 0.7, "inMs": 120, "accel": 1}', styles_py)

    def test_ass_karaoke_binds_profile_toggle_secondary_row_and_gate(self) -> None:
        # 逐字换色（\k）：方案卡片、次色独占行（含提示文案）与「方案未开启时
        # 禁用次色」的门控必须同时存在；改名后卡片文案与提示保持一致。
        template = (ROOT / "web" / "editor-template.html").read_text(encoding="utf-8")
        self.assertIn('data-ass-animation="karaoke.enabled"', template)
        self.assertIn("\\k 逐字换色（卡拉OK）", template)
        self.assertIn('id="ass-style-karaoke-row"', template)
        self.assertIn('id="ass-style-secondary-color"', template)
        # 提示文案点名开关所在位置；次色行不再藏在四个复选框中间，
        # 也不再带 hidden 属性。
        self.assertIn("仅在「输出方案」中勾选「\\k 逐字换色（卡拉OK）」时生效", template)
        self.assertNotIn('id="ass-style-secondary-color-field" hidden', template)
        manager = edit.read_web_asset("editor/styles/editor-wiring-ass-manager.js")
        self.assertIn("ass-style-karaoke-row", manager)
        self.assertIn("assExportProfileId", manager)
        css = (ROOT / "web" / "editor.css").read_text(encoding="utf-8")
        self.assertIn(".ass-style-karaoke-row", css)
        self.assertIn(".ass-style-karaoke-row.is-disabled", css)

    def test_ass_frame_preview_wires_template_module_and_styles(self) -> None:
        # 单帧实际画面预览：设置页入口按钮、浮层窗口、接线模块与样式必须同时存在。
        template = (ROOT / "web" / "editor-template.html").read_text(encoding="utf-8")
        self.assertIn('id="ass-frame-preview-open"', template)
        self.assertIn('id="ass-frame-window"', template)
        self.assertIn('id="ass-frame-render"', template)
        # 播放中的陈旧画面提示：灰色斜纹 + 暂停后自动重渲染。
        self.assertIn('id="ass-frame-stale"', template)
        # 窗口内两个开关：暂停叠加实际帧（默认关）与自动渲染（默认开）。
        self.assertIn('id="ass-frame-stage-toggle"', template)
        self.assertIn('id="ass-frame-auto-toggle"', template)
        self.assertIn('id="ass-frame-size"', template)
        module = edit.read_web_asset("editor/styles/editor-wiring-ass-frame.js")
        self.assertIn("assFrameUrl", module)
        self.assertIn("MaweExportSrt.buildAss({ preview: true })", module)
        self.assertIn("addEventListener('seeked'", module)
        self.assertIn("addEventListener('pause'", module)
        self.assertIn("assFrameStagePreview", module)
        self.assertIn("assFrameAutoRender", module)
        settings = edit.read_web_asset("shared/utils/settings.js")
        self.assertIn("assFrameStagePreview: savedSettings.assFrameStagePreview === true", settings)
        self.assertIn("assFrameAutoRender: savedSettings.assFrameAutoRender !== false", settings)
        styles = edit.read_web_asset("editor.css")
        self.assertIn(".ass-frame-window {", styles)
        self.assertIn(".ass-frame-stale {", styles)
        self.assertIn('.ass-frame-options button[aria-pressed="true"]', styles)
        # 实际画面窗口的滚动容器使用项目统一滚动条样式。
        self.assertIn(".ass-frame-window-body::-webkit-scrollbar-thumb", styles)

    def test_waveform_gap_display_type_uses_shared_core_and_subtle_protected_style(self) -> None:
        waveform = self.source_contract_text()
        styles = edit.read_web_asset("waveform.css")
        self.assertIn("getGapRemoveDisplayType", waveform)
        self.assertIn("isGapRemoveDisplayProtected", waveform)
        self.assertIn("block.classList.toggle('restored', gap.removed === false)", waveform)
        self.assertIn("waveform-gap-block.protected", styles)
        self.assertIn("box-shadow: inset 0 0 0 4px", styles)
        self.assertIn("this.options.getGapRemoveGaps?.() || []", waveform)

    def test_gap_state_labels_match_in_mawe_and_align(self) -> None:
        waveform = self.source_contract_text()
        align_page = (ROOT / "server-align" / "index.html").read_text(encoding="utf-8")
        label = "gap.removed === false ? '空隙（未激活）' : '空隙'"
        self.assertIn(label, waveform)
        self.assertIn(label, align_page)

    def test_gap_manual_drag_uses_blue_handles_and_preview_in_both_editors(self) -> None:
        waveform_styles = edit.read_web_asset("waveform.css")
        align_page = (ROOT / "server-align" / "index.html").read_text(encoding="utf-8")
        for styles, handle, dragging in (
            (waveform_styles, ".waveform-gap-handle::after", ".waveform-gap-block.dragging"),
            (align_page, ".gap-handle::after", ".gap-range.dragging"),
        ):
            self.assertIn(handle, styles)
            self.assertIn(dragging, styles)
            self.assertIn("background: #5ab6ff", styles)
            self.assertIn("rgba(94", styles)

    def test_gap_core_exposes_restore_and_clear_semantics(self) -> None:
        core = edit.read_web_asset("shared/gap-remove-core.js")
        self.assertIn("function getGapRemoveDisplayGaps", core)
        self.assertIn("removed: false", core)
        self.assertIn("function removeGapRemoveProvenanceRange", core)
        self.assertIn("GAP_DISPLAY_PROJECTION_CACHE", core)
        self.assertIn("function moveGapRemoveProvenance", core)
        self.assertIn("function absorbGapRemoveProvenanceRanges", core)
        self.assertIn("GAP_REMOVE_MANUAL_OPERATION_MOVE", core)
        self.assertIn("cleared_ranges", core)
        self.assertNotIn("underlying", core)

    def test_editor_overall_gap_move_uses_shared_provenance_operation(self) -> None:
        script = edit.read_web_asset("editor/ui/editor-gap-remove-ui.js")
        start = script.index("function translateManualGap(")
        end = script.index("function resizeManualGapBoundary(", start)
        section = script[start:end]
        self.assertIn("core.moveGapRemoveProvenance", section)
        self.assertNotIn("original.start, end: original.end, removed: false", section)

    def test_shrink_gaps_replaces_audio_source_without_manual_override(self) -> None:
        script = edit.read_web_asset("editor/ui/editor-gap-remove-ui.js")
        start = script.index("function shrinkExistingGaps()")
        end = script.index("function readGapRemoveDisableSettings()", start)
        section = script[start:end]
        self.assertIn("core.replaceGapRemoveProvenanceSource", section)
        self.assertIn("state.manual_corrections = provenance.manual_overrides.length > 0", section)
        self.assertNotIn("commitManualGapRemoveChange(state, overrides)", section)

    def test_template_uses_one_script_token(self) -> None:
        template = edit.read_web_asset("editor-template.html")
        self.assertEqual(template.count("__EDITOR_SCRIPTS_JS__"), 1)
        for legacy_token in (
            "__EDITOR_UTILS_JS__",
            "__EDITOR_I18N_JS__",
            "__WAVEFORM_JS__",
            "__EDITOR_JS__",
            "__EDITOR_ONBOARDING_JS__",
        ):
            self.assertNotIn(legacy_token, template)

    def test_server_connection_warning_uses_shared_editor_contract(self) -> None:
        template = edit.read_web_asset("editor-template.html")
        styles = edit.read_web_asset("editor.css")
        script = edit.read_web_asset("editor/io/editor-server-connection.js")
        self.assertIn('id="server-connection-banner"', template)
        self.assertIn("SERVER_CONNECTION_FAILURE_THRESHOLD", script)
        self.assertIn("function checkServerConnection()", script)
        self.assertIn(".server-connection-banner", styles)
        self.assertIn(".server-connection-banner[hidden]", styles)

    def test_server_startup_labels_distinguish_waveform_cache_and_generation(self) -> None:
        script = edit.read_web_asset("editor/io/editor-server-connection.js")
        for label in (
            "loading_waveform_cache: '正在读取波形缓存…'",
            "generating_waveform: '未找到可用缓存，正在生成波形…'",
            "waveform_ready: '波形已就绪…'",
            "loading_spectral_cache: '正在读取频谱缓存…'",
            "loading_reapeaks_waveform: '正在读取 REAPER 波形缓存…'",
            "loading_waveform_cache: 'Reading waveform cache…'",
            "generating_waveform: 'No usable cache found; generating waveform…'",
        ):
            self.assertIn(label, script)
        self.assertNotIn("preparing_waveform: '正在生成波形…'", script)

    def test_hint_stack_stays_above_floating_surfaces(self) -> None:
        styles = edit.read_web_asset("editor.css")
        hint_stacks = re.search(r"(?m)^\s*#hint-stack\s*,\s*#hint-stack-bottom-right\s*\{([^}]*)\}", styles)
        self.assertIsNotNone(hint_stacks)
        self.assertRegex(hint_stacks.group(1), r"\bz-index\s*:\s*490\s*;")

    def test_server_onboarding_uses_user_settings_across_random_ports(self) -> None:
        script = edit.read_web_asset("editor/boot/editor-onboarding.js")
        self.assertIn("serverOnboardingPersistenceEnabled", script)
        self.assertIn("SERVER_CONFIG.onboardingStatus", script)
        self.assertIn("body: JSON.stringify({ onboardingStatus: status })", script)
        self.assertIn("keepalive: true", script)

    def test_new_project_action_precedes_open_project(self) -> None:
        template = edit.read_web_asset("editor-template.html")
        self.assertIn('id="new-project"', template)
        self.assertLess(template.index('id="new-project"'), template.index('id="open-project"'))

    def test_editor_sources_expose_checkpointed_import_contract(self) -> None:
        script = self.source_contract_text()
        project_load = edit.read_web_asset("editor/io/editor-project-load.js")
        project_save = edit.read_web_asset("editor/io/editor-project-save.js")
        server_save = edit.read_web_asset("editor/io/editor-server-save.js")
        for seam in (
            "function buildBlankProject()",
            "function suggestedProjectName(",
            "async function createProjectCheckpoint(",
            "async function ensureProjectCheckpointForImport(",
            "function applyCanonicalProject(",
        ):
            self.assertIn(seam, project_load)
        self.assertIn("let projectFileHandle = null", server_save)
        self.assertIn("function saveProjectToHandle(", project_save)
        self.assertIn("function saveCurrentProject(", project_save)
        self.assertIn("function detachServerProjectSaving(", project_load)
        self.assertNotIn("SERVER_CONFIG.createUrl", script)
        self.assertNotIn("!projectLoadedFromSrt", script + project_load + project_save + server_save)

    def test_ass_style_library_saves_require_token_and_flush_before_unload(self) -> None:
        script = self.source_contract_text()
        # 共享样式库写入必须携带页面请求令牌（服务器 403 契约见 test_local_editor_server）。
        self.assertIn("requestToken: MaweBoot.SERVER_CONFIG?.requestToken || ''", script)
        # debounce 定时器在刷新/关闭/切后台时不保证触发；dirty 状态必须用
        # keepalive 请求在 pagehide / visibilitychange 时补发最后一次修改。
        self.assertIn("function flushAssStyleLibraryOnUnload()", script)
        self.assertIn("keepalive: true", script)
        self.assertIn("window.addEventListener('pagehide', flushAssStyleLibraryOnUnload)", script)
        self.assertIn("if (document.visibilityState === 'hidden') {\n    flushAssStyleLibraryOnUnload();", script)

    def test_sticker_root_uses_server_validation_and_launcher_picker(self) -> None:
        template = edit.read_web_asset("editor-template.html")
        script = self.source_contract_text()
        sticker_root = edit.read_web_asset("editor/io/editor-sticker-root.js")
        styles = edit.read_web_asset("editor.css")
        self.assertIn('id="sticker-root-input"', template)
        self.assertIn('id="sticker-root-read"', template)
        self.assertIn('id="sticker-root-status"', template)
        self.assertIn('id="sticker-root-browse" hidden', template)
        self.assertIn('id="project-sticker-root-browse" hidden', template)
        self.assertIn("'/api/stickers/native-pick-root'", sticker_root)
        self.assertIn("const { stickerRootUrl, requestToken } = MaweBoot.SERVER_CONFIG", sticker_root)
        self.assertIn("MaweHost.server.fetch(stickerRootUrl", sticker_root)
        self.assertIn("...MaweServerSave.currentServerBinding", sticker_root)
        self.assertIn("MaweBoot.STICKERS.splice(0, MaweBoot.STICKERS.length, ...result.stickers)", script)
        self.assertIn('id="project-sticker-root-override"', template)
        self.assertIn('id="project-sticker-root-input"', template)
        self.assertIn("function activateProjectRoot()", sticker_root)
        self.assertIn("generation !== epoch", sticker_root)
        self.assertIn("path: root, activate", sticker_root)
        self.assertIn(".sticker-root-controls", styles)
        self.assertNotIn('id="sticker-root-modal"', template)
        for removed in (
            "showDirectoryPicker",
            "webkitdirectory",
            "sticker-root-folder-input",
            "applyStickerFiles",
            "collectStickerEntries",
            "[本地]",
        ):
            self.assertNotIn(removed, template + script)

    def test_sticker_otio_exposes_portable_mode_and_relative_metadata(self) -> None:
        template = edit.read_web_asset("editor-template.html")
        script = self.source_contract_text()
        self.assertIn('id="sticker-otio-export-mode"', template)
        self.assertIn('option value="portable"', template)
        otio_script = edit.read_web_asset("editor/io/editor-export-timeline.js")
        sticker_otio = edit.read_web_asset("editor/io/editor-sticker-otio-export.js")
        self.assertIn("sticker_rel: sticker.rel || ''", otio_script)
        self.assertIn("sticker_rel: sticker.sticker_rel", edit.read_web_asset("editor/io/editor-export-timeline.js"))
        self.assertIn("MaweBoot.SERVER_CONFIG?.canPortableStickerExport", sticker_otio)
        self.assertIn("MaweBoot.SERVER_CONFIG?.portableStickerExportUrl", sticker_otio)
        self.assertIn("'stickers', MaweExportTimeline.buildStickerOtio", script)
        self.assertIn("'gap-removed-stickers', MaweExportTimeline.buildGapRemovedStickerOtio", script)
        self.assertIn("timeline: JSON.parse(payload)", edit.read_web_asset("editor/io/editor-sticker-otio-export.js"))

    def test_portable_sticker_export_capability_syncs_after_project_binding(self) -> None:
        script = self.source_contract_text()
        sticker_otio = edit.read_web_asset("editor/io/editor-sticker-otio-export.js")
        self.assertIn("function syncStickerOtioExportMode()", sticker_otio)
        self.assertIn("portableStickerExportOption.disabled = !available", sticker_otio)
        self.assertIn("stickerOtioExportMode.value = available", sticker_otio)
        self.assertIn("? MaweSettings.EDITOR_SETTINGS.stickerOtioExportMode", sticker_otio)
        self.assertIn(": 'original'", sticker_otio)
        self.assertIn("stickerOtioExportMode: 'original'", edit.read_web_asset("editor/state/editor-settings.js"))
        self.assertIn(
            "MaweSettings.updateEditorSettings({ stickerOtioExportMode: MaweStickerOtioExport.stickerOtioExportMode.value })",
            script,
        )
        # 便携导出能力只在服务器渲染绑定工程时开启；浏览器句柄工程不被服务器
        # 跟踪，解除保存时必须一并关闭，避免把导出写到服务器旧工程目录。
        self.assertIn("MaweBoot.SERVER_CONFIG.canPortableStickerExport = false", edit.read_web_asset("editor/io/editor-project-load.js"))
        self.assertNotIn("SERVER_CONFIG.canPortableStickerExport = true", script)
        self.assertIn("if (!syncStickerOtioExportMode()) {", sticker_otio)
        self.assertIn("function configureServerSaveControls()", edit.read_web_asset("editor/io/editor-server-save.js"))
        # 同步统一收敛在 configureServerSaveControls 末尾：保存目标变化
        # （服务器绑定 / 浏览器句柄 / 解除）都流经它重算便携导出可用性。
        self.assertEqual(edit.read_web_asset("editor/io/editor-server-save.js").count("MaweStickerOtioExport.syncStickerOtioExportMode();"), 1)
        self.assertNotIn("const portableStickerExportEnabled", script)

    def test_generated_page_contains_compatibility_facades_in_order(self) -> None:
        page = edit.build_blank_html()
        tokens = set(re.findall(r"__[A-Z][A-Z0-9_]+__",
                                edit.read_web_asset("editor-template.html") + self.source_contract_text()))
        for token in tokens:
            self.assertNotIn(token, page, token)
        self.assertIn(
            f'<span class="app-version" id="app-version" data-label="版本号">版本号 v{edit.get_app_version()}</span>',
            page,
        )
        # 便携页禁止携带「生成时间：…」式硬编码时间戳；「正在生成时间线 OTIOZ…」
        # 这类把「生成时间」作为前缀子串的普通文案不受限制。
        self.assertNotRegex(page, r"生成时间\s*[:：]")
        # Bundle minification can rename local parameters and remove whitespace;
        # assert the public facade assignments and their order, not source spelling.
        # editor-utils 已是 init 模块：esbuild 把定义提升到 bundle 顶部，
        # 静态扫描函数体内的 window.AsrEditorUtils= 不再反映运行时顺序。
        # editor-utils 的顺序用 __mawEsmInitializationTrace.push 序列核对；
        # 尚未 init 化的门面仍按静态标记核对相对位置。
        pushed = re.findall(r'__mawEsmInitializationTrace\.push\("([^"]+)"\)', page)
        self.assertIn("shared/gap-remove-core.js", pushed)
        self.assertIn("shared/editor-utils.js", pushed)
        self.assertLess(pushed.index("shared/gap-remove-core.js"),
                        pushed.index("shared/editor-utils.js"))
        # AsrWaveform 已随 G05 init 化：定义被 esbuild 提升，
        # 运行时顺序由 trace 序列核对（见
        # test_editor_script_payload_is_one_complete_artifact）；
        # 其余仍 classic 的门面继续按静态标记核对相对位置。
        markers = (
            r'Object\.defineProperty\([^,]+,\s*["\']MAWE["\']',
            r'(?<![\w$])[A-Za-z_$][\w$]*\.AsrGapRemoveCore\s*=',
            r'(?<![\w$])[A-Za-z_$][\w$]*\.MAWE_I18N\s*=',
            r'\bwindow\.MAWE_EDITOR_BRIDGE\s*=',
            r'\bwindow\.MAWE_ONBOARDING\s*=',
        )
        indices = []
        for marker in markers:
            match = re.search(marker, page)
            self.assertIsNotNone(match, f"Missing facade assignment: {marker}")
            indices.append(match.start())
        self.assertEqual(indices, sorted(indices))
        self.assertIn('window.AsrWaveform=', page)
        self.assertLess(pushed.index('editor/media/waveform.js'),
                        pushed.index('editor/io/editor-sticker-otio-export.js'))

class StickerScanTests(unittest.TestCase):
    def test_scan_stickers_keeps_images_when_dimensions_are_unreadable(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            sticker = Path(directory) / "broken.png"
            sticker.write_bytes(b"not-a-png")
            stderr = StringIO()
            with redirect_stderr(stderr):
                root, stickers = edit.scan_stickers(Path(directory))

        self.assertTrue(root)
        self.assertEqual(stickers, [{"name": "broken", "filename": "broken.png", "rel": "broken.png"}])
        self.assertIn("无法读取尺寸", stderr.getvalue())


if __name__ == "__main__":
    unittest.main()
