import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweHistory } from '../state/editor-history.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweAppearance } from '../styles/editor-appearance.js';
import { MaweAssFrame } from '../styles/editor-wiring-ass-frame.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweMediaPlayback } from './editor-media-playback.js';
import { MawePlaybackLoop } from './editor-playback-loop.js';
import { MawePreviewGeometry } from './editor-preview-geometry.js';
import { MaweStickerOverlay } from './editor-sticker-overlay.js';
export let MaweStickerPreviewWiring;
export function initMaweStickerPreviewWiring() {
// === 表情包预览（视频画面内）===
// 层位置/尺寸由 preview.sticker 几何驱动（默认右上角）；点击后可拖动/缩放，与字幕预览同一套交互。

MaweStickerOverlay.stickerOverlayLayer.id = 'sticker-overlay-layer';
MaweStickerOverlay.stickerOverlayLayer.className = 'geo-box';
MaweStickerOverlay.stickerOverlayLayer.tabIndex = 0;
MaweStickerOverlay.stickerOverlayLayer.setAttribute('role', 'group');
function refreshStickerPreviewLabel() {
  MaweStickerOverlay.stickerOverlayLayer.setAttribute('aria-label', MAWE_I18N.t('ui.sticker.preview.position.drag.to.adjust.arrow.keys.move'));
}
refreshStickerPreviewLabel();
document.addEventListener('mawe:languagechange', refreshStickerPreviewLabel);

MaweStickerOverlay.stickerOverlayContent.className = 'sticker-overlay-content';
MaweStickerOverlay.stickerOverlayLayer.appendChild(MaweStickerOverlay.stickerOverlayContent);
['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].forEach((h) => {
  const handle = document.createElement('span');
  handle.className = 'overlay-handle';
  handle.dataset.handle = h;
  MaweStickerOverlay.stickerOverlayLayer.appendChild(handle);
});
MaweDom.playerStage.appendChild(MaweStickerOverlay.stickerOverlayLayer);
MawePreviewGeometry.bindPreviewBoxPointerEvents(MaweStickerOverlay.stickerOverlayLayer, 'sticker');
MaweStickerOverlay.stickerOverlayLayer.addEventListener('keydown', (event) => MawePreviewGeometry.handlePreviewBoxKeydown(event, 'sticker'));











let activeStickerHasOverlay = false;

// 门面必须挂在本文件任何顶层 update 调用之前：applyStickerFeatureEnabled()
// 经 MawePlaybackLoop.update() → sticker-overlay（init 模块）写回这个访问器。
MaweStickerPreviewWiring = Object.freeze({
  get activeStickerHasOverlay() { return activeStickerHasOverlay; },
  set activeStickerHasOverlay(value) { activeStickerHasOverlay = value; },
});









MaweDom.stickerOverlayToggle?.addEventListener('change', () => {
  MaweSettings.updateEditorSettings({ stickerOverlayEnabled: MaweDom.stickerOverlayToggle.checked });
  MawePreviewGeometry.refreshPreviewGeometryEditable();
  MawePlaybackLoop.update();
  // 实际画面窗口的表情包图层跟随同一开关（与烧录行为同源）。
  MaweAssFrame?.syncWindowStickers?.();
});

// 表情包功能总开关：关闭时「预览表情包」不可用（强制关闭并禁用），
// 右键菜单的分配入口由 context-menus 按同一设置隐藏；工程数据不受影响。
function applyStickerFeatureEnabled() {
  const enabled = MaweSettings.EDITOR_SETTINGS.stickersEnabled !== false;
  const featureToggle = /** @type {HTMLInputElement} */ (document.getElementById('sticker-feature-toggle'));
  if (featureToggle) featureToggle.checked = enabled;
  if (MaweDom.stickerOverlayToggle) {
    MaweDom.stickerOverlayToggle.disabled = !enabled;
    if (!enabled && MaweDom.stickerOverlayToggle.checked) {
      MaweDom.stickerOverlayToggle.checked = false;
      MaweSettings.updateEditorSettings({ stickerOverlayEnabled: false });
    }
  }
  MaweStickerOverlay.stickerOverlayLayer.classList.toggle('hidden', !enabled);
  MawePreviewGeometry.refreshPreviewGeometryEditable();
  // 程序化改 checked 不触发 change；实际画面窗口的表情包图层同步跟随。
  MaweAssFrame?.syncWindowStickers?.();
  MawePlaybackLoop.update();
}
document.getElementById('sticker-feature-toggle')?.addEventListener('change', (event) => {
  MaweSettings.updateEditorSettings({ stickersEnabled: /** @type {HTMLInputElement} */ (event.target).checked });
  // 启用功能时自动打开「预览表情包」，省一次到预览页翻开关；只在用户开启
  // 的这一刻补默认值，启动时恢复已保存的「预览关闭」不被强行覆盖。
  if (/** @type {HTMLInputElement} */ (event.target).checked && MaweDom.stickerOverlayToggle && !MaweDom.stickerOverlayToggle.checked) {
    MaweDom.stickerOverlayToggle.checked = true;
    MaweSettings.updateEditorSettings({ stickerOverlayEnabled: true });
  }
  applyStickerFeatureEnabled();
});
applyStickerFeatureEnabled();

