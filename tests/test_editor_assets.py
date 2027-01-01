from __future__ import annotations

from tests.editor_source import editor_source_text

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
from scripts.packaging.smoke_editor import is_inline_editor_bundle  # noqa: E402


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

    def test_editor_favicon_uses_the_launcher_icon(self) -> None:
        page = edit.render_empty_editor_page()
        match = re.search(r'<link rel="icon" type="image/webp" href="data:image/webp;base64,([^"]+)"', page)
        self.assertIsNotNone(match)
        self.assertEqual(base64.b64decode(match.group(1)), (ROOT / 'assets/show.webp').read_bytes())

    def test_local_editor_about_gif_is_self_contained(self) -> None:
        page = edit.render_empty_editor_page()
        match = re.search(r'src="data:image/gif;base64,([^"]+)"', page)
        self.assertIsNotNone(match)
        self.assertEqual(base64.b64decode(match.group(1)), (edit.WEB_DIR / 'assets/moi_dancing.gif').read_bytes())

    def test_feature_mascot_uses_the_packaged_png(self) -> None:
        page = edit.render_empty_editor_page()
        match = re.search(r'data-mascot-url="data:image/png;base64,([^"]+)"', page)
        self.assertIsNotNone(match)
        self.assertEqual(base64.b64decode(match.group(1)), (edit.WEB_DIR / 'assets/moy_pride.png').read_bytes())

    def test_command_palette_entry_and_list_are_rendered(self) -> None:
        page = edit.render_empty_editor_page()
        self.assertIn('id="command-palette-open" aria-haspopup="dialog" aria-controls="command-palette"', page)
        self.assertIn('<dialog id="command-palette"', page)
        self.assertIn('id="command-palette-results" role="listbox"', page)

    def source_contract_text(self) -> str:
        return editor_source_text()

    # bundle 是构建产物（不入库）：本地未跑 pnpm install 时跳过，CI / 开发机在
    # postinstall 或显式 build 之后一定存在。
    @unittest.skipUnless(
        (ROOT / "web" / "editor" / "boot" / "editor-bundle.js").is_file(),
        "editor-bundle.js 未构建（pnpm install 的 postinstall 会自动构建）",
    )
    def test_editor_script_payload_is_one_complete_artifact(self) -> None:
        payload = edit.build_editor_scripts()
        page = edit.render_empty_editor_page()
        self.assertEqual(payload, edit.read_web_asset("editor/boot/editor-bundle.js").rstrip())
        self.assertIn(payload.splitlines()[0], page)
        scripts = re.findall(r"<script\b[^>]*>([\s\S]*?)</script>", page)
        self.assertEqual(sum(is_inline_editor_bundle(script) for script in scripts), 1)
        self.assertFalse(is_inline_editor_bundle(payload.splitlines()[0]))
        self.assertFalse(is_inline_editor_bundle("window.AsrEditorUtils; window.MAWE_I18N;"))
        metadata = json.loads(edit.read_web_asset("editor/boot/editor-bundle.meta.json"))
        self.assertEqual(metadata["entry"], "editor/boot/editor-entry.mjs")
        self.assertEqual(set(metadata["sourceFiles"]), set(metadata["inputs"]))
        self.assertEqual(
            {f"web/{source}" for source in metadata["inputs"]},
            set(metadata["metafile"]["inputs"]),
        )

    def test_frozen_renderer_uses_bundled_file_without_source_build(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            web = root / "web"
            artifact = web / "editor/boot/editor-bundle.js"
            artifact.parent.mkdir(parents=True)
            artifact.write_text("// packaged artifact\n", encoding="utf-8")
            with patch.object(edit, "WEB_DIR", web), patch.object(edit.sys, "frozen", True, create=True):
                with patch("maw.web_build._run_build", side_effect=AssertionError("frozen source build")):
                    self.assertEqual(edit.build_editor_scripts(), "// packaged artifact")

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
        zh = json.loads(edit.read_web_asset("shared/locales/editor/zh.json"))
        self.assertIn("gap.removed === false ? MAWE_I18N.t('ui.gap.inactive') : MAWE_I18N.t('ui.gap')", waveform)
        self.assertEqual((zh["ui.gap.inactive"], zh["ui.gap"]), ("空隙（未激活）", "空隙"))
        self.assertIn(f"gap.removed === false ? '{zh['ui.gap.inactive']}' : '{zh['ui.gap']}'", align_page)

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
        zh = json.loads(edit.read_web_asset("shared/locales/editor/zh.json"))
        en = json.loads(edit.read_web_asset("shared/locales/editor/en.json"))
        for stage, key, label, english in (
            ("loading_waveform_cache", "ui.reading.waveform.cache", "正在读取波形缓存…", "Reading waveform cache…"),
            ("generating_waveform", "ui.no.usable.cache.found.generating.waveform",
             "未找到可用缓存，正在生成波形…", "No usable cache found; generating waveform…"),
            ("waveform_ready", "ui.waveform.ready", "波形已就绪…", "Waveform ready…"),
            ("loading_spectral_cache", "ui.reading.spectral.cache", "正在读取频谱缓存…", "Reading spectral cache…"),
            ("loading_reapeaks_waveform", "ui.reading.reaper.waveform.cache",
             "正在读取 REAPER 波形缓存…", "Reading REAPER waveform cache…"),
        ):
            self.assertIn(f"{stage}: () => MAWE_I18N.t('{key}')", script)
            self.assertEqual(zh[key], label)
            self.assertEqual(en[key], english)
        self.assertNotIn("preparing_waveform:", script)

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

    def test_sticker_root_uses_server_validation_without_browser_picker(self) -> None:
        template = edit.read_web_asset("editor-template.html")
        script = self.source_contract_text()
        sticker_root = edit.read_web_asset("editor/io/editor-sticker-root.js")
        styles = edit.read_web_asset("editor.css")
        self.assertIn('id="sticker-root-input"', template)
        self.assertIn('id="sticker-root-read"', template)
        self.assertIn('id="sticker-root-status"', template)
        self.assertIn("SERVER_CONFIG.stickerRootUrl", script)
        self.assertIn("MaweBoot.STICKERS.splice(0, MaweBoot.STICKERS.length, ...result.stickers)", script)
        self.assertIn('id="project-sticker-root-override"', template)
        self.assertIn('id="project-sticker-root-input"', template)
        self.assertIn("function activateProjectRoot(", sticker_root)
        self.assertIn("generation !== epoch", sticker_root)
        self.assertIn("path: root, activate", sticker_root)
        self.assertIn(".sticker-root-controls", styles)
        self.assertNotIn('id="sticker-root-modal"', template)
        # Only the MP3 writer may request a project directory via the host.
        # Sticker paths still go through server validation on every platform.
        host = edit.read_web_asset("shared/host/files.js")
        mp3 = edit.read_web_asset("editor/media/mp3-m4a.js")
        self.assertIn(host, script)
        self.assertIn(mp3, script)
        outside_host = template + script.replace(host, "")
        self.assertNotIn("showDirectoryPicker", outside_host)
        for picker in ("hasDirectoryPicker", "pickDirectory"):
            self.assertIn(f"MaweHost.files.{picker}(", mp3)
            self.assertNotIn(picker, outside_host.replace(mp3, ""))
        for removed in (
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
        self.assertIn("const timeline = JSON.parse(payload)", sticker_otio)
        self.assertIn("          timeline,\n          ...revision,", sticker_otio)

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

    def test_generated_page_contains_compatibility_facades(self) -> None:
        page = edit.render_empty_editor_page()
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
        self.assertNotRegex(page, r'\bwindow\.(?:MAWE_I18N|MAWE_EDITOR_BRIDGE|MAWE_ONBOARDING|AsrWaveform|AsrGapRemoveCore)\s*=')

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
