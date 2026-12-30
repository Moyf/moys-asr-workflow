import { MaweSettings } from '../state/editor-settings.js';
import { MaweDom } from './editor-dom.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
export let MaweBehaviorHints;
// 行为提示：点击行为与键盘操作参考的文案刷新。
// 由 split-cluster codemod 自 editor.js 拆出。
export function initMaweBehaviorHints() {
  'use strict';

  // 装配器无参调用；宿主对象固定为当前页面 window。
  const global = window;


  const CLICK_BEHAVIOR_HINTS = {
    'select-and-seek': () => MAWE_I18N.t('ui.when.paused.seek.without.starting.playback.while.playing.keep'),
    'select-only': () => MAWE_I18N.t('ui.select.only.without.changing.the.playhead.use.f.or'),
    'select-and-play': () => MAWE_I18N.t('ui.seek.to.the.subtitle.start.and.start.playback.when'),
  };


  function refreshClickBehaviorHint() {
    const hint = document.getElementById('click-behavior-hint');
    if (hint) {
      hint.textContent = CLICK_BEHAVIOR_HINTS[MaweSettings.EDITOR_SETTINGS.clickBehavior]();
      hint.hidden = false;
    }
    if (MaweDom.clickTargetField) {
      MaweDom.clickTargetField.hidden = MaweSettings.EDITOR_SETTINGS.clickBehavior === 'select-only';
    }
  }



  const KEYBOARD_OPERATION_REFERENCE_HINTS = {
    pointer: () => MAWE_I18N.t('ui.b.z.x.n.use.the.mouse.position.in'),
    playhead: () => MAWE_I18N.t('ui.b.z.x.n.use.the.current.playhead.when'),
  };


  function refreshKeyboardOperationReferenceHint() {
    const mode = MaweSettings.normalizeKeyboardOperationReferenceMode(MaweSettings.EDITOR_SETTINGS.keyboardOperationReference);
    if (MaweDom.keyboardOperationReferenceSelect) MaweDom.keyboardOperationReferenceSelect.value = mode;
    if (MaweDom.keyboardOperationReferenceHint) {
      MaweDom.keyboardOperationReferenceHint.textContent = KEYBOARD_OPERATION_REFERENCE_HINTS[mode]();
    }
  }

  MaweBehaviorHints = Object.freeze({
    CLICK_BEHAVIOR_HINTS,
    refreshClickBehaviorHint,
    KEYBOARD_OPERATION_REFERENCE_HINTS,
    refreshKeyboardOperationReferenceHint
  });

}