// === 自定义表情包背景 ===
// 设置 → CSS 变量（舞台小窗与实际画面层共用）；同一份取值经
// MaweStickerBurnPlan.stickerBackgroundPayload 进烧录 drawbox，三处同源。
// 开关关闭：移除变量，舞台小窗恢复默认底衬+阴影+圆角，实际画面与成片无底衬。
// 开关开启：一律取消舞台默认阴影与圆角（所见即所得）——透明度为 0 或颜色
// 非法时底衬按透明处理（烧录同样不画 drawbox），而不是恢复默认黑色底衬。
function applyStickerBackgroundVars() {
  const settings = MaweSettings.EDITOR_SETTINGS;
  const rootStyle = document.documentElement.style;
  if (!settings || settings.stickerBackgroundEnabled !== true) {
    rootStyle.removeProperty('--sticker-bg');
    rootStyle.removeProperty('--sticker-bg-shadow');
    rootStyle.removeProperty('--sticker-bg-radius');
    return;
  }
  rootStyle.setProperty('--sticker-bg-shadow', 'none');
  rootStyle.setProperty('--sticker-bg-radius', '0');
  const color = String(settings.stickerBackgroundColor ?? '').trim();
  const opacity = Number(settings.stickerBackgroundOpacity);
  const valid = /^#[0-9a-fA-F]{6}$/.test(color) && Number.isFinite(opacity) && opacity > 0;
  if (!valid) {
    rootStyle.setProperty('--sticker-bg', 'transparent');
    return;
  }
  const hex = color.toLowerCase();
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  rootStyle.setProperty('--sticker-bg', `rgba(${r}, ${g}, ${b}, ${Math.min(opacity, 100) / 100})`);
}

function syncStickerBackgroundControls() {
  const settings = MaweSettings.EDITOR_SETTINGS;
  if (MaweDom.stickerBackgroundToggle) {
    MaweDom.stickerBackgroundToggle.checked = settings.stickerBackgroundEnabled === true;
  }
  if (MaweDom.stickerBackgroundControls) {
    MaweDom.stickerBackgroundControls.hidden = settings.stickerBackgroundEnabled !== true;
  }
  if (MaweDom.stickerBackgroundColor) {
    MaweDom.stickerBackgroundColor.value = settings.stickerBackgroundColor || '#000000';
  }
  if (MaweDom.stickerBackgroundOpacity) {
    MaweDom.stickerBackgroundOpacity.value = String(settings.stickerBackgroundOpacity ?? 35);
  }
}

MaweDom.stickerBackgroundToggle?.addEventListener('change', () => {
  MaweSettings.updateEditorSettings({
    stickerBackgroundEnabled: MaweDom.stickerBackgroundToggle.checked === true,
  });
  syncStickerBackgroundControls();
  applyStickerBackgroundVars();
});

// change 提交（与其它设置一致）：透明度钳到 0~100 整数，非法输入回写钳制值。
function pushStickerBackgroundStyle() {
  const raw = Number(MaweDom.stickerBackgroundOpacity?.value);
  const opacity = Number.isFinite(raw) ? Math.min(100, Math.max(0, Math.round(raw))) : 35;
  if (MaweDom.stickerBackgroundOpacity) MaweDom.stickerBackgroundOpacity.value = String(opacity);
  MaweSettings.updateEditorSettings({
    stickerBackgroundColor: MaweDom.stickerBackgroundColor?.value || '#000000',
    stickerBackgroundOpacity: opacity,
  });
  applyStickerBackgroundVars();
}
MaweDom.stickerBackgroundColor?.addEventListener('change', pushStickerBackgroundStyle);
MaweDom.stickerBackgroundOpacity?.addEventListener('change', pushStickerBackgroundStyle);
syncStickerBackgroundControls();
applyStickerBackgroundVars();

// 初次应用（不弄脏工程）：字幕与表情包预览几何。必须在 stickerOverlayLayer 创建之后执行（TDZ）。
MawePreviewGeometry.setPreviewGeometry(MaweAppearance.getPreviewGeometry(), { markDirty: false });
MawePreviewGeometry.setStickerGeometry(MawePreviewGeometry.getStickerGeometry(), { markDirty: false });
MawePreviewGeometry.refreshPreviewGeometryEditable();

MaweMediaPlayback.bindPlayerEvents(MaweCoreState.player);
MaweMediaPlayback.bindAutoLoadedMediaReady(MaweCoreState.player, MaweBoot.SERVER_CONFIG?.autoLoadedMediaName);
MaweDom.overlayToggle.addEventListener('change', () => {
  // change 触发时 checked 已是新值；其它预览样式和副字幕开关仍从当前快照保留。
  const previous = MaweHistory.snapshotPreviewState();
  previous.overlay = !MaweDom.overlayToggle.checked;
  MaweHistory.pushPreviewUndo('切换字幕预览', previous);
  MaweSettings.updateEditorSettings({ overlayEnabled: MaweDom.overlayToggle.checked });
  MawePreviewGeometry.refreshPreviewGeometryEditable();
  MawePlaybackLoop.update();
});

}
