import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEditorModule, prepareEditorModule } from './helpers/editor-module-loader.mjs';
import { createWaveformModule as createWaveformMedia } from '../web/editor/media/waveform/media.js';

await Promise.all(['shared/editor-utils.js', 'editor/media/waveform.js'].map(prepareEditorModule));

function waveformContext() {
  const context = { window: { ASR_EDITOR_PALETTE: [{ name: 'yellow', value: '#123456' }] } };
  loadEditorModule(context, 'editor/media/waveform.js');
  return context;
}

test('split helpers share live trim state while separately created factories remain independent', () => {
  const context = { window: {} };
  loadEditorModule(context, 'shared/editor-utils.js');
  const utils = context.window.AsrEditorUtils;
  utils.setSplitTrimSymbols(['#']);
  assert.deepEqual({ ...utils.splitSubtitleText('hello#world', 6, 'continuous') }, { left: 'hello', right: 'world', offset: 6 });
  const isolatedContext = { window: {} };
  loadEditorModule(isolatedContext, 'shared/editor-utils.js');
  const isolated = isolatedContext.window.AsrEditorUtils;
  isolated.setSplitTrimSymbols(['@']);
  assert.equal(isolated.applySplitEdgeTrim('@hello@'), '@hello');
  assert.equal(utils.applySplitEdgeTrim('@hello@'), '@hello@');
  assert.equal(utils.applySplitEdgeTrim('#hello#'), '#hello');
});

test('utility consumers preserve a custom runtime method receiver and observe its current navigator', () => {
  const context = { window: {} };
  const runtime = {
    navigator: { platform: 'Win32' },
    getNavigator() { return this.navigator; },
  };
  loadEditorModule(context, 'shared/editor-utils.js', browser => {
    browser.MaweHost = { runtime };
  });
  const utils = context.window.AsrEditorUtils;
  assert.equal(utils.ASS_DEFAULT_ASS_STYLE.fontName, 'Microsoft YaHei');
  assert.equal(utils.isMacPlatform(), false);
  runtime.navigator = { platform: 'MacIntel' };
  assert.equal(utils.isMacPlatform(), true);
});

test('waveform composition preserves getter and non-enumerable class method descriptors', () => {
  const context = waveformContext();
  // G06 后注册表条目退役：media 描述符契约直接对
  // 工厂实例核对；playback 仍走注册表（G05 叶子）。
  const media = createWaveformMedia({});
  const playback = context.window.MAWE.resolve('waveform-playback', {});
  assert.equal(media.durationMs.enumerable, false);
  assert.equal(media.durationMs.configurable, true);
  assert.equal(typeof media.durationMs.get, 'function');
  assert.equal(media.durationMs.value, undefined);
  assert.equal(playback.updatePlayback.enumerable, false);
  assert.equal(playback.updatePlayback.writable, true);
  assert.equal(playback.updatePlayback.value.name, 'updatePlayback');
  const stub = Object.defineProperties({ payload: { duration_ms: 1234 }, options: { getSegments: () => [] } }, media);
  assert.equal(stub.durationMs, 1234);
  assert.deepEqual(Object.keys(stub), ['payload', 'options']);
});

test('palette consumers observe replacements through the same private module state', () => {
  const context = waveformContext();
  const colors = context.window.MAWE.resolve('waveform-colors');
  assert.equal(colors.colorForSegment({ color: { name: 'yellow' } }), '#123456');
  colors.setColorPalette([{ name: 'yellow', value: '#abcdef' }]);
  assert.equal(colors.colorForSegment({ color: { name: 'yellow' } }), '#abcdef');
});
