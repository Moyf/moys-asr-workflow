import { initModuleSource } from './helpers/init-module-source.mjs';
import { loadEditorModule } from './helpers/editor-module-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { marked } from 'marked';
import { TextDecoder, TextEncoder } from 'node:util';
import vm from 'node:vm';
import { exposeWindowGlobals } from './helpers/vm-window-globals.mjs';


const context = { window: {}, TextDecoder, TextEncoder, Uint8Array };
loadEditorModule(context, 'shared/editor-utils.js');
const gapCore = context.window.AsrGapRemoveCore;
const helpers = context.window.AsrEditorUtils;
const i18nSource = initModuleSource('shared/editor-i18n.js');
const i18nContext = { window: { AsrEditorUtils: helpers } };
vm.runInNewContext(i18nSource, exposeWindowGlobals(i18nContext));
const i18n = i18nContext.window.MAWE_I18N;

test('legacy full ASS library retains its 65th style and references', () => {
  const base = helpers.defaultAssStyleLibrary();
  const oldStyles = base.styles.filter(style => style.id !== 'ass-extension');
  for (let i = 0; i < 62; i++) oldStyles.push({ ...base.styles[1], id: `custom-${i}`, name: `Custom ${i}`, builtin: false });
  const normalized = helpers.normalizeAssStyleLibrary({
    ...base, version: 1, styles: oldStyles,
    assProfiles: [{ ...base.assProfiles[0], styleId: 'custom-61' }],
  });
  assert.equal(normalized.styles.length, 65);
  assert.ok(normalized.styles.some(style => style.id === 'custom-61'));
  assert.equal(normalized.assProfiles[0].styleId, 'custom-61');
});

test('green screen audio is opt-in and survives settings normalization', () => {
  assert.equal(helpers.normalizeEditorSettings().greenScreenIncludeAudio, false);
  assert.equal(helpers.normalizeEditorSettings({ greenScreenIncludeAudio: true }).greenScreenIncludeAudio, true);
  assert.equal(helpers.normalizeEditorSettings({ greenScreenIncludeAudio: 'true' }).greenScreenIncludeAudio, false);
});

test('subtitle drag overlap requires an explicit Boolean opt-in', () => {
  assert.equal(helpers.normalizeEditorSettings().allowCueDragOverlap, false);
  assert.equal(helpers.normalizeEditorSettings({ allowCueDragOverlap: true }).allowCueDragOverlap, true);
  assert.equal(helpers.normalizeEditorSettings({ allowCueDragOverlap: 'true' }).allowCueDragOverlap, false);
});

test('translates word-timing audition, editing history and synced text feedback', () => {
  assert.equal(i18n.translateText('试听', 'en'), 'Audition');
  assert.equal(i18n.translateText('撤销失败', 'en'), 'Could not undo');
  assert.equal(i18n.translateText('已删除 1 条字幕', 'en'), 'Deleted 1 subtitle');
  assert.equal(i18n.translateText('已删除 2 条副字幕，已解除 1 组绑定，主字幕已保留', 'en'), 'Deleted 2 secondary subtitles and removed 1 binding. Main subtitles were kept.');
  assert.equal(i18n.translateText('已删除 2 条叠加字幕', 'en'), 'Deleted 2 overlay subtitles');
  assert.equal(i18n.translateText('已撤销：删除 2 条叠加字幕（剩 1 步）', 'en'), 'Undone: Delete 2 overlay subtitles (1 step(s) remaining)');
  assert.equal(i18n.translateText('请先导入媒体，然后才能试听', 'en'), 'Import media before auditioning');
  assert.equal(i18n.translateText('调整字词时间码', 'en'), 'Adjust word timings');
  assert.equal(i18n.translateText('已修改 3 行，其中 2 行的字词时间码文字已同步', 'en'), 'Modified 3 row(s); word-timing text synced in 2 row(s)');
  assert.equal(i18n.translateText('已修改 3 行', 'en'), 'Modified 3 row(s)');
  assert.equal(i18n.translateText('已撤销：调整字词时间码（剩 2 步）', 'en'), 'Undone: Adjust word timings (2 step(s) remaining)');
  assert.equal(i18n.translateText('已重做：调整字词时间码（剩 1 步）', 'en'), 'Redone: Adjust word timings (1 step(s) remaining)');
  assert.equal(i18n.translateText('试听', 'zh'), '试听');
});

test('translates macOS help gestures after platform labels are applied', () => {
  assert.equal(i18n.translateText('Cmd+点击', 'en'), 'Cmd+click');
  assert.equal(i18n.translateText('Cmd+拖拽空白处', 'en'), 'Cmd+drag blank area');
  assert.equal(i18n.translateText('Cmd+Shift+滚轮', 'en'), 'Cmd+Shift+wheel');
  assert.equal(i18n.translateText('Cmd+点击', 'zh'), 'Cmd+点击');
});

test('translates the shared-boundary status for seam-link and classic modes', () => {
  const prefix = '共享边界 00:01.000 · ';
  const seam = '中缝联动：中缝拖动两侧一起移动，手柄只调整单侧字幕。';
  const classic = '当前为相邻字幕自动吸附模式，按住 {alt} 可以临时解除吸附。';
  assert.equal(i18n.translateText(prefix + seam, 'en'),
    'Shared boundary 00:01.000 · Seam link: Drag the seam to move both edges, or drag an edge handle to adjust one subtitle.');
  assert.equal(i18n.translateText(prefix + classic, 'en'),
    'Shared boundary 00:01.000 · Auto-snap between adjacent subtitles is on. Hold Alt to temporarily disable it.');
  assert.equal(i18n.translateText(prefix + classic, 'zh'), prefix + classic.replace('{alt}', 'Alt'));
});

test('translates the progressive and duplicate split menu labels', () => {
  assert.equal(i18n.translateText('渐进拆分', 'en'), 'Progressive split');
  assert.equal(i18n.translateText('复制拆分', 'en'), 'Duplicate split');
});

test('plans an all-or-nothing subtitle time offset within media bounds', () => {
  const segments = [
    { start: 1000, end: 2000 },
    { start: 3000, end: 4000 },
    { start: 5000, end: 6000 },
  ];
  const plan = helpers.planSubtitleTimeOffset(segments, [0, 1], -500, 7000);
  assert.equal(plan.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(plan.changes)), [
    { index: 0, start: 500, end: 1500 },
    { index: 1, start: 2500, end: 3500 },
  ]);
  assert.equal(segments[0].start, 1000, 'planning must not mutate cue ranges');
  assert.equal(helpers.planSubtitleTimeOffset(segments, [0, 1], -1500, 7000).reason, 'media_bounds');
  assert.equal(helpers.planSubtitleTimeOffset(segments, [0], 1500, 7000).reason, 'overlap');
  assert.equal(helpers.planSubtitleTimeOffset(segments, [2], 2000, 7000).reason, 'media_bounds');
});

test('rejects time offsets that jump past unselected cues into clear space', () => {
  const segments = [
    { start: 1000, end: 2000 },
    { start: 3000, end: 4000 },
  ];
  for (const [index, offset] of [[0, 4000], [1, -3000]]) {
    const plan = helpers.planSubtitleTimeOffset(segments, [index], offset, 10000);
    assert.equal(plan.ok, false);
    assert.equal(plan.reason, 'overlap');
    assert.deepEqual(JSON.parse(JSON.stringify(plan.changes)), []);
  }
  assert.deepEqual(segments, [{ start: 1000, end: 2000 }, { start: 3000, end: 4000 }]);
});

test('time offsets preserve ordering around disabled unselected cues', () => {
  const segments = [
    { start: 1000, end: 2000 },
    { start: 3000, end: 4000, disabled: true },
    { start: 6000, end: 7000 },
  ];
  assert.equal(helpers.planSubtitleTimeOffset(segments, [0], 3500, 10000).reason, 'overlap');
  assert.equal(helpers.planSubtitleTimeOffset(segments, [2], -3500, 10000).reason, 'overlap');
  // Disabled cues still participate in the saved project's timing contract.
  assert.equal(helpers.planSubtitleTimeOffset(segments, [0], 1500, 10000).reason, 'overlap');
  assert.equal(helpers.planSubtitleTimeOffset(segments, [2], -2500, 10000).reason, 'overlap');
});

test('time offsets allow touching boundaries for noncontiguous selections', () => {
  const segments = [
    { start: 1000, end: 2000 },
    { start: 2500, end: 3000 },
    { start: 3500, end: 4500 },
    { start: 5000, end: 6000 },
  ];
  for (const offset of [-500, 500]) {
    const plan = helpers.planSubtitleTimeOffset(segments, [0, 2], offset, 10000);
    assert.equal(plan.ok, true);
    assert.deepEqual(JSON.parse(JSON.stringify(plan.changes)), [
      { index: 0, start: 1000 + offset, end: 2000 + offset },
      { index: 2, start: 3500 + offset, end: 4500 + offset },
    ]);
  }
});

test('time offsets keep allowing existing overlaps without changing cue order', () => {
  for (const disabled of [false, true]) {
    const segments = [
      { start: 1000, end: 2500 },
      { start: 2000, end: 4000, disabled },
    ];
    assert.equal(helpers.planSubtitleTimeOffset(segments, [0], 500, 10000).ok, true);
    assert.equal(helpers.planSubtitleTimeOffset(segments, [1], -500, 10000).ok, true);
  }
});

for (const fps of [30, 29.97]) {
  const frameClock = {
    unit: 'frames',
    getStart: segment => segment.start_frame,
    getEnd: segment => segment.end_frame,
    fromMs: value => helpers.frameNumberFromMilliseconds(value, fps),
    toMs: value => helpers.millisecondsFromFrameNumber(value, fps),
  };
  const frameRange = (start, end, extra = {}) => ({
    start_frame: start, end_frame: end,
    start: frameClock.toMs(start), end: frameClock.toMs(end), ...extra,
  });
  for (const direction of [1, -1]) {
    test(`frame-coordinate time offsets accept touching ${direction > 0 ? 'positive' : 'negative'} boundaries at ${fps} FPS`, () => {
      const end = fps === 30 ? 5 : 7;
      const source = direction > 0
        ? [frameRange(end - 3, end), frameRange(end + 2, end + 5, { disabled: true })]
        : [frameRange(0, 2, { disabled: true }), frameRange(4, 7)];
      const index = direction > 0 ? 0 : 1;
      const before = structuredClone(source);
      const offset = direction * frameClock.toMs(2);
      const plan = helpers.planSubtitleTimeOffset(source, [index], offset, 12000, frameClock);
      assert.equal(plan.ok, true);
      assert.deepEqual(JSON.parse(JSON.stringify(plan.changes)), [{
        index,
        start: frameClock.toMs(source[index].start_frame + direction * 2),
        end: frameClock.toMs(source[index].end_frame + direction * 2),
        start_frame: source[index].start_frame + direction * 2,
        end_frame: source[index].end_frame + direction * 2,
      }]);
      assert.deepEqual(source, before, 'frame planning must not mutate any cue');
    });
  }
  test(`frame-coordinate time offsets still reject real overlap and exact media bounds at ${fps} FPS`, () => {
    const source = [frameRange(4, 7), frameRange(8, 11, { disabled: true })];
    assert.equal(helpers.planSubtitleTimeOffset(source, [0], frameClock.toMs(2), 12000, frameClock).reason, 'overlap');
    const touchingEnd = frameClock.toMs(9);
    assert.equal(helpers.planSubtitleTimeOffset([source[0]], [0], frameClock.toMs(2), touchingEnd, frameClock).ok, true);
    assert.equal(helpers.planSubtitleTimeOffset([source[0]], [0], frameClock.toMs(2), touchingEnd - 1, frameClock).reason, 'media_bounds');
    assert.equal(helpers.planSubtitleTimeOffset([frameRange(1, 4)], [0], -frameClock.toMs(2), 12000, frameClock).reason, 'media_bounds');
  });
}

test('accepts legacy and current project schemas but rejects unknown versions', () => {
  assert.equal(helpers.supportsProjectSchema({ segments: [] }), true);
  assert.equal(helpers.supportsProjectSchema({ schema: 'moy.asr.project.v1', segments: [] }), true);
  assert.equal(helpers.supportsProjectSchema({ schema: 'moy.asr.project.v1.5', segments: [] }), true);
  assert.equal(helpers.supportsProjectSchema({ schema: 'moy.asr.project.v2', segments: [] }), true);
  assert.equal(helpers.supportsProjectSchema(helpers.makeProject([])), true);
  assert.equal(helpers.PROJECT_SCHEMA, 'moy.asr.project.v2');
  assert.equal(helpers.supportsProjectSchema({ schema: 'moy.asr.project.v4', tracks: [] }), false);
});

test('maps searchable font input text back to stored family keys', () => {
  const presets = helpers.SUBTITLE_FONT_FAMILY_PRESETS;
  const presetLabel = (preset) => preset.label;
  const familyDisplay = (family) => helpers.subtitleFontFamilyDisplayName(family, 'zh');
  const localFamilies = ['Microsoft YaHei', 'Microsoft YaHei UI', 'PingFang SC', 'Fira Code'];

  assert.equal(helpers.subtitleFontFamilyInputToStored('黑体', { presets, presetLabel }), 'hei');
  assert.equal(helpers.subtitleFontFamilyInputToStored('默认无衬线', { presets, presetLabel }), 'default');
  // datalist 展示的本地化别名必须还原成真实字体族名，浏览器才能解析选中字体。
  assert.equal(
    helpers.subtitleFontFamilyInputToStored('微软雅黑', { presets, presetLabel, localFamilies, familyDisplay }),
    'Microsoft YaHei',
  );
  assert.equal(
    helpers.subtitleFontFamilyInputToStored('Fira Code', { presets, presetLabel, localFamilies, familyDisplay }),
    'Fira Code',
  );
  assert.equal(
    helpers.subtitleFontFamilyInputToStored('Some Unknown Font', { presets, presetLabel, localFamilies, familyDisplay }),
    'Some Unknown Font',
  );
  assert.equal(helpers.subtitleFontFamilyInputToStored('   ', { presets, presetLabel }), 'default');
  assert.equal(helpers.subtitleFontFamilyInputToStored('yahei', { presets, presetLabel }), 'yahei');

  // 存储值 → 输入框展示：预设显示本地化标签，本机字体显示别名。
  assert.equal(helpers.subtitleFontFamilyStoredToInput('hei', { presetLabel }), '黑体');
  assert.equal(helpers.subtitleFontFamilyStoredToInput('default', { presetLabel }), '默认无衬线');
  assert.equal(
    helpers.subtitleFontFamilyStoredToInput('Microsoft YaHei', { presetLabel, familyDisplay }),
    '微软雅黑',
  );
  assert.equal(
    helpers.subtitleFontFamilyStoredToInput('Fira Code', { presetLabel, familyDisplay }),
    'Fira Code',
  );
});

test('merges and filters font combobox dropdown options without duplicates', () => {
  const merged = helpers.mergeFontFamilyOptions([
    { value: 'Arial', label: 'Arial' },
    { value: 'Microsoft YaHei', label: '微软雅黑' },
    { value: 'SimSun', label: '宋体' },
    // 本机扫描与内置建议同名重复（如 Arial / 宋体）：按显示名去重，保留先出现项。
    { value: 'Arial', label: 'Arial' },
    { value: 'SimSun', label: '宋体' },
    { value: 'arial black', label: 'ARIAL' },
    { value: '  ' },
    null,
  ]);
  // merge 结果（及其数组）在 vm 沙箱里创建，先摊开成宿主数组再断言，避免跨 realm 原型差异。
  assert.deepEqual(Array.from(merged, (entry) => ({ ...entry })), [
    { value: 'Arial', label: 'Arial' },
    { value: 'Microsoft YaHei', label: '微软雅黑' },
    { value: 'SimSun', label: '宋体' },
  ]);

  // 空输入与非法项安全返回。
  assert.equal(helpers.mergeFontFamilyOptions().length, 0);
  assert.deepEqual(
    Array.from(helpers.mergeFontFamilyOptions([null, { value: 'Fira' }]), (entry) => ({ ...entry })),
    [{ value: 'Fira', label: 'Fira' }],
  );

  const entries = [
    { value: 'Arial', label: 'Arial' },
    { value: 'Microsoft YaHei', label: '微软雅黑' },
    { value: 'Fira Code', label: 'Fira Code' },
  ];
  assert.equal(helpers.filterFontFamilyOptions(entries, ''), entries);
  assert.equal(helpers.filterFontFamilyOptions(entries, '   '), entries);
  // 过滤结果数组在 vm 沙箱里创建，同样先摊开成宿主数组再断言。
  assert.deepEqual(
    Array.from(helpers.filterFontFamilyOptions(entries, '雅黑'), (entry) => ({ ...entry })),
    [{ value: 'Microsoft YaHei', label: '微软雅黑' }],
  );
  assert.deepEqual(
    Array.from(helpers.filterFontFamilyOptions(entries, 'fira'), (entry) => ({ ...entry })),
    [{ value: 'Fira Code', label: 'Fira Code' }],
  );
  assert.deepEqual(
    Array.from(helpers.filterFontFamilyOptions(entries, '不存在的字体'), (entry) => ({ ...entry })),
    [],
  );
  assert.equal(helpers.filterFontFamilyOptions(undefined, 'arial').length, 0);

  // 前缀优先：开头匹配排在前、包含匹配在后，同组内保持原有相对顺序。
  assert.deepEqual(
    Array.from(
      helpers.filterFontFamilyOptions([entries[2], entries[0], entries[1]], 'a'),
      (entry) => ({ ...entry }),
    ),
    [
      { value: 'Arial', label: 'Arial' },
      { value: 'Fira Code', label: 'Fira Code' },
    ],
  );
});

test('merges and filters alias-table entries whose aliases join the search', () => {
  // 别名表条目：value=label=canonical，aliases 参与搜索并随 merge 透传。
  const merged = helpers.mergeFontFamilyOptions([
    { value: '得意黑', label: '得意黑', aliases: ['得意黑', 'Smiley Sans', 'SmileySans-Oblique'] },
    // 无别名的普通条目保持原有形状（不含 aliases 键）。
    { value: 'Arial', label: 'Arial' },
    { value: '  ' },
    { value: 'Broken', label: 'Broken', aliases: ['ok', null, 42] },
  ]);
  assert.deepEqual(Array.from(merged, (entry) => ({ ...entry })), [
    { value: '得意黑', label: '得意黑', aliases: ['得意黑', 'Smiley Sans', 'SmileySans-Oblique'] },
    { value: 'Arial', label: 'Arial' },
    { value: 'Broken', label: 'Broken', aliases: ['ok'] },
  ]);

  // label 前缀优先级不变；别名命中归入包含匹配组。
  assert.deepEqual(
    Array.from(helpers.filterFontFamilyOptions(merged, '得意'), (entry) => ({ ...entry })),
    [{ value: '得意黑', label: '得意黑', aliases: ['得意黑', 'Smiley Sans', 'SmileySans-Oblique'] }],
  );
  assert.deepEqual(
    Array.from(helpers.filterFontFamilyOptions(merged, 'smiley'), (entry) => ({ ...entry })),
    [{ value: '得意黑', label: '得意黑', aliases: ['得意黑', 'Smiley Sans', 'SmileySans-Oblique'] }],
  );
  assert.deepEqual(
    Array.from(helpers.filterFontFamilyOptions(merged, '不存在'), (entry) => ({ ...entry })),
    [],
  );
});

test('builds the ASS preview font-family alias chain with dedupe and quoting', () => {
  // 存储值 + canonical + 其余别名，大小写不敏感去重、逐个引号化、固定兜底。
  assert.equal(
    helpers.assFontFamilyAliasChainCss('Smiley Sans', [
      '得意黑', 'smiley sans', 'Smiley Sans Oblique', 'SmileySans-Oblique',
    ]),
    '"Smiley Sans", "得意黑", "Smiley Sans Oblique", "SmileySans-Oblique", sans-serif',
  );
  // 无别名时退化为单名 + 兜底；引号内双引号/反斜杠转义。
  assert.equal(helpers.assFontFamilyAliasChainCss('Arial'), '"Arial", sans-serif');
  assert.equal(
    helpers.assFontFamilyAliasChainCss('Weird "Name"', ['A\\B']),
    '"Weird \\"Name\\"", "A\\\\B", sans-serif',
  );
  assert.equal(helpers.assFontFamilyAliasChainCss('  '), '');
  assert.equal(helpers.assFontFamilyAliasChainCss('Arial', 'not-an-array'), '"Arial", sans-serif');
});

test('buildAssPayload rewrites Style Fontname through the alias table and leaves storage intact', () => {
  const segments = [{ start: 0, end: 2000, text: '你好' }];
  const fakeAliases = {
    canonicalFor: (name) => ({ 'Smiley Sans': '得意黑' })[String(name ?? '').trim()] || null,
  };
  const previous = context.window.MaweAssFontAliases;
  context.window.MaweAssFontAliases = fakeAliases;
  try {
    // 外观模式与 ASS 模式（库样式）都写出 canonical；扩展样式同样改写。
    const legacy = helpers.buildAssPayload(segments, {
      appearance: { font_family: 'Smiley Sans', font_size: 32, color: '#123456' },
    });
    assert.match(legacy, /Style: Default,得意黑,/);
    const profiled = helpers.buildAssPayload(segments, {
      assProfile: {},
      assStyle: { fontName: 'Smiley Sans' },
      assExtensionStyle: { fontName: 'Smiley Sans' },
      extensionSegments: [{ start: 0, end: 1000, text: 'A' }],
    });
    assert.match(profiled, /Style: Default,得意黑,/);
    assert.match(profiled, /Style: Extension,得意黑,/);
  } finally {
    // 恢复现场：字节 pin 等后续用例必须在无别名表环境下运行。
    if (previous === undefined) delete context.window.MaweAssFontAliases;
    else context.window.MaweAssFontAliases = previous;
  }
  // 表未加载时输出与现状一致（canonicalFor 缺失即原样返回）。
  const plain = helpers.buildAssPayload(segments, {
    appearance: { font_family: 'Smiley Sans', font_size: 32, color: '#123456' },
  });
  assert.match(plain, /Style: Default,Smiley Sans,/);
});

test('translates the ASS style manager labels and dynamic summaries', () => {
  assert.equal(i18n.translateText('尚未与服务器同步；请检查当前样式并重试保存。', 'en'), 'Not synced with the server yet; check the current styles and try saving again.');
  assert.equal(i18n.translateText('\\fad', 'en'), '\\fad');
  assert.equal(i18n.translateText('淡入淡出', 'en'), 'Fade in/out');
  assert.equal(i18n.translateText('\\fade', 'en'), '\\fade');
  assert.equal(i18n.translateText('\\move', 'en'), '\\move');
  assert.equal(i18n.translateText('\\t', 'en'), '\\t');
  assert.equal(i18n.translateText('2 个样式 · 3 个 ASS 方案', 'en'), '2 styles · 3 ASS profiles');
  assert.equal(i18n.translateText('SRT 渲染样式', 'en'), 'SRT render style');
  for (const [name, translated] of [
    ['SRT 渲染样式', 'SRT render style'], ['ASS 默认样式', 'ASS default style'],
    ['ASS 副字幕样式', 'ASS extension subtitle style'], ['ASS 输出方案', 'ASS export profile'],
  ]) {
    const message = `确定将「${name}」恢复为默认值吗？`;
    assert.equal(i18n.translateText(message, 'en'), `Reset “${translated}” to its defaults?`);
    assert.equal(i18n.translateText(message, 'zh-CN'), message);
  }
  assert.equal(i18n.translateText('工具箱的「烧录字幕」功能会使用这里选中的样式。', 'en'), 'The Toolbox “Burn subtitles” feature uses the style selected here.');
  assert.equal(i18n.translateText('需要启用 ASS 字幕模式来预览效果。', 'en'), 'Enable ASS subtitle mode to preview this style.');
  assert.equal(i18n.translateText('当前已启用。', 'en'), 'Currently enabled.');
  assert.equal(i18n.translateText('当前未启用。', 'en'), 'Currently disabled.');
  assert.equal(i18n.translateText('Studio · 无逐句动画', 'en'), 'Studio · No per-cue animations');
  assert.equal(i18n.translateText('颜色字幕样式', 'en'), 'Color caption style');
  assert.equal(i18n.translateText('设为主字幕样式', 'en'), 'Set as main subtitle style');
  assert.equal(i18n.translateText('设为副字幕样式', 'en'), 'Set as secondary subtitle style');
  assert.equal(i18n.translateText('设为 SRT 烧录样式', 'en'), 'Set as SRT burn-in style');
  assert.equal(i18n.translateText('设为 ASS 导出方案', 'en'), 'Set as ASS export profile');
  assert.equal(
    i18n.translateText('⬆️ 当前预览样式由 ASS 字幕模式控制', 'en'),
    '⬆️ Current preview styling is controlled by ASS subtitle mode',
  );
  assert.equal(i18n.translateText('作为字幕颜色', 'en'), 'As text color');
  assert.equal(i18n.translateText('作为说话人名称颜色', 'en'), 'As speaker name color');
  assert.equal(i18n.translateText('作为描边颜色', 'en'), 'As outline color');
  assert.equal(i18n.translateText('不生效', 'en'), 'No effect');
  assert.equal(i18n.translateText('自定义色值', 'en'), 'Custom color values');
  assert.equal(i18n.translateText('恢复默认', 'en'), 'Restore defaults');
  assert.equal(i18n.translateText('读取本机字体', 'en'), 'Read local fonts');
  assert.equal(i18n.translateText('已读取 3 种本机字体', 'en'), 'Read 3 local font families');
  assert.equal(i18n.translateText('未读取到可用的本机字体', 'en'), 'No usable local fonts were returned');
  assert.equal(i18n.translateText('当前浏览器不支持该功能', 'en'), 'This browser does not support this feature');
  assert.equal(i18n.translateText('未获准读取本机字体', 'en'), 'Permission to read local fonts was not granted');
  assert.equal(i18n.translateText('读取本机字体失败，请重试', 'en'), 'Could not read local fonts; try again');
  assert.equal(i18n.translateText('基础样式', 'en'), 'Basic style');
  assert.equal(i18n.translateText('拓展样式', 'en'), 'Extended style');
  assert.equal(i18n.translateText('边框与阴影', 'en'), 'Border and shadow');
  assert.equal(i18n.translateText('对齐', 'en'), 'Alignment');
  assert.equal(i18n.translateText('黄字幕颜色十六进制值', 'en'), 'Yellow subtitle color hex value');
  assert.equal(
    i18n.translateText('本地已保存，服务器同步失败：HTTP 503', 'en'),
    'Saved locally; server sync failed: HTTP 503',
  );
  assert.equal(
    i18n.translateText('本地已保存，服务器同步失败：HTTP 403（页面已失效，请刷新网页后重试）', 'en'),
    'Saved locally; server sync failed: HTTP 403 (the page is stale; refresh it and try again)',
  );
  assert.equal(
    i18n.translateText('仅保存在当前浏览器（便携模式）', 'en'),
    'Saved only in this browser (portable mode)',
  );
  assert.equal(
    i18n.translateText('便携 Editor 仅保存到当前浏览器；请用 server-editor 打开后，才会与 Launcher 共享。', 'en'),
    'Portable Editor saves only to this browser; open it in server-editor to share it with Launcher.',
  );
});

test('translates ASS special text format samples and rule hints for every symbol rule', () => {
  // data-ass-symbol 示例由 syncAssSymbolRule 按规则动态拼接，标记原样保留。
  assert.equal(i18n.translateText('*强调*', 'en'), '*emphasis*');
  assert.equal(i18n.translateText('**强调**', 'en'), '**emphasis**');
  assert.equal(i18n.translateText('*强调*/**强调**', 'en'), '*emphasis*/**emphasis**');
  assert.equal(i18n.translateText('_下划线_', 'en'), '_underline_');
  assert.equal(i18n.translateText('__下划线__', 'en'), '__underline__');
  assert.equal(i18n.translateText('_下划线_/__下划线__', 'en'), '_underline_/__underline__');
  assert.equal(i18n.translateText('~删除线~', 'en'), '~strikeout~');
  assert.equal(i18n.translateText('~~删除线~~', 'en'), '~~strikeout~~');
  assert.equal(i18n.translateText('~删除线~/~~删除线~~', 'en'), '~strikeout~/~~strikeout~~');
  assert.equal(i18n.translateText('-缩小-', 'en'), '-smaller-');
  assert.equal(i18n.translateText('--缩小--', 'en'), '--smaller--');
  assert.equal(i18n.translateText('-缩小-/--缩小--', 'en'), '-smaller-/--smaller--');
  assert.equal(i18n.translateText('+放大+', 'en'), '+larger+');
  assert.equal(i18n.translateText('++放大++', 'en'), '++larger++');
  assert.equal(i18n.translateText('+放大+/++放大++', 'en'), '+larger+/++larger++');
  // 不会把普通字幕文本误判成示例。
  assert.equal(i18n.translateText('*重要*', 'en'), '*重要*');
  assert.equal(i18n.translateText('**强调** 前后', 'en'), '**强调** 前后');
  assert.equal(i18n.translateText('符号规则已关闭，字幕中的符号将保留原文。', 'en'),
    'Symbol rules are off; symbols in subtitles keep their literal text.');
  assert.equal(
    i18n.translateText('你可以使用 **强调**、~~删除~~、--缩小--、++放大++、!!震动!!、>>淡入淡出<<、{{放大出现}} 来添加特殊样式。', 'en'),
    'Use **emphasis**, ~~strike~~, --smaller--, ++larger++, !!shake!!, >>fade in/out<<, and {{pop in}} to apply special styles.',
  );
  assert.equal(
    i18n.translateText('详见字幕右键菜单「左右添加字符」部分。', 'en'),
    'See the "Wrap with characters" section in the subtitle right-click menu.',
  );
});

// XML assertions are part of the Node unit suite, but still need a Python
// subprocess. Keep it on the same locked project environment as E2E instead
// of silently selecting whichever python.exe happens to be on PATH.
const configuredPython = String(process.env.MAW_TEST_PYTHON || '').trim();
const PYTHON_COMMAND = configuredPython || 'uv';
const PYTHON_PREFIX_ARGS = configuredPython ? [] : ['run', '--no-sync', 'python'];

function pythonCommandArgs(args) {
  return [...PYTHON_PREFIX_ARGS, ...args];
}

function parseXml(xml) {
  const result = spawnSync(PYTHON_COMMAND, pythonCommandArgs(['-c', [
    'import sys, xml.etree.ElementTree as ET',
    'ET.fromstring(sys.stdin.read())',
    'print("ok")',
  ].join(';')]), { input: xml, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
  assert.equal(result.status, 0, result.stderr);
  return xml;
}

function parseXmlFileAudio(xml) {
  const script = [
    'import json, sys, xml.etree.ElementTree as ET',
    'root = ET.fromstring(sys.stdin.read())',
    'files = []',
    'for element in root.findall(".//file"):','  audio = element.find("./media/audio")',
    '  files.append({"id": element.attrib["id"], "channelcount": audio.findtext("channelcount") if audio is not None else None})',
    'print(json.dumps(files))',
  ].join('\n');
  const result = spawnSync(PYTHON_COMMAND, pythonCommandArgs(['-c', script]), {
    input: xml,
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1' },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function parseSrt(srt) {
  return srt.trim().split(/\n\n+/).map((block) => {
    const lines = block.split('\n');
    const match = /^(\d{2}:\d{2}:\d{2},\d{3}) --> (\d{2}:\d{2}:\d{2},\d{3})$/.exec(lines[1]);
    assert.ok(match);
    return { number: Number(lines[0]), start: match[1], end: match[2], text: lines.slice(2).join('\n') };
  });
}

function xmlElements(xml, tag) {
  return [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${tag}>`, 'g'))].map((match) => match[0]);
}


test('maps exactly the approved preview font families in Chinese', () => {
  const cases = [
    ['Microsoft YaHei', '微软雅黑'],
    ['Microsoft YaHei UI', '微软雅黑'],
    ['SimHei', '黑体'],
    ['SimSun', '宋体'],
    ['NSimSun', '新宋体'],
    ['FangSong', '仿宋'],
    ['KaiTi', '楷体'],
    ['PingFang SC', '苹方'],
    ['Heiti SC', '黑体-简'],
    ['Songti SC', '宋体-简'],
    ['Kaiti SC', '楷体-简'],
    ['Source Han Sans SC', '思源黑体'],
    ['Source Han Serif SC', '思源宋体'],
    ['Noto Sans CJK SC', 'Noto Sans CJK 简体中文'],
    ['Noto Serif CJK SC', 'Noto Serif CJK 简体中文'],
  ];
  for (const [family, displayName] of cases) {
    assert.equal(helpers.subtitleFontFamilyDisplayName(family, 'zh'), displayName);
    assert.equal(helpers.subtitleFontFamilyDisplayName(family, 'en'), family);
  }
});


test('leaves unknown and non-string preview font families unchanged', () => {
  assert.equal(helpers.subtitleFontFamilyDisplayName('MAW Test Sans', 'zh'), 'MAW Test Sans');
  assert.equal(helpers.subtitleFontFamilyDisplayName('Microsoft Yahei', 'zh'), 'Microsoft Yahei');
  assert.equal(helpers.subtitleFontFamilyDisplayName(null, 'zh'), null);
});

test('decodes UTF-8, BOM, UTF-16, and Windows GB18030 subtitle bytes', () => {
  const encode = (label, text) => new TextEncoder().encode(text);
  const utf8 = encode('utf-8', '1\n00:00:00,000 --> 00:00:01,000\n你好');
  assert.equal(helpers.decodeSubtitleText(utf8), '1\n00:00:00,000 --> 00:00:01,000\n你好');

  const utf8Bom = new Uint8Array([0xEF, 0xBB, 0xBF, ...utf8]);
  assert.equal(helpers.decodeSubtitleText(utf8Bom), '1\n00:00:00,000 --> 00:00:01,000\n你好');

  const utf16le = new Uint8Array([0xFF, 0xFE, ...Buffer.from('你好', 'utf16le')]);
  assert.equal(helpers.decodeSubtitleText(utf16le), '你好');

  assert.equal(helpers.decodeSubtitleText(new Uint8Array([0xC4, 0xE3, 0xBA, 0xC3])), '你好');
});

test('normalizes and resolves keyboard operation references', () => {
  assert.equal(helpers.normalizeKeyboardOperationReferenceMode('pointer'), 'pointer');
  assert.equal(helpers.normalizeKeyboardOperationReferenceMode('playhead'), 'playhead');
  assert.equal(helpers.normalizeKeyboardOperationReferenceMode('invalid'), 'pointer');
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.resolveKeyboardOperationReference('pointer', {
    pointer: { timeMs: 2000, track: 'extension', trackId: 'secondary' },
  }))), { timeMs: 2000, track: 'extension', trackId: 'secondary', source: 'pointer' });
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.resolveKeyboardOperationReference('playhead', {
    pointer: { timeMs: 2000, track: 'main' },
    playheadTarget: { kind: 'extension', timeMs: 6000, trackId: 'secondary' },
  }))), { timeMs: 6000, track: 'extension', trackId: 'secondary', source: 'playhead' });
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.resolveKeyboardOperationReference('playhead', {
    playheadTarget: { kind: 'main', timeMs: 6000 },
  }))), { timeMs: 6000, track: 'main', trackId: null, source: 'playhead' });
  assert.equal(helpers.resolveKeyboardOperationReference('pointer', { pointer: null }), null);
});

test('parses BWF time_reference from a WAV header', () => {
  const bytes = new Uint8Array(12 + 8 + 16 + 8 + 346);
  const view = new DataView(bytes.buffer);
  const writeAscii = (offset, value) => bytes.set([...value].map((char) => char.charCodeAt(0)), offset);
  writeAscii(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint32(24, 48000, true);
  writeAscii(36, 'bext');
  view.setUint32(40, 346, true);
  const timeReferenceSamples = (2 * 0x100000000) + 8895762;
  view.setUint32(36 + 8 + 338, timeReferenceSamples >>> 0, true);
  view.setUint32(36 + 8 + 342, 2, true);

  assert.deepEqual(JSON.parse(JSON.stringify(helpers.parseBwfTimeReference(bytes))), {
    sample_rate: 48000,
    time_reference_samples: timeReferenceSamples,
  });
  assert.equal(helpers.parseBwfTimeReference(new Uint8Array(44)), null);
});

test('normalizes editor settings without preserving invalid persisted values', () => {
  const settings = helpers.normalizeEditorSettings({
    multiSubtitleRowHeight: 999,
    mediaSeekStepSeconds: 2,
    cueMoveStepMs: -1,
    theme: 'light',
    stickerOtioExportMode: 'portable',
    autoMergeShortCount: 99,
  });
  assert.equal(settings.multiSubtitleRowHeight, 168);
  // 192 档位与主波形行高预设一致，属于合法副字幕行高
  assert.equal(helpers.normalizeEditorSettings({ multiSubtitleRowHeight: 192 }).multiSubtitleRowHeight, 192);
  assert.equal(settings.mediaSeekStepMs, 2000);
  assert.equal(settings.cueMoveStepMs, 10);
  assert.equal(settings.theme, 'light');
  assert.equal(helpers.normalizeEditorSettings({ theme: 'system' }).theme, 'system');
  assert.equal(helpers.normalizeEditorSettings({ theme: 'invalid' }).theme, 'dark');
  assert.equal(settings.accentColor, 'brand');
  assert.equal(settings.accentColorCustom, '#6ca5e8');
  assert.equal(helpers.normalizeEditorSettings({ accentColor: 'red' }).accentColor, 'red');
  assert.equal(helpers.normalizeEditorSettings({ accentColor: 'blue' }).accentColor, 'blue');
  assert.equal(helpers.normalizeEditorSettings({ accentColor: 'orange' }).accentColor, 'orange');
  assert.equal(helpers.normalizeEditorSettings({ accentColor: 'invalid' }).accentColor, 'brand');
  assert.equal(
    helpers.normalizeEditorSettings({ accentColor: 'custom', accentColorCustom: '#A1b2C3' }).accentColorCustom,
    '#a1b2c3',
  );
  assert.equal(helpers.normalizeEditorSettings({ accentColorCustom: 'invalid' }).accentColorCustom, '#6ca5e8');
  assert.equal(settings.stickerOtioExportMode, 'portable');
  assert.equal(settings.autoMergeShortCount, 20);
  // 表情包自定义背景：默认值、合法值归一、非法颜色回退与透明度钳制。
  assert.equal(settings.stickerBackgroundEnabled, false);
  assert.equal(settings.stickerBackgroundColor, '#000000');
  assert.equal(settings.stickerBackgroundOpacity, 35);
  const stickerBackground = helpers.normalizeEditorSettings({
    stickerBackgroundEnabled: true,
    stickerBackgroundColor: '#FF8800',
    stickerBackgroundOpacity: 120,
  });
  assert.equal(stickerBackground.stickerBackgroundEnabled, true);
  assert.equal(stickerBackground.stickerBackgroundColor, '#ff8800');
  assert.equal(stickerBackground.stickerBackgroundOpacity, 100);
  const invalidStickerBackground = helpers.normalizeEditorSettings({
    stickerBackgroundColor: 'red',
    stickerBackgroundOpacity: 'x',
  });
  assert.equal(invalidStickerBackground.stickerBackgroundColor, '#000000');
  assert.equal(invalidStickerBackground.stickerBackgroundOpacity, 35);
  assert.equal(settings.assMode, false);
  assert.equal(helpers.normalizeEditorSettings({ assMode: true }).assMode, true);
  assert.equal(helpers.normalizeEditorSettings({ assMode: 1 }).assMode, false);
  // 安全区参考线：默认关闭，仅显式 true 记忆开启。
  assert.equal(settings.safeAreaGuidesEnabled, false);
  assert.equal(helpers.normalizeEditorSettings({ safeAreaGuidesEnabled: true }).safeAreaGuidesEnabled, true);
  assert.equal(helpers.normalizeEditorSettings({ safeAreaGuidesEnabled: 1 }).safeAreaGuidesEnabled, false);
  assert.equal(settings.assEmphasisSyntax, 'both');
  assert.equal(helpers.normalizeEditorSettings({ assEmphasisSyntax: 'none' }).assEmphasisSyntax, 'none');
  assert.equal(helpers.normalizeEditorSettings({ assEmphasisSyntax: 'single' }).assEmphasisSyntax, 'both');
  assert.equal(helpers.normalizeEditorSettings({ assEmphasisSyntax: 'invalid' }).assEmphasisSyntax, 'both');
  assert.equal(settings.pauseOnMouseClick, false);
  assert.equal(helpers.normalizeEditorSettings({ markerEditingEnabled: true }).markerEditingEnabled, true);
  assert.equal(helpers.normalizeEditorSettings({ markerEditingEnabled: 1 }).markerEditingEnabled, false);
  assert.equal(helpers.normalizeEditorSettings({ stickersEnabled: false }).stickersEnabled, false);
  assert.equal(helpers.normalizeEditorSettings({}).stickersEnabled, true);
  assert.equal(helpers.normalizeEditorSettings({ pauseOnMouseClick: true }).pauseOnMouseClick, true);
  assert.equal(helpers.normalizeEditorSettings({ pauseOnMouseClick: 1 }).pauseOnMouseClick, false);
  assert.equal(settings.subtitleColorPaletteEnabled, false);
  assert.equal(
    helpers.normalizeEditorSettings({ subtitleColorPaletteEnabled: true }).subtitleColorPaletteEnabled,
    true,
  );
  assert.equal(
    helpers.normalizeEditorSettings({ subtitleColorPaletteEnabled: 1 }).subtitleColorPaletteEnabled,
    false,
  );
  assert.equal(settings.autoSaveProject, true);
  assert.equal(settings.projectBackupEnabled, true);
  assert.equal(
    helpers.normalizeEditorSettings({ projectBackupEnabled: false }).projectBackupEnabled,
    false,
  );
  assert.equal(settings.exportSpeakerNamesAsSuffix, false);
  assert.equal(
    helpers.normalizeEditorSettings({ exportSpeakerNamesAsSuffix: true }).exportSpeakerNamesAsSuffix,
    true,
  );
  assert.equal(settings.waveShapeSource, 'reapeaks');
  assert.equal(helpers.normalizeEditorSettings({ waveShapeSource: 'self' }).waveShapeSource, 'self');
  assert.equal(helpers.normalizeEditorSettings({ waveShapeSource: 'invalid' }).waveShapeSource, 'reapeaks');
});

test('normalizes timeline OTIO export options and defaults them to enabled', () => {
  const defaults = helpers.normalizeEditorSettings({});
  assert.equal(defaults.otioExportIncludeSrt, true);
  assert.equal(defaults.otioExportIncludeStickers, true);
  assert.equal(defaults.otioExportIncludeMarkers, true);
  assert.equal(defaults.otioExportIncludeMarkerRegions, true);
  const disabled = helpers.normalizeEditorSettings({
    otioExportIncludeSrt: false,
    otioExportIncludeStickers: false,
    otioExportIncludeMarkers: false,
    otioExportIncludeMarkerRegions: false,
  });
  assert.equal(disabled.otioExportIncludeSrt, false);
  assert.equal(disabled.otioExportIncludeStickers, false);
  assert.equal(disabled.otioExportIncludeMarkers, false);
  assert.equal(disabled.otioExportIncludeMarkerRegions, false);
  // 只有显式 false 会关闭选项；其它假值一律回退为默认勾选，避免损坏的持久化数据关闭导出能力。
  const repaired = helpers.normalizeEditorSettings({
    otioExportIncludeSrt: 0,
    otioExportIncludeStickers: null,
    otioExportIncludeMarkers: undefined,
    otioExportIncludeMarkerRegions: 0,
  });
  assert.equal(repaired.otioExportIncludeSrt, true);
  assert.equal(repaired.otioExportIncludeStickers, true);
  assert.equal(repaired.otioExportIncludeMarkers, true);
  assert.equal(repaired.otioExportIncludeMarkerRegions, true);
});

test('defaults ASS frame toggles to stage-off and auto-render-on', () => {
  const defaults = helpers.normalizeEditorSettings({});
  assert.equal(defaults.assFrameStagePreview, false);
  assert.equal(defaults.assFrameAutoRender, true);
  // 暂停叠加实际帧需显式开启；自动渲染只有显式 false 才关闭。
  assert.equal(helpers.normalizeEditorSettings({ assFrameStagePreview: true }).assFrameStagePreview, true);
  assert.equal(helpers.normalizeEditorSettings({ assFrameStagePreview: 1 }).assFrameStagePreview, false);
  assert.equal(helpers.normalizeEditorSettings({ assFrameAutoRender: false }).assFrameAutoRender, false);
  assert.equal(helpers.normalizeEditorSettings({ assFrameAutoRender: null }).assFrameAutoRender, true);
});

test('converts and formats the parallel frame timebase', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(
    helpers.normalizeTimelineTimebase({ unit: 'frames', fps: 29.97 }),
  )), { unit: 'frames', fps: 29.97 });
  assert.deepEqual(JSON.parse(JSON.stringify(
    helpers.normalizeTimelineTimebase({ unit: 'invalid', fps: 999 }),
  )), { unit: 'milliseconds', fps: 240 });
  assert.equal(helpers.frameNumberFromMilliseconds(1000, 30), 30);
  assert.equal(helpers.millisecondsFromFrameNumber(21, 30), 700);
  assert.equal(helpers.formatFrameTimecode(36, 30), '00:00:01:06');
  assert.equal(helpers.formatFrameTimecode(36, 30, ';'), '00:00:01;06');
  assert.equal(helpers.formatTimelineTimecode(1200, 30), '00:00:01:06');
  assert.equal(helpers.formatTimelineTimecode(1200, 30, ','), '00:00:01,06');
  assert.equal(helpers.parseFrameTimecode('01:20:12 / 21F', 30), 144381);
  assert.equal(helpers.parseFrameTimecode('01:20:12,21F', 30, ','), 144381);
  assert.equal(helpers.parseFrameTimecode('00:00:01:30', 30), null);
  assert.equal(helpers.normalizeTimelineTimecodeSeparator(' ; '), ';');
  assert.equal(helpers.normalizeTimelineTimecodeSeparator('A'), ':');
  const settings = helpers.normalizeEditorSettings({ mediaSeekStepFrames: 0, cueMoveStepFrames: 999 });
  assert.equal(settings.mediaSeekStepFrames, 1);
  assert.equal(settings.cueMoveStepFrames, 240);
  assert.equal(settings.timelineSnapToFrame, true);
  assert.equal(helpers.normalizeEditorSettings({ timelineSnapToFrame: false }).timelineSnapToFrame, false);
  assert.equal(settings.timelineTimecodeSeparator, ':');
  assert.equal(helpers.normalizeEditorSettings({
    timelineSnapToFrame: true,
    timelineTimecodeSeparator: ',',
  }).timelineSnapToFrame, true);
  assert.equal(helpers.normalizeEditorSettings({ timelineTimecodeSeparator: ',' }).timelineTimecodeSeparator, ',');
});

test('normalizes the attached-cue boundary drag mode with dual as the default', () => {
  assert.equal(helpers.normalizeEditorSettings({}).adjacentBoundaryMode, 'dual');
  assert.equal(helpers.normalizeEditorSettings({ adjacentBoundaryMode: 'dual' }).adjacentBoundaryMode, 'dual');
  assert.equal(helpers.normalizeEditorSettings({ adjacentBoundaryMode: 'classic' }).adjacentBoundaryMode, 'classic');
  assert.equal(helpers.normalizeEditorSettings({ adjacentBoundaryMode: 'invalid' }).adjacentBoundaryMode, 'dual');
});

test('normalizes optional source video FPS metadata for frame-mode defaults', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.normalizeMediaMetadata({
    video_fps: 30000 / 1001,
    video_fps_ratio: '30000/1001',
    video_width: 3840,
    video_height: 2160,
  }))), {
    video_fps: 29.97,
    video_fps_ratio: '30000/1001',
    video_width: 3840,
    video_height: 2160,
  });
  assert.equal(helpers.normalizeMediaMetadata(undefined), null);
  assert.equal(helpers.normalizeMediaMetadata({ video_fps: 300 }), null);
  assert.equal(helpers.normalizeMediaMetadata({ video_fps: 30, video_fps_ratio: '' }), null);
  assert.equal(helpers.normalizeMediaMetadata({ video_width: 1920 }), null);
  assert.equal(helpers.normalizeMediaMetadata({ video_width: 0, video_height: 1080 }), null);
});

test('normalizes source audio track metadata independently from video FPS', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.normalizeMediaMetadata({
    audio_tracks: [
      {
        audio_index: 0, stream_index: 1, codec: 'aac', language: '', title: '',
        channels: 2, sample_rate: 48000, default: true,
      },
      {
        audio_index: 1, stream_index: 4, codec: '', language: 'en', title: '',
        channels: 1, sample_rate: 44100,
      },
    ],
  }))), {
    audio_tracks: [
      {
        audio_index: 0,
        stream_index: 1,
        codec: 'aac',
        language: '',
        title: '',
        channels: 2,
        sample_rate: 48000,
        default: true,
      },
      {
        audio_index: 1,
        stream_index: 4,
        codec: '',
        language: 'en',
        title: '',
        channels: 1,
        sample_rate: 44100,
        default: false,
      },
    ],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.normalizeMediaMetadata({ audio_tracks: [] }))), {
    audio_tracks: [],
  });
  assert.equal(helpers.normalizeMediaMetadata({ audio_tracks: [{ stream_index: -1 }] }), null);
});

test('normalizes the persisted selected audio track', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.normalizeMediaMetadata({
    selected_audio_track: 2,
  }))), {
    selected_audio_track: 2,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.normalizeMediaMetadata({
    video_fps: 30,
    selected_audio_track: 1,
  }))), { video_fps: 30, selected_audio_track: 1 });
  assert.equal(helpers.normalizeMediaMetadata({ selected_audio_track: -1 }), null);
  assert.equal(helpers.normalizeMediaMetadata({ selected_audio_track: 1.5 }), null);
  assert.equal(helpers.normalizeMediaMetadata({ selected_audio_track: true }), null);
  assert.equal(helpers.normalizeMediaMetadata({}), null);
});

test('falls back to default split trim symbols and keeps single characters from free input', () => {
  const defaults = JSON.parse(JSON.stringify(helpers.DEFAULT_SPLIT_TRIM_SYMBOLS));
  // 新设置只修剪逗号、句号和分号；旧默认列表是显式配置。
  assert.deepEqual(defaults, ['，', '。', '；', ',', '.', ';']);
  const oldDefault = ['，', '。', '、', '！', '？', ',', '.'];
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.normalizeEditorSettings({ splitTrimSymbols: oldDefault }).splitTrimSymbols)), oldDefault);
  // undefined → 默认；多字符片段与重复项被丢弃，任意单字符保留（自由文本框）。
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.normalizeSplitTrimSymbols(undefined))),
    defaults,
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.normalizeSplitTrimSymbols(['。', 'x', '。', '——', '“']))),
    ['。', 'x', '“'],
  );
  // 显式空数组表示关闭全部符号（仅修剪空白），不能被静默替换成默认值。
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.normalizeEditorSettings({ splitTrimSymbols: [] }).splitTrimSymbols)),
    [],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.normalizeEditorSettings({}).splitTrimSymbols)),
    defaults,
  );
  // 自由文本框解析：按空白拆分、展开单字符并去重。
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.parseSplitTrimSymbolInput(' , . ； ； …'))),
    [',', '.', '；', '…'],
  );
});

test('splits merge join separator settings per subtitle type with legacy fallback', () => {
  const fresh = helpers.normalizeEditorSettings({});
  // 连续型默认直接拼接，单词型默认一个空格。
  assert.equal(fresh.mergeJoinTextContinuous, '');
  assert.equal(fresh.mergeJoinTextWord, ' ');
  // 旧版 mergeJoinText 有自定义值时两个类型都沿用；新键优先于旧键。
  const legacy = helpers.normalizeEditorSettings({ mergeJoinText: '-' });
  assert.equal(legacy.mergeJoinTextContinuous, '-');
  assert.equal(legacy.mergeJoinTextWord, '-');
  const migrated = helpers.normalizeEditorSettings({ mergeJoinText: '-', mergeJoinTextWord: '+' });
  assert.equal(migrated.mergeJoinTextContinuous, '-');
  assert.equal(migrated.mergeJoinTextWord, '+');
});

test('applies configured split trim symbols at split edges across the shared helpers', () => {
  const restore = () => helpers.setSplitTrimSymbols([...helpers.DEFAULT_SPLIT_TRIM_SYMBOLS]);
  try {
    // 默认拆分修剪逗号，保留问号和顿号。
    assert.deepEqual(JSON.parse(JSON.stringify(
      helpers.splitSubtitleText('你好，世界', 2, 'continuous'),
    )), { left: '你好', right: '世界', offset: 2 });
    assert.equal(helpers.applySplitEdgeTrim('真的？'), '真的？');
    assert.equal(helpers.applySplitEdgeTrim('、、是的', 'start'), '、、是的');
    assert.equal(helpers.applySplitEdgeTrim('真的？  '), '真的？');
    helpers.setSplitTrimSymbols(['，', '。', '、', '！', '？', ',', '.']);
    assert.equal(helpers.applySplitEdgeTrim('真的？'), '真的');
    assert.equal(helpers.applySplitEdgeTrim('、、是的', 'start'), '是的');

    // 关闭全部符号后只修剪空白：句号随右侧边缘一起保留。
    helpers.setSplitTrimSymbols([]);
    assert.equal(helpers.applySplitEdgeTrim('好吧？', 'end'), '好吧？');
    assert.equal(helpers.applySplitEdgeTrim('　那好。', 'start'), '那好。');
    assert.deepEqual(JSON.parse(JSON.stringify(
      helpers.cleanSplitTextParts('这样说。那样说', 3),
    )), { left: '这样说', right: '。那样说', offset: 3 });

    // 仅保留句号：问号不再被移除，句号仍被修剪。
    helpers.setSplitTrimSymbols(['。']);
    assert.equal(helpers.applySplitEdgeTrim('好的？', 'end'), '好的？');
    assert.equal(helpers.applySplitEdgeTrim('嗯。', 'end'), '嗯');
  } finally {
    restore();
  }
});

test('normalizes gap-remove data and returns independent gap values', () => {
  const input = { detector: 'legacy_subtitle_gap', minimum_ms: 1, gaps: [{ start: 10, end: 20 }] };
  const normalized = helpers.normalizeGapRemoveData(input);
  assert.equal(normalized.minimum_ms, 100);
  assert.equal(normalized.threshold_db, -28);
  assert.equal(normalized.lead_in_ms, 120);
  assert.equal(normalized.lead_out_ms, 80);
  assert.equal(normalized.detector, 'audio_gate');
  assert.equal(normalized.disable_coverage_percent, 80);
  assert.equal(normalized.disable_remaining_ms, 300);
  assert.deepEqual(JSON.parse(JSON.stringify(normalized.gaps)), [{
    start: 10, end: 20, removed: true, source: 'audio_gate', origins: ['audio_gate'],
  }]);
  assert.deepEqual(JSON.parse(JSON.stringify(normalized.provenance.sources.audio_gate)), [{
    id: 'legacy-001', source: 'audio_gate', start: 10, end: 20, removed: true,
  }]);
  assert.deepEqual(JSON.parse(JSON.stringify(normalized.provenance.legacy)), []);
  input.gaps[0].start = 999;
  assert.equal(normalized.gaps[0].start, 10);
});

test('derives initial source and all contributing origins for final gap slices', () => {
  const normalized = helpers.normalizeGapRemoveData({
    gaps: [],
    provenance: {
      schema: 'moy.asr.gap_provenance.v1',
      sources: {
        script_alignment: [{ id: 'align', start: 100, end: 200 }],
        audio_gate: [{ id: 'audio', start: 150, end: 250 }],
      },
      manual_overrides: [{ id: 'restore', start: 180, end: 220, removed: false }],
      legacy: [],
    },
  });
  assert.equal(normalized.detector, 'audio_gate');
  assert.deepEqual(JSON.parse(JSON.stringify(normalized.gaps)), [
    { start: 100, end: 150, removed: true, source: 'script_alignment', origins: ['script_alignment'] },
    { start: 150, end: 180, removed: true, source: null, origins: ['script_alignment', 'audio_gate'] },
    { start: 180, end: 200, removed: false, source: null, origins: ['script_alignment', 'audio_gate', 'manual'] },
    { start: 200, end: 220, removed: false, source: 'audio_gate', origins: ['audio_gate', 'manual'] },
    { start: 220, end: 250, removed: true, source: 'audio_gate', origins: ['audio_gate'] },
  ]);
});

test('migrates legacy active gaps to audio_gate and preserves legacy restorations manually', () => {
  const provenance = gapCore.normalizeGapRemoveProvenance(null, [
    { start: 100, end: 300, removed: true },
    { start: 140, end: 180, removed: false },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(provenance.sources.audio_gate)), [{
    id: 'legacy-001', source: 'audio_gate', start: 100, end: 300, removed: true,
  }]);
  assert.deepEqual(JSON.parse(JSON.stringify(provenance.manual_overrides)), [{
    id: 'legacy-002', source: 'manual', start: 140, end: 180, removed: false,
  }]);
  assert.deepEqual(JSON.parse(JSON.stringify(provenance.legacy)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(gapCore.gapRangesFromProvenance(provenance))), [
    { start: 100, end: 140, removed: true },
    { start: 140, end: 180, removed: false },
    { start: 180, end: 300, removed: true },
  ]);

  const rescanned = gapCore.replaceGapRemoveProvenanceSource(
    provenance,
    'audio_gate',
    [{ id: 'rescan', start: 400, end: 600 }],
  );
  assert.deepEqual(JSON.parse(JSON.stringify(gapCore.gapRangesFromProvenance(rescanned))), [
    { start: 140, end: 180, removed: false },
    { start: 400, end: 600, removed: true },
  ]);
});

test('keeps restored gaps visible in the single-layer display view', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(gapCore.getGapRemoveDisplayGaps([
    { start: 100, end: 150, removed: true },
    { start: 150, end: 180, removed: true },
    { start: 180, end: 220, removed: false },
    { start: 220, end: 250, removed: true },
  ]))), [
    { start: 100, end: 180, removed: true },
    { start: 180, end: 220, removed: false },
    { start: 220, end: 250, removed: true },
  ]);
});

test('resolves the gap-fill range from the nearest gaps around a point', () => {
  const gaps = [
    { start: 100, end: 150, removed: true },
    { start: 300, end: 350, removed: true },
  ];
  const fill = (point, duration) => JSON.parse(JSON.stringify(helpers.resolveGapFillRange(gaps, point, duration)));
  assert.deepEqual(fill(200, 1000), { start: 100, end: 350 });
  assert.deepEqual(fill(120, 1000), { start: 100, end: 150 });
  assert.deepEqual(fill(50, 1000), { start: 0, end: 150 });
  assert.deepEqual(fill(500, 1000), { start: 300, end: 1000 });
});

test('gap-fill range ignores restored boundaries, swallows them, and guards invalid input', () => {
  const gaps = [
    { start: 100, end: 150, removed: true },
    { start: 180, end: 220, removed: false },
    { start: 300, end: 350, removed: true },
  ];
  const fill = (point, duration) => JSON.parse(JSON.stringify(helpers.resolveGapFillRange(gaps, point, duration)));
  assert.deepEqual(fill(260, 1000), { start: 100, end: 350 });
  assert.deepEqual(fill(160, 1000), { start: 100, end: 350 });
  assert.deepEqual(fill(200, 1000), { start: 100, end: 350 });
  assert.deepEqual(fill(120, 1000), { start: 100, end: 150 });
  assert.equal(helpers.resolveGapFillRange([], 200, 1000), null);
  assert.equal(helpers.resolveGapFillRange(gaps, Number.NaN, 1000), null);
  assert.equal(helpers.resolveGapFillRange([{ start: 100, end: 150, removed: false }], 200, 1000), null);
  assert.equal(helpers.resolveGapFillRange([{ start: 100, end: 150 }], 500, 0), null);
});

test('projects overlapping enabled and restored ranges into one non-overlapping layer', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(gapCore.getGapRemoveDisplayGaps([
    { start: 100, end: 300, removed: true, origins: ['audio_gate'] },
    { start: 150, end: 200, removed: false, origins: ['audio_gate', 'manual'] },
  ]))), [
    { start: 100, end: 150, removed: true, source: 'audio_gate', origins: ['audio_gate'] },
    { start: 150, end: 200, removed: false, source: 'audio_gate', origins: ['audio_gate', 'manual'] },
    { start: 200, end: 300, removed: true, source: 'audio_gate', origins: ['audio_gate'] },
  ]);
});

test('keeps display provenance metadata while presenting one merged gap', () => {
  const visible = gapCore.getGapRemoveDisplayGaps([
    { start: 100, end: 150, removed: true, source: 'audio_gate', origins: ['audio_gate'] },
    { start: 150, end: 180, removed: true, source: 'audio_gate', origins: ['audio_gate', 'manual'] },
    { start: 180, end: 220, removed: true, source: 'script_alignment', origins: ['script_alignment'] },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(visible)), [{
    start: 100,
    end: 220,
    removed: true,
    source: null,
    origins: ['script_alignment', 'audio_gate', 'manual'],
  }]);
  assert.equal(gapCore.getGapRemoveDisplayType(visible[0]), 'multi_source_manual');
  assert.equal(gapCore.isGapRemoveDisplayProtected(visible[0]), true);
});

test('classifies common and legacy-migrated gap display types', () => {
  const cases = [
    [{ source: 'audio_gate', origins: ['audio_gate'] }, 'audio_gate', false],
    [{ source: 'audio_gate', origins: ['audio_gate', 'manual'] }, 'audio_gate_manual', true],
    [{ source: 'manual', origins: ['manual'] }, 'manual', true],
    [{ source: 'script_alignment', origins: ['script_alignment'] }, 'script_alignment', true],
    [{ source: 'ai_cleanup_review', origins: ['ai_cleanup_review'] }, 'ai_cleanup_review', true],
    [{ source: 'ai_cleanup_review', origins: ['ai_cleanup_review', 'manual'] }, 'ai_cleanup_review_manual', true],
    [{ source: 'legacy', origins: ['legacy'] }, 'audio_gate', false],
    [{ source: null, origins: ['script_alignment', 'audio_gate'] }, 'multi_source', true],
    [{ source: null, origins: ['audio_gate', 'legacy'] }, 'audio_gate', false],
  ];
  for (const [gap, type, protectedGap] of cases) {
    assert.equal(gapCore.getGapRemoveDisplayType(gap), type);
    assert.equal(gapCore.isGapRemoveDisplayProtected(gap), protectedGap);
  }
});

test('resizing an enabled gap can fully cover an adjacent restored gap', () => {
  const visible = gapCore.getGapRemoveDisplayGaps([
    { start: 100, end: 180, removed: true },
    { start: 180, end: 220, removed: false },
    { start: 220, end: 300, removed: true },
  ]);
  assert.deepEqual(
    JSON.parse(JSON.stringify(gapCore.resizeGapRemoveBoundary(visible, 0, 'end', 250, 10))),
    [{ start: 100, end: 300, removed: true }],
  );
});

test('clearing a gap removes its source records instead of creating a restoration mask', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: { audio_gate: [{ id: 'audio', start: 100, end: 300 }] },
    manual_overrides: [{ id: 'restore', start: 150, end: 200, removed: false }],
  });
  const cleared = gapCore.removeGapRemoveProvenanceRange(initial, 150, 200);
  assert.deepEqual(
    JSON.parse(JSON.stringify(gapCore.gapRangesFromProvenance(cleared))),
    [
      { start: 100, end: 150, removed: true },
      { start: 200, end: 300, removed: true },
    ],
  );
  assert.deepEqual(JSON.parse(JSON.stringify(cleared.manual_overrides)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(cleared.sources.audio_gate)), [
    { id: 'audio', source: 'audio_gate', start: 100, end: 150, removed: true },
    { id: 'audio-2', source: 'audio_gate', start: 200, end: 300, removed: true },
  ]);
});

test('clearing a moved gap removes its stateful provenance without restoring the source', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: {
      audio_gate: [{ id: 'audio', start: 1000, end: 2000 }],
    },
    manual_overrides: [{
      id: 'move',
      source: 'manual',
      operation: 'move',
      start: 1000,
      end: 6000,
      removed: true,
      base_start: 1000,
      base_end: 2000,
      target_start: 5000,
      target_end: 6000,
    }],
  });

  const cleared = gapCore.removeGapRemoveProvenanceRange(initial, 5000, 6000);

  assert.deepEqual(
    JSON.parse(JSON.stringify(gapCore.gapRangesFromProvenance(cleared))),
    [],
  );
  assert.equal(cleared.manual_overrides.length, 0);
  assert.equal(cleared.sources.audio_gate.length, 0);
});

test('clearing restored ranges trims moved destinations and preserves prior boundary clears', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: {
      audio_gate: [
        { id: 'moved-base', start: 100, end: 400 },
        { id: 'resized-source', start: 3800, end: 4700 },
      ],
    },
    manual_overrides: [
      {
        id: 'move', operation: 'move', start: 100, end: 1300, removed: true,
        base_start: 100, base_end: 400, target_start: 1000, target_end: 1300,
      },
      { start: 1100, end: 1200, removed: false },
      { start: 4000, end: 4200, removed: false },
      {
        id: 'resize', operation: 'boundary_resize', edge: 'end', start: 3800, end: 4400,
        base: 4200, boundary: 4400, removed: false, cleared_ranges: [{ start: 3800, end: 4000 }],
      },
    ],
  });
  const gaps = gapCore.gapRangesFromProvenance(initial);
  const restored = gaps.filter((gap) => !gap.removed);
  assert.deepEqual(JSON.parse(JSON.stringify(restored)), [
    { start: 1100, end: 1200, removed: false },
    { start: 4000, end: 4400, removed: false },
  ]);
  const cleared = gapCore.removeGapRemoveProvenanceRanges(initial, restored);
  assert.deepEqual(
    JSON.parse(JSON.stringify(gapCore.gapRangesFromProvenance(cleared))),
    JSON.parse(JSON.stringify(gaps.filter((gap) => gap.removed))),
  );
  assert.equal(cleared.sources.audio_gate[0].id, 'moved-base');
});

test('replaces one provenance source without losing the other layers', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: {
      script_alignment: [{ id: 'align', start: 0, end: 100 }],
      audio_gate: [{ id: 'old-audio', start: 200, end: 300 }],
    },
    manual_overrides: [{ id: 'manual', start: 400, end: 500, removed: true }],
  });
  const replaced = gapCore.replaceGapRemoveProvenanceSource(
    initial,
    'audio_gate',
    [{ id: 'new-audio', start: 600, end: 700 }],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(gapCore.gapRangesFromProvenance(replaced))),
    [
      { start: 0, end: 100, removed: true },
      { start: 400, end: 500, removed: true },
      { start: 600, end: 700, removed: true },
    ],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(replaced.sources.script_alignment)),
    [{ id: 'align', source: 'script_alignment', start: 0, end: 100, removed: true }],
  );
});

test('preserves full AI review marker ownership through browser and Python normalization', () => {
  const markerId = `review-${'x'.repeat(180)}😀`;
  const initial = gapCore.normalizeGapRemoveProvenance({ sources: {
    ai_cleanup_review: [{ id: markerId, review_marker_id: ` ${markerId} `, start: 100, end: 300 }],
  } });
  assert.equal(initial.sources.ai_cleanup_review[0].review_marker_id, markerId);
  assert.equal(initial.sources.ai_cleanup_review[0].id, markerId.slice(0, 160));
  const result = spawnSync(PYTHON_COMMAND, pythonCommandArgs(['-c', [
    'import json, sys',
    'from maw.script_alignment import _normalize_gap_provenance',
    'print(json.dumps(_normalize_gap_provenance(json.load(sys.stdin)), ensure_ascii=False))',
  ].join('\n')]), {
    input: JSON.stringify(initial), encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, PYTHONUTF8: '1' },
  });
  assert.equal(result.status, 0, result.stderr);
  const roundTrip = gapCore.normalizeGapRemoveProvenance(JSON.parse(result.stdout));
  assert.deepEqual(JSON.parse(JSON.stringify(roundTrip)), JSON.parse(JSON.stringify(initial)));
  const split = gapCore.removeGapRemoveProvenanceRange(roundTrip, 150, 180);
  assert.equal(split.sources.ai_cleanup_review.length, 2);
  assert.ok(split.sources.ai_cleanup_review.every(range => range.review_marker_id === markerId));
  const cancelled = gapCore.replaceGapRemoveProvenanceSource(
    split, 'ai_cleanup_review',
    split.sources.ai_cleanup_review.filter(range => range.review_marker_id !== markerId),
  );
  assert.equal(cancelled.sources.ai_cleanup_review.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(gapCore.gapRangesFromProvenance(cancelled))), []);
});

test('unmuting an AI review range removes only its linked review source after range edits', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: {
      ai_cleanup_review: [
        { id: 'review-a', review_marker_id: 'review-a', start: 100, end: 300 },
        { id: 'review-b', review_marker_id: 'review-b', start: 250, end: 400 },
      ],
      ai_cleanup: [{ id: 'cleanup', start: 200, end: 350 }],
      audio_gate: [{ id: 'audio', start: 50, end: 150 }],
    },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(initial.sources.ai_cleanup_review)), [
    { id: 'review-a', source: 'ai_cleanup_review', start: 100, end: 300, review_marker_id: 'review-a', removed: true },
    { id: 'review-b', source: 'ai_cleanup_review', start: 250, end: 400, review_marker_id: 'review-b', removed: true },
  ]);

  const rangeEdited = gapCore.removeGapRemoveProvenanceRange(initial, 150, 180);
  assert.deepEqual(JSON.parse(JSON.stringify(rangeEdited.sources.ai_cleanup_review)), [
    { id: 'review-a', source: 'ai_cleanup_review', start: 100, end: 150, review_marker_id: 'review-a', removed: true },
    { id: 'review-a-2', source: 'ai_cleanup_review', start: 180, end: 300, review_marker_id: 'review-a', removed: true },
    { id: 'review-b', source: 'ai_cleanup_review', start: 250, end: 400, review_marker_id: 'review-b', removed: true },
  ]);

  const unmuted = gapCore.replaceGapRemoveProvenanceSource(
    rangeEdited,
    'ai_cleanup_review',
    rangeEdited.sources.ai_cleanup_review.filter((item) => item.review_marker_id !== 'review-a'),
  );
  assert.deepEqual(JSON.parse(JSON.stringify(unmuted.sources.ai_cleanup_review)), [
    { id: 'review-b', source: 'ai_cleanup_review', start: 250, end: 400, review_marker_id: 'review-b', removed: true },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(unmuted.sources.ai_cleanup)), [
    { id: 'cleanup', source: 'ai_cleanup', start: 200, end: 350, removed: true },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(unmuted.sources.audio_gate)), [
    { id: 'audio', source: 'audio_gate', start: 50, end: 150, removed: true },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(gapCore.gapRangesFromProvenance(unmuted))), [
    { start: 50, end: 150, removed: true },
    { start: 200, end: 400, removed: true },
  ]);
});

test('regenerates an audio source while retaining a manual restoration', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: {
      audio_gate: [{ id: 'old-audio', start: 100, end: 300 }],
    },
    manual_overrides: [{ id: 'restore', start: 150, end: 200, removed: false }],
  });
  const replaced = gapCore.replaceGapRemoveProvenanceSource(
    initial,
    'audio_gate',
    [{ id: 'new-audio', start: 120, end: 340 }],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(gapCore.gapRangesFromProvenance(replaced))),
    [
      { start: 120, end: 150, removed: true },
      { start: 150, end: 200, removed: false },
      { start: 200, end: 340, removed: true },
    ],
  );
  assert.deepEqual(JSON.parse(JSON.stringify(replaced.manual_overrides)), [
    { id: 'restore', source: 'manual', start: 150, end: 200, removed: false },
  ]);
});

test('shrinks a pure audio gate by changing its duration without adding a manual layer', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: { audio_gate: [{ id: 'audio', start: 100, end: 500 }] },
  });
  const shortened = gapCore.shrinkGapRemoveGaps(initial.sources.audio_gate, 40, 80);
  const replaced = gapCore.replaceGapRemoveProvenanceSource(
    initial,
    'audio_gate',
    shortened,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(replaced.sources.audio_gate)), [
    { id: 'audio_gate-001', source: 'audio_gate', start: 140, end: 420, removed: true },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(replaced.manual_overrides)), []);
  const normalized = gapCore.normalizeGapRemoveData({
    gaps: [],
    provenance: replaced,
  });
  assert.equal(normalized.manual_corrections, false);
  assert.deepEqual(JSON.parse(JSON.stringify(normalized.gaps)), [
    { start: 140, end: 420, removed: true, source: 'audio_gate', origins: ['audio_gate'] },
  ]);
});

test('resizing one provenance gap updates one boundary record instead of stacking restorations', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: { audio_gate: [{ id: 'audio', start: 100, end: 500 }] },
  });
  const first = gapCore.resizeGapRemoveProvenanceBoundary(
    initial,
    gapCore.gapRangesFromProvenance(initial),
    0,
    'end',
    420,
  );
  assert.equal(first.changed, true);
  assert.deepEqual(JSON.parse(JSON.stringify(first.gaps)), [
    { start: 100, end: 420, removed: true },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(first.provenance.manual_overrides)), [{
    id: 'manual-001',
    source: 'manual',
    start: 420,
    end: 500,
    removed: true,
    operation: 'boundary_resize',
    edge: 'end',
    base: 500,
    boundary: 420,
  }]);

  const second = gapCore.resizeGapRemoveProvenanceBoundary(
    first.provenance,
    first.gaps,
    0,
    'end',
    380,
  );
  assert.equal(second.changed, true);
  assert.deepEqual(JSON.parse(JSON.stringify(second.gaps)), [
    { start: 100, end: 380, removed: true },
  ]);
  assert.equal(second.provenance.manual_overrides.length, 1);
  assert.equal(second.provenance.manual_overrides[0].boundary, 380);
  assert.equal(second.gaps.some((gap) => gap.removed === false), false);

  const third = gapCore.resizeGapRemoveProvenanceBoundary(
    second.provenance,
    second.gaps,
    0,
    'start',
    140,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(third.gaps)), [
    { start: 140, end: 380, removed: true },
  ]);
  assert.equal(third.provenance.manual_overrides.length, 2);
  assert.equal(
    third.provenance.manual_overrides.find((item) => item.edge === 'start')?.boundary,
    140,
  );
  assert.equal(third.gaps.some((gap) => gap.removed === false), false);

  const regenerated = gapCore.replaceGapRemoveProvenanceSource(
    third.provenance,
    'audio_gate',
    [{ id: 'new-audio', start: 100, end: 500 }],
  );
  assert.deepEqual(JSON.parse(JSON.stringify(gapCore.gapRangesFromProvenance(regenerated))), [
    { start: 140, end: 380, removed: true },
  ]);
});

test('shrinking a restored gap boundary clears only its vacated edge', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: { audio_gate: [{ id: 'audio', start: 100, end: 500 }] },
    manual_overrides: [{ id: 'restore', start: 100, end: 500, removed: false }],
  });
  const shrinkEnd = gapCore.resizeGapRemoveProvenanceBoundary(
    initial,
    gapCore.gapRangesFromProvenance(initial),
    0,
    'end',
    420,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(shrinkEnd.gaps)), [
    { start: 100, end: 420, removed: false },
  ]);
  assert.equal(shrinkEnd.gaps.some((gap) => gap.removed), false);
  assert.deepEqual(JSON.parse(JSON.stringify(shrinkEnd.provenance.manual_overrides.at(-1))), {
    id: 'manual-002',
    source: 'manual',
    start: 420,
    end: 500,
    removed: false,
    operation: 'boundary_resize',
    edge: 'end',
    base: 500,
    boundary: 420,
  });

  const restoredEnd = gapCore.resizeGapRemoveProvenanceBoundary(
    shrinkEnd.provenance,
    shrinkEnd.gaps,
    0,
    'end',
    500,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(restoredEnd.gaps)), [
    { start: 100, end: 500, removed: false },
  ]);

  const shrinkStart = gapCore.resizeGapRemoveProvenanceBoundary(
    initial,
    gapCore.gapRangesFromProvenance(initial),
    0,
    'start',
    180,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(shrinkStart.gaps)), [
    { start: 180, end: 500, removed: false },
  ]);
  assert.equal(shrinkStart.gaps.some((gap) => gap.removed), false);
});

test('resizing across a restored gap partially clears it and does not revive it on return', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: { audio_gate: [{ id: 'audio', start: 100, end: 700 }] },
    manual_overrides: [{ id: 'restore', start: 400, end: 500, removed: false }],
  });
  const result = gapCore.resizeGapRemoveProvenanceBoundary(
    initial,
    gapCore.gapRangesFromProvenance(initial),
    0,
    'end',
    450,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(result.gaps)), [
    { start: 100, end: 450, removed: true },
    { start: 450, end: 500, removed: false },
    { start: 500, end: 700, removed: true },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(result.provenance.manual_overrides)), [
    { id: 'restore', source: 'manual', start: 450, end: 500, removed: false },
    {
      id: 'manual-002', source: 'manual', start: 400, end: 450, removed: true,
      operation: 'boundary_resize', edge: 'end', base: 400, boundary: 450,
      cleared_ranges: [{ start: 400, end: 450 }],
    },
  ]);
  const returned = gapCore.resizeGapRemoveProvenanceBoundary(
    result.provenance,
    result.gaps,
    0,
    'end',
    400,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(returned.gaps)), [
    { start: 100, end: 400, removed: true },
    { start: 450, end: 500, removed: false },
    { start: 500, end: 700, removed: true },
  ]);
  assert.deepEqual(
    JSON.parse(JSON.stringify(returned.provenance.manual_overrides.at(-1).cleared_ranges)),
    [{ start: 400, end: 450 }],
  );
});

test('resizing across a fully covered restored gap clears the whole gap', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: { audio_gate: [{ id: 'audio', start: 100, end: 400 }] },
    manual_overrides: [{ id: 'restore', start: 400, end: 500, removed: false }],
  });
  const covered = gapCore.resizeGapRemoveProvenanceBoundary(
    initial,
    gapCore.gapRangesFromProvenance(initial),
    0,
    'end',
    520,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(covered.gaps)), [
    { start: 100, end: 520, removed: true },
  ]);
  assert.equal(covered.provenance.manual_overrides.some((item) => item.id === 'restore'), false);
  assert.deepEqual(
    JSON.parse(JSON.stringify(covered.provenance.manual_overrides[0].cleared_ranges)),
    [{ start: 400, end: 500 }],
  );
  const returned = gapCore.resizeGapRemoveProvenanceBoundary(
    covered.provenance,
    covered.gaps,
    0,
    'end',
    400,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(returned.gaps)), [
    { start: 100, end: 400, removed: true },
  ]);
});

test('a restored boundary can partially clear an enabled gap without coupling the neighbor', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: { audio_gate: [{ id: 'audio', start: 400, end: 500 }] },
    manual_overrides: [{ id: 'restore', start: 100, end: 400, removed: false }],
  });
  const result = gapCore.resizeGapRemoveProvenanceBoundary(
    initial,
    gapCore.gapRangesFromProvenance(initial),
    0,
    'end',
    450,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(result.gaps)), [
    { start: 100, end: 450, removed: false },
    { start: 450, end: 500, removed: true },
  ]);
  const returned = gapCore.resizeGapRemoveProvenanceBoundary(
    result.provenance,
    result.gaps,
    0,
    'end',
    400,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(returned.gaps)), [
    { start: 100, end: 400, removed: false },
    { start: 450, end: 500, removed: true },
  ]);
});

test('linked restored move clamps and reverses within the pointerdown trio', () => {
  const range = (start, end, removed) => ({ start, end, removed });
  const initial = [
    range(50, 100, false), range(100, 300, true), range(300, 400, false),
    range(400, 700, true), range(800, 900, true),
  ];
  for (const [delta, offset, expected] of [
    [-900, -200, [range(50, 200, false), range(200, 700, true), initial[4]]],
    [-50, -50, [initial[0], range(100, 250, true), range(250, 350, false), range(350, 700, true), initial[4]]],
    [50, 50, [initial[0], range(100, 350, true), range(350, 450, false), range(450, 700, true), initial[4]]],
    [900, 300, [initial[0], range(100, 600, true), range(600, 700, false), initial[4]]],
  ]) {
    const move = gapCore.linkedRestoredGapMove(initial, 2, delta);
    assert.equal(move.offset, offset);
    const preview = [...initial.slice(0, move.firstIndex), ...move.preview, ...initial.slice(move.lastIndex + 1)];
    assert.deepEqual(JSON.parse(JSON.stringify(preview)), expected);
    const saved = gapCore.moveLinkedRestoredGapProvenance(null, initial, 2, delta, initial, []);
    assert.deepEqual(JSON.parse(JSON.stringify(saved.gaps)), expected);
    assert.deepEqual(JSON.parse(JSON.stringify(gapCore.gapRangesFromProvenance(saved.provenance))), expected);
  }
  assert.equal(gapCore.moveLinkedRestoredGapProvenance(null, initial, 2, 0, initial, []), null);
  assert.equal(gapCore.linkedRestoredGapMove(initial, 1, 50), null);
  assert.equal(gapCore.linkedRestoredGapMove(initial.slice(0, 3), 2, 50), null);
  assert.equal(gapCore.linkedRestoredGapMove([initial[1], initial[2], initial[4]], 1, 50), null);
});

test('linked restored move keeps AI lineage and cannot authorize newly cut words', () => {
  const items = [
    { start: 100, end: 300, text: 'Old ' },
    { start: 300, end: 400, text: 'New ' },
    { start: 400, end: 500, text: 'Restored ' },
    { start: 500, end: 700, text: 'Tail' },
  ];
  const segments = [{ id: 'words', start: 100, end: 700, text: 'Old New Restored Tail', items }];
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: {
      ai_cleanup: [{
        id: 'ai', start: 100, end: 700,
        cleanup_scope: { segment_id: 'words', item_start: 0, item_end: 4, text: segments[0].text },
      }],
      ai_cleanup_review: [{ id: 'review', start: 430, end: 470, review_marker_id: 'note' }],
    },
    manual_overrides: [
      { id: 'restore', start: 300, end: 400, removed: false },
      { id: 'manual', start: 550, end: 650, removed: true },
    ],
  });
  const before = gapCore.gapRangesFromProvenance(initial);
  const result = gapCore.moveLinkedRestoredGapProvenance(initial, before, 1, 100, before, segments);
  const roundTrip = gapCore.normalizeGapRemoveData(JSON.parse(JSON.stringify({
    gaps: result.gaps, provenance: result.provenance,
  })));
  assert.equal(gapCore.projectCleanupRetainedSegments(segments, roundTrip)[0].text, 'New Restored ');
  const scopes = roundTrip.provenance.sources.ai_cleanup;
  assert.deepEqual(JSON.parse(JSON.stringify(scopes.map(({ start, end, cleanup_scope }) => (
    [start, end, cleanup_scope?.text ?? null]
  )))), [[100, 300, 'Old '], [300, 400, null], [400, 700, 'Restored Tail']]);
  assert.deepEqual(roundTrip.provenance.sources.ai_cleanup_review, initial.sources.ai_cleanup_review);
  assert.ok(roundTrip.provenance.manual_overrides.some(({ id }) => id === 'manual'));
  assert.ok(gapCore.getGapRemoveDisplayGaps(roundTrip.gaps)[0].origins.includes('ai_cleanup'));
});

test('linked edits keep an older move base cleared without letting it take over a later move', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: { audio_gate: [{ start: 100, end: 700 }] },
    manual_overrides: [{ start: 10, end: 60, removed: false }],
  });
  const first = gapCore.moveGapRemoveProvenance(initial, gapCore.gapRangesFromProvenance(initial), 0, 290, 1000);
  const linked = gapCore.moveLinkedRestoredGapProvenance(first.provenance, first.gaps, 1, 20, first.gaps, []);
  const back = gapCore.moveLinkedRestoredGapProvenance(linked.provenance, linked.gaps, 1, -20, linked.gaps, []);
  assert.deepEqual(back.gaps, first.gaps);
  const independent = gapCore.moveGapRemoveProvenance(back.provenance, back.gaps, 1, 500, 1000);
  assert.deepEqual(JSON.parse(JSON.stringify(independent.gaps)), [
    { start: 100, end: 300, removed: true },
    { start: 350, end: 700, removed: true },
    { start: 800, end: 850, removed: false },
  ]);
});

test('moving one enabled gap updates one move record instead of stacking restorations', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: { audio_gate: [{ id: 'audio', start: 100, end: 500 }] },
  });
  const first = gapCore.moveGapRemoveProvenance(
    initial,
    gapCore.gapRangesFromProvenance(initial),
    0,
    200,
    1000,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(first.gaps)), [
    { start: 300, end: 700, removed: true },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(first.provenance.manual_overrides)), [{
    id: 'manual-001',
    source: 'manual',
    start: 100,
    end: 700,
    removed: true,
    operation: 'move',
    base_start: 100,
    base_end: 500,
    target_start: 300,
    target_end: 700,
  }]);

  const second = gapCore.moveGapRemoveProvenance(
    first.provenance,
    first.gaps,
    0,
    100,
    1000,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(second.gaps)), [
    { start: 400, end: 800, removed: true },
  ]);
  assert.equal(second.provenance.manual_overrides.length, 1);
  assert.equal(second.provenance.manual_overrides[0].target_start, 400);
  assert.equal(second.provenance.manual_overrides[0].target_end, 800);
  assert.equal(second.gaps.some((gap) => gap.removed === false), false);

  const returned = gapCore.moveGapRemoveProvenance(
    second.provenance,
    second.gaps,
    0,
    -300,
    1000,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(returned.gaps)), [
    { start: 100, end: 500, removed: true },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(returned.provenance.manual_overrides)), []);
});

test('moving a restored gap removes the old restoration before applying its new range', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: { audio_gate: [{ id: 'audio', start: 100, end: 700 }] },
    manual_overrides: [{ id: 'restore', start: 300, end: 400, removed: false }],
  });
  const first = gapCore.moveGapRemoveProvenance(
    initial,
    gapCore.gapRangesFromProvenance(initial),
    1,
    100,
    1000,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(first.gaps)), [
    { start: 100, end: 300, removed: true },
    { start: 400, end: 500, removed: false },
    { start: 500, end: 700, removed: true },
  ]);
  assert.equal(first.provenance.manual_overrides.length, 2);
  assert.equal(first.provenance.manual_overrides.at(-1).operation, 'move');

  const second = gapCore.moveGapRemoveProvenance(
    first.provenance,
    first.gaps,
    1,
    100,
    1000,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(second.gaps)), [
    { start: 100, end: 300, removed: true },
    { start: 500, end: 600, removed: false },
    { start: 600, end: 700, removed: true },
  ]);
  assert.equal(second.provenance.manual_overrides.length, 2);
  assert.equal(second.provenance.manual_overrides.at(-1).target_start, 500);
  assert.equal(second.provenance.manual_overrides.at(-1).target_end, 600);
});

test('moving a removed gap takes the union with an overlapping removed gap', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    sources: {
      audio_gate: [
        { id: 'first', start: 100, end: 300 },
        { id: 'covered', start: 500, end: 700 },
      ],
    },
  });
  const first = gapCore.moveGapRemoveProvenance(
    initial,
    gapCore.gapRangesFromProvenance(initial),
    0,
    300,
    1000,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(first.gaps)), [
    { start: 400, end: 700, removed: true },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(first.provenance.sources.audio_gate)), [{
    id: 'first',
    source: 'audio_gate',
    start: 100,
    end: 300,
    removed: true,
  }]);

  const second = gapCore.moveGapRemoveProvenance(
    first.provenance,
    first.gaps,
    0,
    100,
    1000,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(second.gaps)), [
    { start: 500, end: 800, removed: true },
  ]);
  assert.equal(second.provenance.manual_overrides.length, 1);
  assert.equal(second.provenance.manual_overrides[0].target_start, 500);
  assert.equal(second.provenance.manual_overrides[0].target_end, 800);
});

test('moving a union twice consumes the resized edge even after reopening', () => {
  const initial = { sources: { audio_gate: [{ start: 0, end: 1000 }, { start: 2000, end: 3000 }] } };
  const resized = gapCore.resizeGapRemoveProvenanceBoundary(
    initial, gapCore.gapRangesFromProvenance(initial), 1, 'end', 4000,
  );
  const merged = gapCore.moveGapRemoveProvenance(resized.provenance, resized.gaps, 0, 1500, 10000);
  assert.deepEqual(structuredClone(merged.gaps), [{ start: 1500, end: 4000, removed: true }]);
  const moved = gapCore.moveGapRemoveProvenance(merged.provenance, merged.gaps, 0, 4000, 10000);
  const reopened = gapCore.gapRangesFromProvenance(JSON.parse(JSON.stringify(moved.provenance)));
  assert.deepEqual(structuredClone(reopened), [{ start: 5500, end: 8000, removed: true }]);
});

test('moving a union twice preserves a cut added later at the original base', () => {
  const initial = { sources: { audio_gate: [{ start: 0, end: 100 }, { start: 200, end: 300 }] } };
  const merged = gapCore.moveGapRemoveProvenance(initial, gapCore.gapRangesFromProvenance(initial), 0, 150, 1000);
  const added = { start: 0, end: 60, removed: true };
  const edited = gapCore.appendGapRemoveManualOverrides(merged.provenance, added);
  const moved = gapCore.moveGapRemoveProvenance(edited, gapCore.gapRangesFromProvenance(edited), 1, 200, 1000);
  assert.deepEqual(structuredClone(moved.gaps), [added, { start: 350, end: 500, removed: true }]);
});

test('moving a saved restored gap away cannot reveal a hidden removed tail', () => {
  const provenance = gapCore.normalizeGapRemoveProvenance({
    manual_overrides: [
      { start: 100, end: 300, removed: true },
      { start: 400, end: 500, removed: true },
      {
        start: 100, end: 600, removed: false, operation: 'move',
        base_start: 100, base_end: 500, target_start: 300, target_end: 600,
      },
    ],
  });
  const before = gapCore.gapRangesFromProvenance(provenance);
  const moved = gapCore.moveGapRemoveProvenance(provenance, before, 1, -150, 1000);
  assert.deepEqual(JSON.parse(JSON.stringify(moved.gaps)), [
    { start: 100, end: 150, removed: true },
    { start: 150, end: 450, removed: false },
  ]);
  const reopened = gapCore.normalizeGapRemoveData(JSON.parse(JSON.stringify(moved)));
  assert.deepEqual(gapCore.gapRangesFromProvenance(reopened.provenance), moved.gaps);
  const movedAgain = gapCore.moveGapRemoveProvenance(reopened.provenance, moved.gaps, 1, -150, 1000);
  assert.deepEqual(JSON.parse(JSON.stringify(movedAgain.gaps)), [
    { start: 0, end: 300, removed: false },
  ]);
});

test('moving an enabled gap across a moved restoration only clips its visible target', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    manual_overrides: [
      { id: 'restore-base', start: 100, end: 200, removed: false },
      {
        id: 'restore-move',
        start: 100,
        end: 400,
        removed: false,
        operation: 'move',
        base_start: 100,
        base_end: 200,
        target_start: 200,
        target_end: 400,
      },
      { id: 'active', start: 500, end: 550, removed: true },
    ],
  });
  const first = gapCore.moveGapRemoveProvenance(
    initial,
    gapCore.gapRangesFromProvenance(initial),
    1,
    -225,
    1000,
  );

  assert.deepEqual(JSON.parse(JSON.stringify(first.gaps)), [
    { start: 200, end: 275, removed: false },
    { start: 275, end: 325, removed: true },
    { start: 325, end: 400, removed: false },
  ]);
  const restoreMove = first.provenance.manual_overrides.find((item) => item.id === 'restore-move');
  assert.deepEqual(JSON.parse(JSON.stringify(restoreMove.target_ranges)), [
    { start: 200, end: 275 },
    { start: 325, end: 400 },
  ]);
  assert.equal(first.gaps.some((gap) => gap.start < 200), false);

  const second = gapCore.moveGapRemoveProvenance(
    first.provenance,
    first.gaps,
    1,
    225,
    1000,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(second.gaps)), [
    { start: 200, end: 275, removed: false },
    { start: 325, end: 400, removed: false },
    { start: 500, end: 550, removed: true },
  ]);
});

test('fully covering a moved restoration keeps its cleared base from returning', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    manual_overrides: [
      { id: 'restore-base', start: 100, end: 200, removed: false },
      {
        id: 'restore-move',
        start: 100,
        end: 400,
        removed: false,
        operation: 'move',
        base_start: 100,
        base_end: 200,
        target_start: 300,
        target_end: 400,
      },
      { id: 'active', start: 500, end: 600, removed: true },
    ],
  });
  const covered = gapCore.moveGapRemoveProvenance(
    initial,
    gapCore.gapRangesFromProvenance(initial),
    1,
    -200,
    1000,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(covered.gaps)), [
    { start: 300, end: 400, removed: true },
  ]);
  const restoreMove = covered.provenance.manual_overrides.find((item) => item.id === 'restore-move');
  assert.deepEqual(JSON.parse(JSON.stringify(restoreMove.target_ranges)), []);

  const movedAway = gapCore.moveGapRemoveProvenance(
    covered.provenance,
    covered.gaps,
    0,
    400,
    1000,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(movedAway.gaps)), [
    { start: 700, end: 800, removed: true },
  ]);
  assert.equal(movedAway.gaps.some((gap) => gap.start < 300), false);
});

test('moving an active gap beside an inactive gap keeps both geometries independent', () => {
  const initial = gapCore.normalizeGapRemoveProvenance({
    manual_overrides: [
      { id: 'inactive', start: 100, end: 200, removed: false },
      { id: 'active', start: 200, end: 260, removed: true },
    ],
  });
  const moved = gapCore.moveGapRemoveProvenance(
    initial,
    gapCore.gapRangesFromProvenance(initial),
    1,
    120,
    1000,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(moved.gaps)), [
    { start: 100, end: 200, removed: false },
    { start: 320, end: 380, removed: true },
  ]);
});

test('reuses one cached display projection for every waveform row', () => {
  const gaps = [
    { start: 100, end: 250, removed: true, source: 'audio_gate', origins: ['audio_gate'] },
  ];
  const first = gapCore.getGapRemoveDisplayGaps(gaps);
  const second = gapCore.getGapRemoveDisplayGaps(gaps);
  assert.strictEqual(second, first);
  assert.deepEqual(JSON.parse(JSON.stringify(first)), [
    { start: 100, end: 250, removed: true, source: 'audio_gate', origins: ['audio_gate'] },
  ]);
});

test('preserves the combined gap boundary and middle operation mode', () => {
  const normalized = helpers.normalizeGapRemoveData({
    operation_mode: 'boundary_and_middle', disable_coverage_percent: 67.5, disable_remaining_ms: 1250,
  });
  assert.equal(normalized.operation_mode, 'boundary_and_middle');
  assert.equal(normalized.disable_coverage_percent, 67.5);
  assert.equal(normalized.disable_remaining_ms, 1250);
});

test('finds subtitles covered by removed gaps using both thresholds', () => {
  const segments = [
    { id: 'full', start: 1000, end: 2000 },
    { id: 'partial', start: 0, end: 2000 },
    { id: 'near', start: 800, end: 2000 },
    { id: 'outside', start: 3000, end: 4000 },
    { id: 'invalid', start: 5000, end: 5000 },
  ];
  const gaps = [
    { start: 1000, end: 1500, removed: true },
    { start: 1450, end: 2000, removed: true },
    { start: 3000, end: 3500, removed: false },
  ];
  const matches = helpers.findGapRemoveDisableMatches(segments, gaps, {
    coveragePercent: 80, remainingMs: 300,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(matches.map((match) => match.index))), [0, 2]);
  assert.deepEqual(JSON.parse(JSON.stringify(matches[0])), {
    index: 0, durationMs: 1000, coveredMs: 1000, remainingMs: 0, coveragePercent: 100,
  });
  assert.equal(matches[1].coveredMs, 1000);
  assert.equal(matches[1].remainingMs, 200);
  assert.ok(matches[1].coveragePercent > 83 && matches[1].coveragePercent < 84);
});

test('normalizes invalid gap subtitle-disable settings before matching', () => {
  const segments = [{ start: 0, end: 1000 }];
  const gaps = [{ start: 0, end: 900, removed: true }];
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.findGapRemoveDisableMatches(segments, gaps, {
      coveragePercent: 101, remainingMs: -1,
    }).map((match) => match.index))),
    [],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.findGapRemoveDisableMatches(segments, gaps, {
      coveragePercent: 90, remainingMs: 100,
    }).map((match) => match.index))),
    [0],
  );
});

test('builds immutable-shaped history records for each editor history kind', () => {
  const snapshot = helpers.buildSegmentsHistorySnapshot(helpers.makeProject([{ id: 'a', start: 0, end: 1000, text: 'before' }]));
  const record = helpers.buildHistoryRecord('segments', '', snapshot, { mainIds: ['a'] });
  assert.deepEqual(JSON.parse(JSON.stringify(record)), {
    kind: 'segments', label: '编辑',
    segs: JSON.parse(JSON.stringify(snapshot)), view: { mainIds: ['a'] },
  });
  snapshot.tracks[0].segments[0].text = 'after';
  assert.equal(record.segs.tracks[0].segments[0].text, 'before');
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.buildHistoryRecord('gap_remove', null, {
    gapRemove: { gaps: [] }, gapRemoveDirty: true,
  }))), {
    kind: 'gap_remove', label: '空隙移除', gapRemove: { gaps: [] }, gapRemoveDirty: true,
  });
});

test('buildHistoryRecord can attach a pre-cloned snapshot without re-cloning', () => {
  const preCloned = { segments: [{ text: 'a' }] };
  const record = helpers.buildHistoryRecord('segments', '', preCloned, null, { clone: false });
  assert.equal(record.segs, preCloned);
  assert.equal(record.label, '编辑');
});


test('translates editor project controls and dynamic save messages to English', () => {
  assert.equal(i18n.translateText('保存工程', 'en'), 'Save project');
  assert.equal(i18n.translateText('自动打开上次工程', 'en'), 'Automatically open last project');
  assert.equal(i18n.translateText('上次打开：demo.json', 'en'), 'Last opened: demo.json');
  assert.equal(i18n.translateText('已导入媒体：synthetic.wav', 'en'), 'Media loaded: synthetic.wav');
  assert.equal(i18n.translateText('保存成功！', 'en'), 'Saved!');
  assert.equal(i18n.translateText('字幕忍者', 'en'), 'Subtitle Ninja');
  assert.equal(i18n.translateText('刀光特效', 'en'), 'Slash effect');
  assert.equal(i18n.translateText('字号', 'en'), 'Font size');
  assert.equal(i18n.translateText('界面', 'en'), 'Interface');
  assert.equal(i18n.translateText('媒体', 'en'), 'Media');
  assert.equal(i18n.translateText('外观', 'en'), 'Appearance');
  assert.equal(i18n.translateText('语言', 'en'), 'Language');
  assert.equal(i18n.translateText('主题', 'en'), 'Theme');
  assert.equal(i18n.translateText('浅色', 'en'), 'Light');
  assert.equal(i18n.translateText('深色', 'en'), 'Dark');
  assert.equal(i18n.translateText('自动', 'en'), 'Auto');
  assert.equal(i18n.translateText('强调色', 'en'), 'Accent Color');
  assert.equal(i18n.translateText('蓝色', 'en'), 'Blue');
  assert.equal(i18n.translateText('红色', 'en'), 'Red');
  assert.equal(i18n.translateText('橙色', 'en'), 'Orange');
  assert.equal(i18n.translateText('自定义', 'en'), 'Custom');
  assert.equal(i18n.translateText('自定义颜色', 'en'), 'Custom color');
  assert.equal(i18n.translateText('视频预览', 'en'), 'Video preview');
  assert.equal(i18n.translateText('播放控制', 'en'), 'Playback controls');
  assert.equal(i18n.translateText('ASS 副字幕样式', 'en'), 'ASS extension subtitle style');
  assert.equal(i18n.translateText('主', 'en'), 'Main');
  assert.equal(i18n.translateText('副', 'en'), 'Secondary');
  assert.equal(i18n.translateText('预览颜色样式', 'en'), 'Preview color style');
  assert.equal(i18n.translateText('字幕预览设置', 'en'), 'Subtitle preview settings');
  assert.equal(i18n.translateText('空隙检测与调整', 'en'), 'Gap detection and adjustment');
  assert.equal(i18n.translateText('进一步收缩空隙', 'en'), 'Shrink gaps further');
  assert.equal(
    i18n.translateText('在现有基础上，使当前所有空隙进一步收缩', 'en'),
    'Further shrink all current gaps based on the existing ranges',
  );
  assert.equal(
    i18n.translateText('禁用位于空隙范围内的字幕（当前有 3 条未禁用）', 'en'),
    'Disable subtitles within gap ranges (3 not disabled)',
  );
  assert.equal(i18n.translateText('空隙状态', 'en'), 'Gap states');
  assert.equal(i18n.translateText('移动与调整', 'en'), 'Movement and adjustment');
  assert.equal(i18n.translateText('批量操作', 'en'), 'Batch actions');
  assert.equal(i18n.translateText('清理空隙', 'en'), 'Clear gap');
  assert.equal(i18n.translateText('进阶', 'en'), 'Advanced');
  assert.equal(i18n.translateText('将选中的副字幕的时长对齐到绑定主字幕', 'en'), 'Align the selected secondary subtitle durations to their bound main subtitles');
  assert.equal(i18n.translateText('无选中时前后跳转（时长：', 'en'), 'Seek back/forward with no selection (duration:');
  assert.equal(i18n.translateText('⚙️设置按钮', 'en'), '⚙️ Settings button');
  assert.equal(i18n.translateText('全局设置', 'en'), 'Global settings');
  assert.equal(i18n.translateText('仅在拖动边界模式生效', 'en'), 'Only active in Boundary drag mode');
  assert.equal(i18n.translateText('仅在中键拖动模式生效', 'en'), 'Only active in Middle-button drag mode');
  assert.equal(
    i18n.translateText('具体操作取决于', 'en'),
    'The exact behavior depends on',
  );
  assert.equal(
    i18n.translateText('「高级编辑」中的「空隙编辑」，其中「边界与中键」可同时使用两套操作。', 'en'),
    '“Gap editing” under “Advanced editing” in Global settings; “Boundary and middle” enables both operation sets.',
  );
  assert.equal(i18n.translateText('操作支持撤销/重做。', 'en'), 'Operations support undo/redo.');
  assert.equal(i18n.translateText('处理范围', 'en'), 'Scope');
  assert.equal(i18n.translateText('按步骤替换、修剪空白或转换格式，并预览最终结果', 'en'), 'Replace text, trim whitespace, or format subtitles in steps, then preview the final result');
  assert.equal(
    i18n.translateText('集中编辑字幕文本，可预览拆分、合并和字词时间码映射', 'en'),
    'Edit subtitle text in one place and preview split, merge, and word-timing mappings',
  );
  assert.equal(
    i18n.translateText('文本处理支持勾选「仅处理选中的字幕」限定范围', 'en'),
    'Check “Process selected subtitles only” to limit text processing to the selection',
  );
  assert.equal(i18n.translateText('注：微调幅度可在', 'en'), 'Note: Adjust the fine-tuning amount in');
  assert.equal(i18n.translateText('「高级编辑」中调节，默认 50ms', 'en'), 'under “Advanced editing” in Global settings; the default is 50 ms');
  assert.equal(i18n.translateText('波形区操作', 'en'), 'Waveform actions');
  assert.equal(i18n.translateText('切换空隙的启用/禁用状态', 'en'), 'Toggle whether the gap is enabled');
  assert.equal(i18n.translateText('添加新的移除空隙', 'en'), 'Add a new removed gap');
  assert.equal(
    i18n.translateText('点击「扫描静音」按当前参数扫描并替换检测结果', 'en'),
    'Click “Scan for silence” to scan with the current parameters and replace the results',
  );
  assert.equal(
    i18n.translateText('点击「进一步收缩空隙」在现有结果上继续收缩', 'en'),
    'Click “Shrink gaps further” to shrink the current gaps again',
  );
  assert.equal(
    i18n.translateText('在空隙上右键选择「清理空隙」 清除当前空隙', 'en'),
    'Right-click a gap and choose “Clear gap” to clear the current gap',
  );
  assert.equal(
    i18n.translateText('在「', 'en'),
    'In “',
  );
  assert.equal(
    i18n.translateText('」中点击「全部清理」 清除所有空隙', 'en'),
    '”, click “Clear all” to clear all gaps',
  );
  assert.equal(i18n.translateText('禁用空隙内字幕', 'en'), 'Disable subtitles in gaps');
  assert.equal(i18n.translateText('覆盖率', 'en'), 'Coverage');
  assert.equal(i18n.translateText('剩余时长阈值', 'en'), 'Remaining duration threshold');
  assert.equal(i18n.translateText('禁用字幕', 'en'), 'Disable subtitles');
  assert.equal(i18n.translateText('交换主副字幕', 'en'), 'Swap main and secondary subtitles');
  assert.equal(i18n.translateText('主字幕 1', 'en'), 'Main subtitle 1');
  assert.equal(i18n.translateText('副字幕 1', 'en'), 'Secondary subtitle 1');
 assert.equal(
    i18n.translateText('已交换主副字幕：主轨 2 条，副轨 3 条', 'en'),
    'Swapped main and secondary subtitles: 2 main, 3 secondary',
  );
  assert.equal(
    i18n.translateText('已替换主字幕 1 的绑定，改为副字幕 2', 'en'),
    'Replaced the binding for main subtitle 1 with secondary subtitle 2',
  );
  assert.equal(i18n.translateText('保存工程', 'zh'), '保存工程');
});


test('translates adjacent adjustment and current-cue operation settings to English', () => {
  assert.equal(i18n.translateText('字幕时间调整', 'en'), 'Subtitle timing adjustment');
  assert.equal(i18n.translateText('联动调整相邻字幕', 'en'), 'Link adjacent subtitles');
  assert.equal(
    i18n.translateText('开启后，拖动或微调同轨相邻字幕时默认保持联动；按住 {alt} 临时解除。关闭后默认独立调整；按住 {alt} 临时联动', 'en'),
    'When enabled, dragging or fine-tuning adjacent cues on the same track links them by default; hold Alt to temporarily separate them. When disabled, they adjust independently by default; hold Alt to temporarily link them.',
  );
  assert.equal(
    i18n.translateText('开启后，按 Esc 会恢复当前字幕编辑前的文本；关闭后按 Esc 保留文本改动并退出编辑', 'en'),
    'When enabled, Esc restores the text from before editing; when disabled, Esc keeps text changes and exits editing.',
  );
  assert.equal(
    i18n.translateText('关闭后按 Esc 保留文本改动；开启后恢复编辑前的文本。', 'en'),
    'When disabled, Esc keeps text changes; when enabled, it restores the text from before editing.',
  );
});


test('translates timeline timebase settings to English', () => {
  assert.equal(i18n.translateText('时间基准', 'en'), 'Timebase');
  assert.equal(i18n.translateText('时间单位', 'en'), 'Time unit');
  assert.equal(i18n.translateText('毫秒', 'en'), 'Milliseconds');
  assert.equal(i18n.translateText('帧', 'en'), 'Frames');
  assert.equal(i18n.translateText('吸附到帧', 'en'), 'Snap to frame');
  assert.equal(i18n.translateText('时间码分隔符', 'en'), 'Timecode separator');
  assert.equal(
    i18n.translateText('仅帧模式生效；切换到帧模式后可启用。', 'en'),
    'Only active in frame mode; switch to frame mode to enable it.',
  );
  assert.equal(
    i18n.translateText('帧时间码示例：HH:MM:SS:FF；只替换秒与帧之间的分隔符。', 'en'),
    'Frame timecode example: HH:MM:SS:FF; only the separator between seconds and frames changes.',
  );
  assert.equal(
    i18n.translateText('字幕编辑使用的时间单位；切换为帧后，拖动、方向键和 A/D 微调都按帧执行', 'en'),
    'Time unit used for subtitle editing; after switching to frames, dragging, arrow keys, and A/D fine-tuning operate frame by frame',
  );
  assert.equal(
    i18n.translateText('帧率 FPS', 'en'),
    'Frame rate FPS',
  );
  assert.equal(
    i18n.translateText('帧模式下把波形鼠标指针吸附到最近的帧；毫秒模式下不生效', 'en'),
    'Snap the waveform pointer to the nearest frame in frame mode; inactive in millisecond mode',
  );
  assert.equal(
    i18n.translateText('帧时间码中秒与帧之间的分隔符；只使用一个非字母数字符号', 'en'),
    'Separator between seconds and frames in the frame timecode; use one non-alphanumeric symbol',
  );
});

test('translates speaker label separator settings to English', () => {
  assert.equal(i18n.translateText('分隔符', 'en'), 'Separator');
  assert.equal(i18n.translateText('字幕颜色', 'en'), 'Subtitle colors');
  assert.equal(i18n.translateText('说话人', 'en'), 'Speaker');
  assert.equal(i18n.translateText('颜色与说话人', 'en'), 'Colors and speakers');
  assert.equal(i18n.translateText('颜色对应说话人', 'en'), 'Map colors to speakers');
  assert.equal(i18n.translateText('预览显示说话人', 'en'), 'Show speakers in preview');
  assert.equal(
    i18n.translateText('用说话人作为后缀', 'en'),
    'Use speaker names as filename suffixes',
  );
  assert.equal(
    i18n.translateText('在导出的字幕开头加上说话人。只影响导出后的字幕，不会改动工程里的字幕文本。', 'en'),
    'Add the speaker name at the beginning of exported subtitles. This only affects exported subtitles and does not change the subtitle text in the project.',
  );
  assert.equal(i18n.translateText('颜色与说话人', 'en'), 'Colors and speakers');
  assert.equal(
    i18n.translateText('设置说话人名称与字幕内容之间的分隔符；默认「：」，也可以使用空格或英文引号', 'en'),
    'Set the separator between the speaker name and subtitle text; the default is “：”, and spaces or English quotation marks are also supported',
  );
  assert.equal(
    i18n.translateText('配置颜色对应的说话人名称；留空可隐藏该颜色的名称。分隔符默认「：」，支持空格和英文引号。仅影响预览，不改变字幕文本。', 'en'),
    'Configure the speaker name for each color; leave a name empty to hide it. The separator defaults to “：” and supports spaces or English quotation marks. Preview only, subtitle text is unchanged.',
  );
  assert.equal(i18n.translateText('移出颜色组', 'en'), 'Remove from color group');
  assert.equal(i18n.translateText('已移出颜色组', 'en'), 'Removed from color group');
});

test('translates OTIOZ export labels, mode hints and dynamic messages to English', () => {
  assert.equal(i18n.translateText('完整 SRT 字幕', 'en'), 'Full SRT subtitles');
  assert.equal(i18n.translateText('SRT（按颜色拆分）', 'en'), 'SRT (split by color)');
  assert.equal(i18n.translateText('ASS（带样式）', 'en'), 'ASS (styled)');
  assert.equal(i18n.translateText('副字幕 SRT', 'en'), 'Secondary subtitles SRT');
  assert.equal(i18n.translateText('表情包 OTIO', 'en'), 'Sticker OTIO');
  assert.equal(i18n.translateText('表情包 OTIOZ', 'en'), 'Sticker OTIOZ bundle');
  assert.equal(i18n.translateText('时间线 OTIO', 'en'), 'Timeline OTIO');
  assert.equal(i18n.translateText('时间线 OTIOZ', 'en'), 'Timeline OTIOZ bundle');
  assert.equal(i18n.translateText('OpenTimelineIO', 'en'), 'OpenTimelineIO');
  assert.equal(i18n.translateText('OpenTimeline', 'en'), 'OpenTimeline');
  assert.equal(i18n.translateText('OTIO', 'en'), 'OTIO');
  assert.equal(i18n.translateText('数据', 'en'), 'Data');
  assert.equal(i18n.translateText('数据文件', 'en'), 'Data files');
  assert.equal(i18n.translateText('表情包', 'en'), 'Stickers');
  assert.equal(i18n.translateText('彩蛋', 'en'), 'Easter eggs');
  assert.equal(i18n.translateText('动态图形', 'en'), 'Dynamic graphics');
  assert.equal(i18n.translateText('TXT 文本', 'en'), 'Plain text TXT');
  assert.equal(i18n.translateText('Resolve JSON', 'en'), 'Resolve JSON');
  assert.equal(i18n.translateText('下载表情包 OTIOZ 打包工程', 'en'), 'Download sticker OTIOZ bundle');
  assert.equal(i18n.translateText('表情包 OTIOZ', 'en'), 'Sticker OTIOZ bundle');
  assert.equal(i18n.translateText('下载表情包 OTIOZ 工程', 'en'), 'Download sticker OTIOZ project');
  const hint = '服务器打包模式不可用：请以 server-editor 打开并绑定工程文件后再导出 OTIOZ';
  assert.equal(
    i18n.translateText(hint, 'en'),
    'Server packaging is unavailable: open the project via server-editor and bind a project file before exporting OTIOZ',
  );
  assert.equal(
    i18n.translateText(`当前模式不可用：${hint}`, 'en'),
    'Unavailable in the current mode: Server packaging is unavailable: open the project via server-editor and bind a project file before exporting OTIOZ',
  );
  assert.equal(
    i18n.translateText('当前工程无法导出表情包 OTIOZ（需要以 server-editor 打开并绑定工程文件）', 'en'),
    'Cannot export sticker OTIOZ here (requires server-editor with a bound project file)',
  );
  assert.equal(i18n.translateText('正在生成表情包 OTIOZ 工程…', 'en'), 'Generating sticker OTIOZ bundle…');
  assert.equal(i18n.translateText('OTIOZ 已生成，图片已打包进 zip', 'en'), 'OTIOZ generated; images are packed into the zip');
  // zh 语言下返回原文
  assert.equal(i18n.translateText('表情包 OTIOZ', 'zh'), '表情包 OTIOZ');
});


test('translates Lottie dynamic-caption export labels and messages to English', () => {
  assert.equal(i18n.translateText('更多导出 ▾', 'en'), 'More exports ▾');
  assert.equal(i18n.translateText('更多导出', 'en'), 'More exports');
  assert.equal(i18n.translateText('Lottie 动态字幕', 'en'), 'Lottie dynamic captions');
  assert.equal(i18n.translateText('导出 .lottie', 'en'), 'Export .lottie');
  assert.equal(i18n.translateText('文字渲染', 'en'), 'Text rendering');
  assert.equal(i18n.translateText('去除间隙', 'en'), 'Remove gaps');
  assert.equal(
    i18n.translateText('勾选后将字幕和字词时间映射到去除静音空隙后的压缩时间线。', 'en'),
    'Map caption and word timing to the compressed timeline after removing silent gaps.',
  );
  assert.equal(i18n.translateText('文本模式（依赖系统字体）', 'en'), 'Text mode (requires a system font)');
  assert.equal(i18n.translateText('矢量模式（内置字形，文件更大）', 'en'), 'Vector mode (bundled glyphs, larger file)');
  assert.equal(i18n.translateText('正在生成动态字幕 .lottie…', 'en'), 'Generating dynamic-caption .lottie…');
  assert.equal(i18n.translateText('动态字幕 .lottie 已生成', 'en'), 'Dynamic-caption .lottie generated');
  assert.equal(i18n.translateText('OGraf 动态字幕', 'en'), 'OGraf dynamic captions');
  assert.equal(i18n.translateText('导出 .ograf.zip', 'en'), 'Export .ograf.zip');
  assert.equal(
    i18n.translateText('正在生成动态字幕 .ograf.zip…', 'en'),
    'Generating dynamic-caption .ograf.zip…',
  );
  assert.equal(
    i18n.translateText('动态字幕 .ograf.zip 已生成；请先解压', 'en'),
    'Dynamic-caption .ograf.zip generated; extract it first',
  );
});


test('builds expandable replacement rows with before and after text', () => {
  const result = helpers.buildReplacementPreview(
    [
      { text: '猫喜欢鱼' },
      { text: '狗喜欢骨头' },
    ],
    [0, 1],
    '喜欢',
    '不讨厌',
    { caseSensitive: true, useRegex: false },
  );
  assert.equal(result.matchCount, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(result.rows)), [
    { index: 0, before: '猫喜欢鱼', after: '猫不讨厌鱼', matchCount: 1 },
    { index: 1, before: '狗喜欢骨头', after: '狗不讨厌骨头', matchCount: 1 },
  ]);
});

test('batch replacement preview shares search replacement rules and preserves embedded line breaks', () => {
  const regex = helpers.buildReplacementPreview(
    [{ text: '猫-狗\n猫-鸟' }],
    [0],
    '(?<left>猫)-(?<right>狗|鸟)',
    '$<right>/$1',
    { caseSensitive: true, useRegex: true },
  );
  assert.equal(regex.matchCount, 2);
  assert.equal(regex.rows[0].after, '狗/猫\n鸟/猫');

  const literal = helpers.buildReplacementPreview(
    [{ text: 'a.b axb' }], [0], 'a.b', '$&', { caseSensitive: true, useRegex: false },
  );
  assert.equal(literal.rows[0].after, '$& axb');

  const invalid = helpers.buildReplacementPreview([{ text: 'abc' }], [0], '[', 'x', { useRegex: true });
  assert.match(invalid.error, /character class|unterminated|invalid/i);
});

test('applies common text processing operations in a stable order', () => {
  assert.equal(
    helpers.applyTextProcessing('  **hello**  ', {
      stripMarkdown: true, trim: true, capitalize: true,
      addPrefix: true, prefix: '[', addSuffix: true, suffix: ']',
    }),
    '[Hello]',
  );
  assert.equal(
    helpers.applyTextProcessing('  [hello](https://example.com)  ', {
      stripMarkdown: true, trim: true,
    }),
    'hello',
  );
  assert.equal(helpers.applyTextProcessing('中文', { capitalize: true }), '中文');
});

test('converts clear Chinese number expressions and preserves ambiguous language', () => {
  assert.equal(helpers.convertChineseNumbers('一百八十六'), ' 186 ');
  assert.equal(helpers.convertChineseNumbers('二〇二六'), ' 2026 ');
  assert.equal(helpers.convertChineseNumbers('二零二六'), ' 2026 ');
  assert.equal(helpers.convertChineseNumbers('负三点五'), ' -3.5 ');
  assert.equal(helpers.convertChineseNumbers('我有三只猫'), '我有 3 只猫');
  assert.equal(helpers.convertChineseNumbers('一百零八\n二十'), ' 108 \n 20 ');
  for (const ambiguous of ['一万一', '一百八', '十几', '三心二意', '百分之三十', '三分之一', '我看了一眼']) {
    assert.equal(helpers.convertChineseNumbers(ambiguous), ambiguous, ambiguous);
  }
});

test('applies number conversion before the shared wrapping operation', () => {
  assert.equal(helpers.applyTextProcessing('**一百八十六**', {
    stripMarkdown: true, trim: true, convertChineseNumbers: true,
    addWrapChars: true, wrapLeft: '[', wrapRight: ']',
  }), '[ 186 ]');
});

test('preserves approximate adjacent digits and repeated idioms without changing exact digit notation', () => {
  for (const text of [
    '等三两分钟', '来了两三个人', '再等一两天', '七八天以后', '八九不离十',
    '八九不离十，再算八九不离十', '大概四五十分钟', '三两分钟后再等三两分钟',
  ]) {
    assert.equal(helpers.convertChineseNumbers(text), text, text);
  }
  assert.equal(helpers.convertChineseNumbers('二〇二六年'), ' 2026 年');
  assert.equal(helpers.convertChineseNumbers('二十五分钟'), ' 25 分钟');
  assert.equal(helpers.convertChineseNumbers('零八号'), ' 08 号');
  assert.equal(helpers.convertChineseNumbers('一三八零零'), ' 13800 ');
});

test('spaces Chinese English boundaries without touching addresses or existing spaces', () => {
  const input = '用AI处理，已有 OK 空格；访问https://example.com/abc和www.example.com，邮件a@example.com。{\\i1}中文test';
  const expected = '用 AI 处理，已有 OK 空格；访问https://example.com/abc和www.example.com，邮件a@example.com。{\\i1}中文 test';
  const process = (text) => helpers.applyTextProcessing(text, { spaceChineseEnglish: { letters: true, numbers: false } });
  assert.equal(process(input), expected);
  assert.equal(process(expected), expected);
});

test('spacing options and punctuation width protect numeric expressions and line breaks', () => {
  const process = (text, options) => helpers.applyTextProcessing(text, options);
  const input = '用GPT-4处理3.14秒，时间12:30。\n访问https://example.com/a  好!';
  const spaced = '用 GPT-4 处理 3.14 秒，时间 12:30。\n访问https://example.com/a 好!';
  assert.equal(process(input, { spaceChineseEnglish: { letters: true, numbers: true }, collapseSpaces: true }), spaced);
  assert.equal(process('中文3个AI', { spaceChineseEnglish: { letters: false, numbers: true } }), '中文 3 个AI');
  assert.equal(process('价格3.14,时间12:30!访问https://example.com/a', { punctuationWidth: 'full' }), '价格3.14，时间12:30！访问https://example.com/a');
  assert.equal(process('价格３．１４，时间12：30！', { punctuationWidth: 'half' }), '价格３．１４,时间12：30!');
  const twice = process(spaced, { punctuationWidth: 'full' });
  assert.equal(process(twice, { punctuationWidth: 'full' }), twice);
});

test('width conversion keeps full-width punctuation inside URL paths and queries', () => {
  const half = (text) => helpers.applyTextProcessing(text, { punctuationWidth: 'half' });
  assert.equal(half('访问 https://example.com/甲，乙/字幕 结束！'), '访问 https://example.com/甲，乙/字幕 结束!');
  assert.equal(half('（www.example.com/甲（乙）/字幕?q=一：二）！'), '(www.example.com/甲（乙）/字幕?q=一：二)!');
  assert.equal(half('链接 example.com/甲，乙。'), '链接 example.com/甲，乙.');
  assert.equal(half('https://example.com，注意！'), 'https://example.com,注意!');
});

test('width conversion leaves the actual sentence shake shell intact', () => {
  const full = (text) => helpers.applyTextProcessing(text, { punctuationWidth: 'full' });
  assert.equal(full('!!你好!!!'), '!!你好！!!');
  assert.equal(full('>>!!你好!!!<<'), '>>!!你好！!!<<');
  assert.equal(full('!!你好!!!'), full(full('!!你好!!!')));
  assert.equal(full('你好!!!'), '你好！！！');
});

test('punctuation conversion preserves Chinese URL paths and shake markers', () => {
  const full = (text) => helpers.applyTextProcessing(text, { punctuationWidth: 'full' });
  assert.equal(full('访问(https://example.com/搜索?q=1)，结束!'), '访问（https://example.com/搜索?q=1），结束！');
  assert.equal(full('访问(example.com/搜索?q=1)!'), '访问（example.com/搜索?q=1）！');
  assert.equal(helpers.applyTextProcessing('访问（https://example.com/搜索?q=1）！', { punctuationWidth: 'half' }),
    '访问(https://example.com/搜索?q=1)!');
  assert.equal(full('!!你好,世界!你!!'), '!!你好，世界！你!!');
  const wrapped = helpers.applyTextProcessing('你好,世界', { addWrapChars: true, wrapPairs: [{ left: '!!', right: '!!' }] });
  assert.equal(full(wrapped), '!!你好，世界!!');
});

test('punctuation conversion distinguishes internal URL punctuation from surrounding prose', () => {
  const half = (text) => helpers.applyTextProcessing(text, { punctuationWidth: 'half' });
  assert.equal(half('访问 https://example.com/甲，乙/字幕 结束！'), '访问 https://example.com/甲，乙/字幕 结束!');
  assert.equal(half('（example.com/甲（乙），丙），结束！'), '(example.com/甲（乙），丙),结束!');
  assert.equal(half('请看“https://example.com/甲”，结束！'), '请看“https://example.com/甲”,结束!');
  assert.equal(half('请看「https://example.com」，结束！'), '请看「https://example.com」,结束!');
  assert.equal(helpers.applyTextProcessing('“https://example.com/a”,然后!', { punctuationWidth: 'full' }),
    '“https://example.com/a”，然后！');
  assert.equal(half('https://example.com/甲“乙，丙”/丁 结束！'), 'https://example.com/甲“乙，丙”/丁 结束!');
});

test('punctuation conversion respects explicit Markdown destinations and their delimiters', () => {
  const half = (text) => helpers.applyTextProcessing(text, { punctuationWidth: 'half' });
  const full = (text) => helpers.applyTextProcessing(text, { punctuationWidth: 'full' });
  assert.equal(half('[docs](https://example.com/惊喜！)。'), '[docs](https://example.com/惊喜！).');
  assert.equal(full('[docs!](https://example.com/a(b)!),好!'), '[docs！](https://example.com/a(b)!)，好！');
  assert.equal(full('[图!](https://example.com/a! (说明))!'), '[图！](https://example.com/a! (说明))！');
  assert.equal(half('[图](<https://example.com/甲，乙！>)！'), '[图](<https://example.com/甲，乙！>)!');
});

test('explicit links protect relative, mail, fragment and autolink targets without freezing the label', () => {
  const half = (text) => helpers.applyTextProcessing(text, { punctuationWidth: 'half' });
  const full = (text) => helpers.applyTextProcessing(text, { punctuationWidth: 'full' });
  assert.equal(half('<https://example.com/惊喜！>。'), '<https://example.com/惊喜！>.');
  assert.equal(half('[图！](./惊喜！)。'), '[图!](./惊喜！).');
  assert.equal(full('[docs](mailto:hi@example.com)!'), '[docs](mailto:hi@example.com)！');
  assert.equal(full('[docs](//example.com/doc!)!'), '[docs](//example.com/doc!)！');
  assert.equal(full('[go!](#part-1!) [link](../doc(a).md "title!")!'), '[go！](#part-1!) [link](../doc(a).md "title!")！');
  assert.equal(half('[图！](未完成！'), '[图!](未完成!');
  assert.equal(helpers.applyTextProcessing('[图A](./图A)和B', { spaceChineseEnglish: { letters: true } }),
    '[图 A](./图A)和 B');
});

test('only balanced unescaped Markdown labels protect link destinations from typography', () => {
  const half = (text) => helpers.applyTextProcessing(text, { punctuationWidth: 'half' });
  const full = (text) => helpers.applyTextProcessing(text, { punctuationWidth: 'full' });
  const cases = [
    ['匹配 ](失败！) 后继续。', '匹配 ](失败!) 后继续.'],
    [String.raw`匹配 \[字面](失败！) 后继续。`, String.raw`匹配 \[字面](失败!) 后继续.`],
    [String.raw`[字面\](失败！)。`, String.raw`[字面\](失败!).`],
    ['[已闭合] ](失败！)。', '[已闭合] ](失败!).'],
    ['[图](./失败！)。', '[图](./失败！).'],
    ['[外[内]](#失败！)。', '[外[内]](#失败！).'],
    [String.raw`[图\]例](./失败！)。`, String.raw`[图\]例](./失败！).`],
    [String.raw`\\[图](./失败！)。`, String.raw`\\[图](./失败！).`],
    ['<https://example.com/失败！>。', '<https://example.com/失败！>.'],
    ['[图](./a[b) ](失败！)。', '[图](./a[b) ](失败!).'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(half(input), expected, input);
    assert.equal(half(expected), expected, input);
  }
  assert.equal(full('匹配 ](失败!) 后继续.'), '匹配 ]（失败！） 后继续。');
  assert.equal(helpers.applyTextProcessing('匹配 ](失败A) 后继续', { spaceChineseEnglish: { letters: true } }),
    '匹配 ](失败 A) 后继续');
});

test('Markdown code-span brackets do not terminate or open link labels', () => {
  const half = (text) => helpers.applyTextProcessing(text, { punctuationWidth: 'half' });
  const full = (text) => helpers.applyTextProcessing(text, { punctuationWidth: 'full' });
  const hrefs = (text) => Array.from(marked.parseInline(text).matchAll(/<a href="([^"]*)"/gu), (match) => match[1]);
  const cases = [
    ['[键 `]`](./失败！)。', '[键 `]`](./失败！).'],
    ['[键 `[`](./失败！)。', '[键 `[`](./失败！).'],
    ['[键 ``] ` ``](./失败！)。', '[键 ``] ` ``](./失败！).'],
    ['[键 ````` ` [ ] `` ``` `````](./失败！)。', '[键 ````` ` [ ] `` ``` `````](./失败！).'],
    ['[键 `]\\`](./失败！)。', '[键 `]\\`](./失败！).'],
    ['[键 \\`](./失败！)。', '[键 \\`](./失败！).'],
    ['[键 \\``]`](./失败！)。', '[键 \\``]`](./失败！).'],
    ['[键 `` `](./失败！)。', '[键 `` `](./失败！).'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(half(input), expected, input);
    assert.equal(half(expected), expected, input);
    assert.deepEqual(hrefs(input), ['./%E5%A4%B1%E8%B4%A5%EF%BC%81'], input);
    assert.deepEqual(hrefs(half(input)), hrefs(input), input);
  }
  const additionalLinks = [
    ['[键 ``]``](<./图 A！>)。', '[键 ``]``](<./图 A！>).', './%E5%9B%BE%20A%EF%BC%81'],
    ['[键 `]`](mailto:邮箱！@example.com)。', '[键 `]`](mailto:邮箱！@example.com).', 'mailto:%E9%82%AE%E7%AE%B1%EF%BC%81@example.com'],
  ];
  for (const [input, expected, href] of additionalLinks) {
    assert.equal(half(input), expected, input);
    assert.equal(half(expected), expected, input);
    assert.deepEqual(hrefs(input), [href], input);
    assert.deepEqual(hrefs(half(input)), [href], input);
  }
  assert.equal(half('`[`匹配 ](失败！)。'), '`[`匹配 ](失败!).');
  assert.equal(half('匹配 `` ](失败！)。'), '匹配 `` ](失败!).');
  // A matched code span outside a label is visible text, not a link.
  assert.equal(half('`[假](失败！)`。'), '`[假](失败!)`.');
  assert.deepEqual(hrefs(half('`[假](失败！)`。')), []);
  assert.equal(full('[图! `]`](./失败!)!'), '[图！ `]`](./失败!)！');
  assert.equal(helpers.applyTextProcessing('[图A `]`](./图A)和B', { spaceChineseEnglish: { letters: true } }),
    '[图 A `]`](./图A)和 B');
});

test('an unmatched backtick run must not swallow a link on a later subtitle line', () => {
  const half = (text) => helpers.applyTextProcessing(text, { punctuationWidth: 'half' });
  const hrefs = (text) => Array.from(marked.parse(text).matchAll(/<a href="([^"]*)"/gu), (match) => match[1]);
  for (const input of [
    '`未闭\n\n[图](./失败！) `文字。',
    '[外 `未闭\n\n[图](./失败！) `尾。',
    '`未闭\n### [图](./失败！) `文字。',
    '`未闭\n- [图](./失败！) `文字。',
    '`未闭\r\n\r\n[图](./失败！) `文字。',
    '`a\n`[图](./失败！)`b\n`。',
  ]) {
    assert.equal(half(input), input.slice(0, -1) + '.', input);
    assert.deepEqual(hrefs(input), ['./%E5%A4%B1%E8%B4%A5%EF%BC%81'], input);
    assert.deepEqual(hrefs(half(input)), hrefs(input), input);
  }
});

test('a separate ASS override ends both URL host and path protection', () => {
  for (const address of ['https://example.com', 'https://example.com/甲，乙']) {
    const input = address + '{\\i1}中文test！';
    assert.equal(helpers.applyTextProcessing(input, { spaceChineseEnglish: { letters: true }, punctuationWidth: 'half' }),
      address + '{\\i1}中文 test!');
  }
});

test('full-width conversion changes the sentence body without dropping its shake effect', () => {
  const full = (text) => helpers.applyTextProcessing(text, { punctuationWidth: 'full' });
  for (const [input, expected] of [['!!你好!!!', '!!你好！!!'], ['++!!你好!!!++', '++!!你好！!!++']]) {
    assert.equal(full(input), expected);
    assert.equal(helpers.parseSentenceShakeMarkers(full(input)).shake, true);
    assert.equal(full(expected), expected);
  }
});

test('searches subtitle lines with literal and case-sensitive matching', () => {
  const insensitive = helpers.collectTextSearchMatches(['Moy moy', 'Moy'], 'moy');
  assert.equal(insensitive.error, null);
  assert.deepEqual(Array.from(insensitive.matches, ({ lineIndex, start, text }) => ({ lineIndex, start, text })), [
    { lineIndex: 0, start: 0, text: 'Moy' },
    { lineIndex: 0, start: 4, text: 'moy' },
    { lineIndex: 1, start: 0, text: 'Moy' },
  ]);
  assert.equal(helpers.collectTextSearchMatches(['a.b axb'], 'a.b').matches.length, 1);
  assert.equal(helpers.collectTextSearchMatches(['Moy moy'], 'moy', { caseSensitive: true }).matches.length, 1);
});

test('search reports invalid patterns and advances through zero-length regex matches', () => {
  const invalid = helpers.collectTextSearchMatches(['abc'], '[', { useRegex: true });
  assert.match(invalid.error, /character class|unterminated|invalid/i);
  const zeroLength = helpers.collectTextSearchMatches(['abc', ''], '^|$', { useRegex: true });
  assert.equal(zeroLength.error, null);
  assert.deepEqual(Array.from(zeroLength.matches, ({ lineIndex, start, end }) => ({ lineIndex, start, end })), [
    { lineIndex: 0, start: 0, end: 0 },
    { lineIndex: 0, start: 3, end: 3 },
    { lineIndex: 1, start: 0, end: 0 },
  ]);
});

test('regex replacements support captures while literal replacements stay literal', () => {
  const lines = ['猫-狗 猫-鸟'];
  const matches = helpers.collectTextSearchMatches(lines, '(?<left>猫)-(?<right>狗|鸟)', { useRegex: true }).matches;
  assert.deepEqual(Array.from(helpers.replaceTextSearchMatch(lines, matches[0], '$<right>/$1', { useRegex: true })), ['狗/猫 猫-鸟']);
  assert.deepEqual(Array.from(helpers.replaceAllTextSearchMatches(lines, matches, '$2-$1', { useRegex: true })), ['狗-猫 鸟-猫']);
  const literal = helpers.collectTextSearchMatches(['a'], 'a').matches[0];
  assert.deepEqual(Array.from(helpers.replaceTextSearchMatch(['a'], literal, '$1')), ['$1']);
});

test('shared regex substitution agrees with native replacement for numbered and named capture references', () => {
  const cases = [
    { text: '猫', pattern: '(猫)' },
    { text: '猫', pattern: '(猫)(狗)?' },
    { text: '猫', pattern: '(?<animal>猫)' },
    { text: '猫', pattern: '(?<toString>猫)' },
    { text: 'abcdefghij', pattern: '(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)' },
  ];
  const templates = ['$01', '$09', '$00', '$0', '$1', '$10', '$12', '$99', '$001',
    '$<animal>', '$<missing>', '$<toString>', '$<constructor>', '$<>', '$$', '$&', "$`-$'", '$1$01'];
  for (const { text, pattern } of cases) {
    const matches = helpers.collectTextSearchMatches([text], pattern, { useRegex: true }).matches;
    for (const replacement of templates) {
      const expected = text.replace(new RegExp(pattern, 'giu'), replacement);
      const actual = helpers.replaceAllTextSearchMatches([text], matches, replacement, { useRegex: true });
      assert.equal(actual[0], expected, `${pattern} / ${replacement}`);
    }
  }
});

test('previews text processing only for the selected subtitle indexes', () => {
  const result = helpers.buildTextProcessingPreview(
    [{ text: ' first ' }, { text: '**second**' }, { text: 'third' }],
    [2, 1, 1],
    { trim: true, stripMarkdown: true },
  );
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    targetCount: 2,
    changedCount: 1,
    unchangedCount: 1,
    rows: [
      { index: 1, before: '**second**', after: 'second', changed: true },
      { index: 2, before: 'third', after: 'third', changed: false },
    ],
  });
});

test('reports equal-length text edits as fully reusable word timings', () => {
  const source = [{
    id: 'cue-1', start: 0, end: 1000, text: '就是这颗',
    items: [
      { start: 0, end: 400, text: '就是' },
      { start: 400, end: 1000, text: '这颗' },
    ],
  }];
  const report = helpers.buildTimedTextEditReport(source, ['就是那颗']);
  assert.deepEqual(JSON.parse(JSON.stringify(report.stats)), {
    totalSegments: 1,
    changedSegments: 1,
    unchangedSegments: 0,
    beforeCharacters: 4,
    afterCharacters: 4,
    addedCharacters: 1,
    removedCharacters: 1,
    fullMappedCues: 1,
    partialMappedCues: 0,
    lostMappedCues: 0,
    unavailableMappedCues: 0,
    boundaryMappedCues: 0,
    boundaryMoves: 0,
    timingChangedCues: 0,
    preservedItems: 2,
    affectedItems: 0,
  });
  const applied = helpers.applyTimedTextEdit(source, ['就是那颗']);
  assert.deepEqual(JSON.parse(JSON.stringify(applied[0].items)), [
    { start: 0, end: 400, text: '就是' },
    { start: 400, end: 1000, text: '那颗' },
  ]);
});

test('keeps unaffected item timings and reports partial mapping for inserted text', () => {
  const source = [{
    id: 'cue-1', start: 0, end: 1000, text: 'abc',
    items: [
      { start: 0, end: 300, text: 'a' },
      { start: 300, end: 600, text: 'b' },
      { start: 600, end: 1000, text: 'c' },
    ],
  }];
  const report = helpers.buildTimedTextEditReport(source, ['abXc']);
  assert.equal(report.rows[0].mappingStatus, 'partial');
  assert.equal(report.stats.preservedItems, 3);
  const applied = helpers.applyTimedTextEdit(source, ['abXc']);
  assert.deepEqual(JSON.parse(JSON.stringify(applied[0].items)), [
    { start: 0, end: 300, text: 'a' },
    { start: 300, end: 600, text: 'bX' },
    { start: 600, end: 1000, text: 'c' },
  ]);
});

test('keeps item timings when a short typo fix inserts text before the next item', () => {
  const source = [{
    id: 'cue-1', start: 0, end: 1000, text: '我们和黑白调E3人体',
    items: [
      { start: 0, end: 600, text: '我们和黑白调' },
      { start: 600, end: 1000, text: 'E3人体' },
    ],
  }];
  const report = helpers.buildTimedTextEditReport(source, ['我们和黑白调的E3人体']);
  assert.equal(report.rows[0].mappingStatus, 'partial');
  const applied = helpers.applyTimedTextEdit(source, ['我们和黑白调的E3人体']);
  assert.deepEqual(JSON.parse(JSON.stringify(applied[0].items)), [
    { start: 0, end: 600, text: '我们和黑白调的' },
    { start: 600, end: 1000, text: 'E3人体' },
  ]);
});

test('removes a deleted fully timed word without discarding the other items', () => {
  const source = [{
    id: 'cue-1', start: 0, end: 1000, text: '甲卫星乙',
    items: [
      { start: 0, end: 300, text: '甲' },
      { start: 300, end: 700, text: '卫星' },
      { start: 700, end: 1000, text: '乙' },
    ],
  }];
  const report = helpers.buildTimedTextEditReport(source, ['甲乙']);
  assert.equal(report.rows[0].mappingStatus, 'partial');
  const applied = helpers.applyTimedTextEdit(source, ['甲乙']);
  assert.deepEqual(JSON.parse(JSON.stringify(applied[0].items)), [
    { start: 0, end: 300, text: '甲' },
    { start: 700, end: 1000, text: '乙' },
  ]);
});

test('transfers a boundary item when text is cut from one cue and pasted to the next', () => {
  const source = [
    {
      id: 'cue-1', start: 0, end: 600, text: '甲卫星',
      items: [
        { start: 0, end: 300, text: '甲' },
        { start: 300, end: 600, text: '卫星' },
      ],
    },
    { id: 'cue-2', start: 700, end: 1000, text: '乙', items: [{ start: 700, end: 1000, text: '乙' }] },
  ];
  const report = helpers.buildTimedTextEditReport(source, ['甲', '卫星乙']);
  assert.equal(report.rows[0].mappingStatus, 'boundary');
  assert.equal(report.rows[1].mappingStatus, 'boundary');
  const applied = helpers.applyTimedTextEdit(source, ['甲', '卫星乙']);
  assert.deepEqual(JSON.parse(JSON.stringify(applied.map((segment) => ({
    text: segment.text,
    start: segment.start,
    end: segment.end,
    items: segment.items,
  })))), [
    { text: '甲', start: 0, end: 300, items: [{ start: 0, end: 300, text: '甲' }] },
    {
      text: '卫星乙', start: 300, end: 1000,
      items: [
        { start: 300, end: 600, text: '卫星' },
        { start: 700, end: 1000, text: '乙' },
      ],
    },
  ]);
});

test('keeps each item timing when text processing adds surrounding text', () => {
  const source = [{
    id: 'cue-1', start: 0, end: 1000, text: 'hello world!',
    items: [
      { start: 0, end: 300, text: 'hello' },
      { start: 300, end: 700, text: ' world' },
      { start: 700, end: 1000, text: '!' },
    ],
  }];
  const report = helpers.buildTimedTextEditReport(source, [' hello world! ']);
  assert.equal(report.rows[0].mappingStatus, 'partial');
  const applied = helpers.applyTimedTextEdit(source, [' hello world! ']);
  assert.deepEqual(JSON.parse(JSON.stringify(applied[0].items)), [
    { start: 0, end: 300, text: ' hello' },
    { start: 300, end: 700, text: ' world' },
    { start: 700, end: 1000, text: '! ' },
  ]);
});

test('keeps item timing when trimming whitespace from the item text', () => {
  const source = [{
    id: 'cue-1', start: 0, end: 1000, text: '  hello world!  ',
    items: [
      { start: 0, end: 300, text: '  hello' },
      { start: 300, end: 1000, text: ' world!  ' },
    ],
  }];
  const report = helpers.buildTimedTextEditReport(source, ['hello world!']);
  assert.equal(report.rows[0].mappingStatus, 'partial');
  const applied = helpers.applyTimedTextEdit(source, ['hello world!']);
  assert.deepEqual(JSON.parse(JSON.stringify(applied[0].items)), [
    { start: 0, end: 300, text: 'hello' },
    { start: 300, end: 1000, text: ' world!' },
  ]);
});

test('drops word timings when a text edit has no reliable anchor', () => {
  const source = [{
    id: 'cue-1', start: 0, end: 1000, text: 'abc',
    items: [{ start: 0, end: 1000, text: 'abc' }],
  }];
  const report = helpers.buildTimedTextEditReport(source, ['xyz']);
  assert.equal(report.rows[0].mappingStatus, 'full');
  // 等长改字仍是安全的单 item 错别字修正，即使没有相同字符锚点。
  const changedLength = helpers.buildTimedTextEditReport(source, ['xy']).rows[0];
  assert.equal(changedLength.mappingStatus, 'lost');
  const applied = helpers.applyTimedTextEdit(source, ['xy']);
  assert.equal('items' in applied[0], false);
});

test('transfers boundary word timings and updates adjacent cue ranges for moved text', () => {
  const source = [
    {
      id: 'cue-1', start: 0, end: 1000, text: '我想要在今天拍',
      items: [
        { start: 0, end: 300, text: '我想要' },
        { start: 300, end: 800, text: '在今天拍' },
      ],
    },
    {
      id: 'cue-2', start: 1100, end: 2200, text: '一张珠穆拉玛峰给',
      items: [
        { start: 1100, end: 1250, text: '一张' },
        { start: 1250, end: 1900, text: '珠穆拉玛峰' },
        { start: 1900, end: 2200, text: '给' },
      ],
    },
    {
      id: 'cue-3', start: 2300, end: 3200, text: '我的同事探探路',
      items: [{ start: 2300, end: 3200, text: '我的同事探探路' }],
    },
  ];
  const draftTexts = ['我想要在今天拍一张', '珠穆拉玛峰', '给我的同事探探路'];
  const plan = helpers.buildTimedTextBoundaryPlan(source, draftTexts);
  assert.deepEqual(JSON.parse(JSON.stringify(plan.transfers)), [
    {
      type: 'prefix-to-previous', sourceIndex: 1, targetIndex: 0, movedText: '一张', movedItemCount: 1,
    },
    {
      type: 'suffix-to-next', sourceIndex: 1, targetIndex: 2, movedText: '给', movedItemCount: 1,
    },
  ]);
  const report = helpers.buildTimedTextEditReport(source, draftTexts);
  assert.equal(report.stats.boundaryMoves, 2);
  assert.equal(report.stats.boundaryMappedCues, 3);
  assert.equal(report.stats.timingChangedCues, 3);
  assert.ok(report.rows.every((row) => row.mappingStatus === 'boundary'));

  const applied = helpers.applyTimedTextEdit(source, draftTexts);
  assert.deepEqual(JSON.parse(JSON.stringify(applied.map((segment) => ({
    text: segment.text,
    start: segment.start,
    end: segment.end,
    items: segment.items,
  })))), [
    {
      text: '我想要在今天拍一张', start: 0, end: 1250,
      items: [
        { start: 0, end: 300, text: '我想要' },
        { start: 300, end: 800, text: '在今天拍' },
        { start: 1100, end: 1250, text: '一张' },
      ],
    },
    {
      text: '珠穆拉玛峰', start: 1250, end: 1900,
      items: [{ start: 1250, end: 1900, text: '珠穆拉玛峰' }],
    },
    {
      text: '给我的同事探探路', start: 1900, end: 3200,
      items: [
        { start: 1900, end: 2200, text: '给' },
        { start: 2300, end: 3200, text: '我的同事探探路' },
      ],
    },
  ]);
  assert.equal(source[0].end, 1000);
  assert.equal(source[1].text, '一张珠穆拉玛峰给');
});

test('splits an item at a moved text boundary before transferring its timing', () => {
  const source = [
    {
      id: 'cue-1', start: 0, end: 1000, text: '然后不是就可以拍',
      items: [
        { start: 0, end: 500, text: '然后不是就' },
        { start: 500, end: 1000, text: '可以拍' },
      ],
    },
    {
      id: 'cue-2', start: 1100, end: 2200, text: '那实际上卫星摄影',
      items: [{ start: 1100, end: 2200, text: '那实际上卫星摄影' }],
    },
  ];
  const draftTexts = ['然后不是', '就可以拍那实际上卫星摄影'];
  const report = helpers.buildTimedTextEditReport(source, draftTexts);
  assert.equal(report.stats.boundaryMoves, 1);
  assert.equal(report.stats.lostMappedCues, 0);
  assert.ok(report.rows.every((row) => row.mappingStatus === 'boundary'));
  const applied = helpers.applyTimedTextEdit(source, draftTexts);
  assert.deepEqual(JSON.parse(JSON.stringify(applied.map((segment) => ({
    text: segment.text,
    start: segment.start,
    end: segment.end,
    itemText: segment.items.map((item) => item.text),
  })))), [
    { text: '然后不是', start: 0, end: 400, itemText: ['然后不是'] },
    {
      text: '就可以拍那实际上卫星摄影', start: 400, end: 2200,
      itemText: ['就', '可以拍', '那实际上卫星摄影'],
    },
  ]);
});

test('transfers a whole subtitle cue and removes the emptied row', () => {
  const source = [
    {
      id: 'cue-1', start: 0, end: 1000, text: '卫星在我们',
      items: [{ start: 0, end: 1000, text: '卫星在我们' }],
    },
    {
      id: 'cue-2', start: 1100, end: 2000, text: '频道上',
      items: [{ start: 1100, end: 2000, text: '频道上' }],
    },
  ];
  const draftTexts = ['卫星在我们频道上', ''];
  const report = helpers.buildTimedTextEditReport(source, draftTexts);
  assert.equal(report.stats.boundaryMoves, 1);
  assert.equal(report.stats.lostMappedCues, 0);
  assert.ok(report.rows.every((row) => row.mappingStatus === 'boundary'));
  const applied = helpers.applyTimedTextEdit(source, draftTexts);
  assert.deepEqual(JSON.parse(JSON.stringify(applied)), [
    {
      id: 'cue-1', start: 0, end: 2000, text: '卫星在我们频道上',
      items: [
        { start: 0, end: 1000, text: '卫星在我们' },
        { start: 1100, end: 2000, text: '频道上' },
      ],
    },
  ]);
});

test('marks an emptied whole moved cue as deleted and keeps receiving rows aligned', () => {
  const source = [
    {
      id: 'cue-1', start: 0, end: 1000, text: '前句',
      items: [{ start: 0, end: 1000, text: '前句' }],
    },
    {
      id: 'cue-2', start: 1200, end: 2000, text: '整句',
      items: [{ start: 1200, end: 2000, text: '整句' }],
    },
    {
      id: 'cue-3', start: 2200, end: 3000, text: '后句',
      items: [{ start: 2200, end: 3000, text: '后句' }],
    },
  ];
  const report = helpers.buildTimedTextEditReport(source, ['前句整句', '', '后句']);
  assert.equal(report.valid, true);
  assert.equal(report.rows[1].deleted, true);
  assert.equal(report.rows[1].itemCoverage, 0);
  assert.equal(report.rows[1].itemReuse, 0);
  assert.equal(report.rows[0].itemCoverage, 100);
  assert.equal(report.rows[0].itemReuse, 50);
  assert.deepEqual(JSON.parse(JSON.stringify(report.rows.map((row) => [
    row.index, row.after, row.deleted,
  ]))), [[0, '前句整句', false], [1, '', true], [2, '后句', false]]);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.applyTimedTextEdit(
    source,
    ['前句整句', '', '后句'],
  ).map((segment) => segment.text))), ['前句整句', '后句']);
});

test('removes a cleared subtitle row and its now-invalid word timings', () => {
  const source = [{
    id: 'cue-1', start: 100, end: 900, text: 'abc',
    items: [{ start: 100, end: 900, text: 'abc' }],
  }];
  const applied = helpers.applyTimedTextEdit(source, ['']);
  assert.deepEqual(JSON.parse(JSON.stringify(applied)), []);
  assert.equal(source[0].text, 'abc');
});

test('splits a subtitle from overall text and redistributes word timings', () => {
  const source = [{
    id: 'cue-1', start: 0, end: 1000, text: '就是这颗',
    items: [
      { start: 0, end: 400, text: '就是' },
      { start: 400, end: 1000, text: '这颗' },
    ],
  }];
  const plan = helpers.buildTimedTextStructurePlan(source, ['就是', '这颗']);
  assert.equal(plan.valid, true);
  assert.equal(plan.type, 'split');
  const report = helpers.buildTimedTextEditReport(source, ['就是', '这颗']);
  assert.equal(report.valid, true);
  assert.equal(report.stats.structureMappedCues, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(report.outputRows.map((row) => ({ before: row.before, after: row.after })))), [
    { before: '就是这颗', after: '就是' },
    { before: '就是这颗', after: '这颗' },
  ]);
  const applied = helpers.applyTimedTextEdit(source, ['就是', '这颗']);
  assert.deepEqual(JSON.parse(JSON.stringify(applied.map((segment) => ({
    text: segment.text,
    start: segment.start,
    end: segment.end,
    items: segment.items,
  })))), [
    { text: '就是', start: 0, end: 400, items: [{ start: 0, end: 400, text: '就是' }] },
    { text: '这颗', start: 400, end: 1000, items: [{ start: 400, end: 1000, text: '这颗' }] },
  ]);
});

test('marks only changed outputs dirty after splitting the middle subtitle lines', () => {
  const source = [
    { id: 'cue-1', start: 0, end: 1000, text: '一' },
    { id: 'cue-2', start: 1100, end: 2100, text: '二三' },
    { id: 'cue-3', start: 2200, end: 3200, text: '四五六' },
    { id: 'cue-4', start: 3300, end: 4300, text: '七' },
  ];
  const draft = ['一', '二', '三', '四', '五', '六', '七'];
  const report = helpers.buildTimedTextEditReport(source, draft);
  assert.equal(report.valid, true);
  assert.equal(report.structure.valid, true);
  const next = helpers.applyTimedTextEdit(source, draft);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.timedTextEditDirtyFlags(source, next, report))), [
    false, true, true, true, true, true, false,
  ]);
});

test('splits inside an item by proportionally dividing its time range', () => {
  const source = [{
    id: 'cue-1', start: 0, end: 1000, text: '就是这颗',
    items: [{ start: 0, end: 1000, text: '就是这颗' }],
  }];
  const applied = helpers.applyTimedTextEdit(source, ['就是', '这颗']);
  assert.deepEqual(JSON.parse(JSON.stringify(applied.map((segment) => ({
    text: segment.text,
    start: segment.start,
    end: segment.end,
    items: segment.items,
  })))), [
    { text: '就是', start: 0, end: 500, items: [{ start: 0, end: 500, text: '就是' }] },
    { text: '这颗', start: 500, end: 1000, items: [{ start: 500, end: 1000, text: '这颗' }] },
  ]);
});

test('keeps original timings when punctuation, emoji, or kaomoji are appended', () => {
  const source = [{
    id: 'cue-1', start: 0, end: 1200, text: '这真的没法比',
    items: [
      { start: 0, end: 600, text: '这真的没' },
      { start: 600, end: 1200, text: '法比' },
    ],
  }];
  const draft = ['这真的没法比！🙂（╥﹏╥）'];
  const report = helpers.buildTimedTextEditReport(source, draft);
  assert.equal(report.rows[0].mappingStatus, 'partial');
  assert.equal(report.rows[0].itemCoverage, 100);
  assert.equal(report.rows[0].itemReuse, 100);
  const applied = helpers.applyTimedTextEdit(source, draft);
  assert.deepEqual(JSON.parse(JSON.stringify(applied[0])), {
    id: 'cue-1', start: 0, end: 1200, text: '这真的没法比！🙂（╥﹏╥）',
    items: [
      { start: 0, end: 600, text: '这真的没' },
      { start: 600, end: 1200, text: '法比！🙂（╥﹏╥）' },
    ],
  });
});

test('keeps unchanged cues clean when a neutral symbol is added to one cue', () => {
  const source = [
    { id: 'cue-1', start: 0, end: 1000, text: '第一句', items: [{ start: 0, end: 1000, text: '第一句' }] },
    { id: 'cue-2', start: 1100, end: 2100, text: '第二句', items: [{ start: 1100, end: 2100, text: '第二句' }] },
  ];
  const draft = ['第一句！', '第二句'];
  const report = helpers.buildTimedTextEditReport(source, draft);
  const next = helpers.applyTimedTextEdit(source, draft);

  assert.deepEqual(helpers.timedTextEditDirtyFlags(source, next, report), [true, false]);
});

test('does not fall back to estimated timing when a structural split adds emoji', () => {
  const source = [{
    id: 'cue-1', start: 0, end: 1000, text: '就是这颗',
    items: [
      { start: 0, end: 400, text: '就是' },
      { start: 400, end: 1000, text: '这颗' },
    ],
  }];
  const draft = ['就是🙂', '这颗'];
  const report = helpers.buildTimedTextEditReport(source, draft);
  assert.equal(report.valid, true);
  assert.equal(report.structure.valid, true);
  assert.equal(report.stats.estimatedTimingCues, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(report.previewSegments.map((segment) => ({
    text: segment.text,
    start: segment.start,
    end: segment.end,
    items: segment.items,
  })))), [
    {
      text: '就是🙂', start: 0, end: 400,
      items: [
        { start: 0, end: 400, text: '就是🙂' },
      ],
    },
    { text: '这颗', start: 400, end: 1000, items: [{ start: 400, end: 1000, text: '这颗' }] },
  ]);
});

test('keeps later cues aligned when whitespace at a split boundary is removed', () => {
  const timedCue = (id, text, start) => ({
    id,
    start,
    end: start + Array.from(text).length * 100,
    text,
    items: Array.from(text).map((character, index) => ({
      start: start + index * 100,
      end: start + (index + 1) * 100,
      text: character,
    })),
  });
  const source = [
    timedCue('cue-1', '前句', 0),
    timedCue('cue-2', '非常贵了  对吧?', 300),
    timedCue('cue-3', '但是到了太空成像领域', 1300),
  ];
  const draft = ['前句', '非常贵了', '对吧?', '但是到了太空成像领域'];
  const report = helpers.buildTimedTextEditReport(source, draft);
  assert.equal(report.valid, true);
  assert.equal(report.structure.valid, true);
  assert.deepEqual(JSON.parse(JSON.stringify(report.outputRows.map((row) => row.after))), draft);
  assert.deepEqual(
    JSON.parse(JSON.stringify(report.previewSegments.map((segment) => [segment.text, segment.start, segment.end]))),
    [
      ['前句', 0, 200],
      ['非常贵了', 300, 700],
      ['对吧?', 900, 1200],
      ['但是到了太空成像领域', 1300, 2300],
    ],
  );
  assert.equal(report.outputRows[3].before, '但是到了太空成像领域');
  assert.equal(report.outputRows[3].mappingStatus, 'full');
});

// 真实工程里 Qwen 本地 ASR 的词标签自带前后空格，items 拼接会出现与
// segment.text 不同的空白漂移（「 lucide 」+「 icon」拼出双空格）；
// 严格布局失败会让拆句全部退化为估算。宽容布局应把 items 重新切齐到
// 真实文字上，拆句后仍复用真实字词时间码。
test('reuses word timings when splitting a cue whose item texts drift in whitespace', () => {
  const source = [{
    id: 'cue-1', start: 37560, end: 40060, text: ' lucide icon for example',
    items: [
      { text: ' lucide ', start: 37680, end: 38160 },
      { text: ' icon', start: 38240, end: 38640 },
      { text: ' for', start: 38960, end: 39040 },
      { text: ' example', start: 39040, end: 40000 },
    ],
  }];
  const expectations = [
    { draft: [' lucide icon', ' for example'], ranges: [[37560, 38640], [38960, 40060]], itemStarts: [[37680, 38240], [38960, 39040]] },
    { draft: ['lucide icon', 'for example'], ranges: [[37740, 38640], [38980, 40060]], itemStarts: [[37740, 38240], [38980, 39040]] },
  ];
  for (const { draft, ranges, itemStarts } of expectations) {
    const report = helpers.buildTimedTextEditReport(source, draft);
    assert.equal(report.valid, true);
    assert.equal(report.stats.estimatedTimingCues, 0, JSON.stringify(draft));
    assert.deepEqual(
      JSON.parse(JSON.stringify(report.previewSegments.map((segment) => [segment.start, segment.end]))),
      ranges,
    );
    assert.deepEqual(
      JSON.parse(JSON.stringify(report.previewSegments.map((segment) => segment.items.map((item) => item.start)))),
      itemStarts,
    );
    const applied = helpers.applyTimedTextEdit(source, draft);
    assert.equal(applied.length, 2);
    applied.forEach((segment) => {
      assert.ok(Array.isArray(segment.items) && segment.items.length >= 2, segment.text);
      assert.equal(segment.items.at(-1).end <= segment.end, true);
      assert.equal(segment.items[0].start >= segment.start, true);
    });
  }
});

test('reuses word timings when item texts miss the space between words', () => {
  const source = [{
    id: 'cue-1', start: 60920, end: 62540, text: ' as the decoration you set',
    items: [
      { text: ' as', start: 61040, end: 61280 },
      { text: ' the', start: 61280, end: 61440 },
      { text: ' decoration', start: 61520, end: 62080 },
      { text: ' you', start: 62080, end: 62160 },
      { text: 'set', start: 62240, end: 62480 },
    ],
  }];
  const report = helpers.buildTimedTextEditReport(source, [' as the decoration', ' you set']);
  assert.equal(report.stats.estimatedTimingCues, 0);
  assert.deepEqual(
    JSON.parse(JSON.stringify(report.previewSegments.map((segment) => [segment.text, segment.start, segment.end]))),
    [[' as the decoration', 60920, 62080], [' you set', 62080, 62540]],
  );
  // 逐条改写（非结构编辑）也不再因布局失败丢掉整组字词码。
  const edited = helpers.buildTimedTextEditReport(source, [' as the decoration you set!']);
  assert.equal(edited.rows[0].mappingStatus, 'partial');
  assert.ok(edited.rows[0].items?.length >= 4);
  assert.equal(edited.rows[0].items.at(-1).text, ' set!');
});

test('reuses word timings when item texts carry extra punctuation or the text has extra words', () => {
  // items 拼接多一个尾逗号。
  const comma = [{
    id: 'cue-1', start: 0, end: 1000, text: ' source code mode',
    items: [
      { text: ' source', start: 0, end: 400 },
      { text: ' code', start: 400, end: 700 },
      { text: ' mode,', start: 700, end: 1000 },
    ],
  }];
  const commaReport = helpers.buildTimedTextEditReport(comma, [' source code', ' mode']);
  assert.equal(commaReport.stats.estimatedTimingCues, 0);
  assert.deepEqual(
    JSON.parse(JSON.stringify(commaReport.previewSegments.map((segment) => [segment.start, segment.end]))),
    [[0, 700], [700, 1000]],
  );
  // 文字里多出 items 没有的插入词（AI 整理补写的括号注记）。
  const extra = [{
    id: 'cue-1', start: 0, end: 1000, text: ' will (be) rendered',
    items: [
      { text: ' will', start: 0, end: 300 },
      { text: ' rendered', start: 400, end: 1000 },
    ],
  }];
  const extraReport = helpers.buildTimedTextEditReport(extra, [' will', ' (be) rendered']);
  assert.equal(extraReport.stats.estimatedTimingCues, 0);
  assert.deepEqual(
    JSON.parse(JSON.stringify(extraReport.previewSegments.map((segment) => [segment.start, segment.end]))),
    [[0, 300], [400, 1000]],
  );
});

test('keeps estimated timing when drifted items are too different from the text', () => {
  const source = [{
    id: 'cue-1', start: 0, end: 1000, text: '就是这颗',
    items: [
      { text: '甲乙丙', start: 0, end: 500 },
      { text: '丁丁丁', start: 500, end: 1000 },
    ],
  }];
  const report = helpers.buildTimedTextEditReport(source, ['就是', '这颗']);
  assert.equal(report.valid, true);
  assert.equal(report.stats.estimatedTimingCues, 2);
  assert.equal(report.previewSegments[0].items, undefined);
});

test('does not let a deleted word fragment lend its times to a surviving word', () => {
  // Greptile P1 场景：文字删掉了 items 里的 bar，残骸 ba 只能拼凑匹配。
  // 宽容布局应整组放弃（诚实估算），而不是让 baz 继承 bar 的时间。
  const source = [{
    id: 'cue-1', start: 0, end: 1100, text: 'foo baz',
    items: [
      { text: 'foo ', start: 0, end: 300 },
      { text: 'bar ', start: 400, end: 700 },
      { text: 'baz', start: 800, end: 1100 },
    ],
  }];
  const report = helpers.buildTimedTextEditReport(source, ['foo', 'baz']);
  assert.equal(report.valid, true);
  assert.equal(report.stats.estimatedTimingCues, 2);
  assert.equal(report.previewSegments[0].items, undefined);
  assert.equal(report.previewSegments[1].items, undefined);
  // 估算按字符比例插值：baz 从 4/7 处开始，而不是被删词 bar 的 400ms。
  assert.deepEqual(
    JSON.parse(JSON.stringify(report.previewSegments.map((segment) => [segment.start, segment.end]))),
    [[0, 471], [629, 1100]],
  );
  // 整段改写（非结构编辑）同样不伪造：无法可靠映射就清掉字词码。
  const edited = helpers.buildTimedTextEditReport(source, ['foo baz!']);
  assert.equal(edited.rows[0].mappingStatus, 'lost');
});

test('keeps real items for the anchored line when a rewritten line forces anchor mode', () => {
  const source = [{
    id: 'cue-1', start: 0, end: 1900, text: "it's  automatically",
    items: [
      { text: " it's", start: 0, end: 800 },
      { text: ' automatically', start: 900, end: 1900 },
    ],
  }];
  // 等长改写走错别字修正路径，保留原 item 时间；未改行经锚点 + 漂移回退复用真实时间。
  const typo = helpers.buildTimedTextEditReport(source, ["it'z", 'automatically']);
  assert.equal(typo.structure.mode, 'anchor');
  assert.equal(typo.stats.estimatedTimingCues, 0);
  assert.deepEqual(
    JSON.parse(JSON.stringify(typo.previewSegments.map((segment) => segment.items.map((item) => [item.text, item.start, item.end])))),
    [[["it'z", 0, 800]], [['automatically', 900, 1900]]],
  );
  // 非等长改写拿不到可靠映射：改写行估算，未改行仍复用真实字词时间码。
  const rewritten = helpers.buildTimedTextEditReport(source, ["it'zz", 'automatically']);
  assert.equal(rewritten.structure.mode, 'anchor');
  assert.equal(rewritten.stats.estimatedTimingCues, 1);
  assert.equal(rewritten.previewSegments[0].items, undefined);
  assert.deepEqual(
    JSON.parse(JSON.stringify(rewritten.previewSegments[1].items.map((item) => [item.text, item.start, item.end]))),
    [['automatically', 900, 1900]],
  );
  const exact = helpers.buildTimedTextEditReport(source, ["it's", 'automatically']);
  assert.equal(exact.structure.mode, 'exact');
  assert.equal(exact.stats.estimatedTimingCues, 0);
  assert.deepEqual(
    JSON.parse(JSON.stringify(exact.previewSegments.map((segment) => segment.items.map((item) => [item.text, item.end])))),
    [[["it's", 800]], [['automatically', 1900]]],
  );
});

test('merges and deletes complete subtitle lines while keeping remaining timings', () => {
  const source = [
    { id: 'cue-1', start: 0, end: 400, text: '就是', items: [{ start: 0, end: 400, text: '就是' }] },
    { id: 'cue-2', start: 400, end: 1000, text: '这颗', items: [{ start: 400, end: 1000, text: '这颗' }] },
    { id: 'cue-3', start: 1100, end: 1400, text: '呀', items: [{ start: 1100, end: 1400, text: '呀' }] },
  ];
  const merged = helpers.applyTimedTextEdit(source, ['就是这颗', '呀']);
  assert.deepEqual(JSON.parse(JSON.stringify(merged.map((segment) => [segment.text, segment.start, segment.end]))), [
    ['就是这颗', 0, 1000], ['呀', 1100, 1400],
  ]);
  const deleted = helpers.applyTimedTextEdit(source, ['就是', '呀']);
  assert.deepEqual(JSON.parse(JSON.stringify(deleted.map((segment) => [segment.text, segment.start, segment.end]))), [
    ['就是', 0, 400], ['呀', 1100, 1400],
  ]);
});

test('treats cleared lines as deleted rows in a structural edit', () => {
  const source = [
    { id: 'cue-1', start: 0, end: 400, text: '就是', items: [{ start: 0, end: 400, text: '就是' }] },
    { id: 'cue-2', start: 400, end: 800, text: '这颗', items: [{ start: 400, end: 800, text: '这颗' }] },
    { id: 'cue-3', start: 900, end: 1200, text: '呀', items: [{ start: 900, end: 1200, text: '呀' }] },
  ];
  const report = helpers.buildTimedTextEditReport(source, ['就是', '', '呀', '']);
  assert.equal(report.valid, true);
  assert.equal(report.structure.type, 'delete');
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.applyTimedTextEdit(source, ['就是', '', '呀', ''])))
    .map((segment) => segment.text), ['就是', '呀']);
});

test('does not require word timings for an unchanged trailing line break', () => {
  const source = [
    { id: 'cue-1', start: 0, end: 400, text: '就是' },
    { id: 'cue-2', start: 400, end: 800, text: '这颗' },
  ];
  const report = helpers.buildTimedTextEditReport(source, ['就是', '这颗', '']);
  assert.equal(report.valid, true);
  assert.equal(report.stats.changedSegments, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.applyTimedTextEdit(source, ['就是', '这颗', ''])))
    .map((segment) => segment.text), ['就是', '这颗']);
});

test('numbers timed-text-edit gutter lines by subtitle order', () => {
  const gutterNumbers = (value) => Array.from(helpers.timedTextEditGutterNumbers(value));
  // 可视行与字幕行一一对应：第 N 行 = 第 N 条（与逐条编辑的「第 N 条」一致）。
  assert.deepEqual(gutterNumbers('就是\n这颗\n呀'), [1, 2, 3]);
  // 空值也是一行（一条空字幕），而不是没有行号。
  assert.deepEqual(gutterNumbers(''), [1]);
  assert.deepEqual(gutterNumbers(null), [1]);
  // 末尾因输入习惯多出的空行是可视行，占一个序号。
  assert.deepEqual(gutterNumbers('就是\n这颗\n'), [1, 2, 3]);
  // CRLF 先归一成 LF，避免拆出带 \r 的伪行。
  assert.deepEqual(gutterNumbers('就是\r\n这颗\r呀'), [1, 2, 3]);
});

test('estimates a structural split when the source has no usable word timings', () => {
  const source = [{ id: 'cue-1', start: 0, end: 1000, text: '就是这颗' }];
  const report = helpers.buildTimedTextEditReport(source, ['就是', '这颗']);
  assert.equal(report.valid, true);
  assert.equal(report.stats.estimatedTimingCues, 2);
  assert.ok(report.outputRows.every((row) => row.timingEstimated));
  const applied = helpers.applyTimedTextEdit(source, ['就是', '这颗']);
  assert.deepEqual(JSON.parse(JSON.stringify(applied.map((segment) => ({
      text: segment.text,
      start: segment.start,
      end: segment.end,
      hasItems: Array.isArray(segment.items),
    })))), [
    { text: '就是', start: 0, end: 500, hasItems: false },
    { text: '这颗', start: 500, end: 1000, hasItems: false },
  ]);
});

test('keeps estimated timing before the next source cue and rejects exhausted space', () => {
  const source = [
    { id: 'cue-1', text: '甲乙' },
    { id: 'cue-2', start: 500, end: 800, text: '丙' },
  ];
  const safe = helpers.buildTimedTextEditReport(source, ['长长', '重', '丙']);
  assert.equal(safe.valid, true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(safe.previewSegments.map((segment) => [segment.text, segment.start, segment.end]))),
    [['长长', 0, 200], ['重', 200, 300], ['丙', 500, 800]],
  );

  const exhausted = helpers.buildTimedTextEditReport(
    source,
    ['长长长长长', '重重重重重', '丙'],
  );
  assert.equal(exhausted.valid, false);
  assert.match(exhausted.structure?.error || '', /不能越过下一条字幕的开头/);
});

test('reports valid item timing coverage as a percentage', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.timedTextItemCoverage('就是这颗', [
    { start: 0, end: 400, text: '就是' },
    { start: 400, end: 1000, text: '这' },
  ]))), {
    percent: 75,
    coveredCharacters: 3,
    totalCharacters: 4,
    validItemCount: 2,
    totalItemCount: 2,
  });
  assert.equal(helpers.timedTextItemCoverage('就是', []).percent, 0);
});

test('separates effective coverage from original timing reuse', () => {
  const originalItems = [
    { start: 0, end: 300, text: '甲乙丙' },
  ];
  const currentItems = [
    { start: 0, end: 300, text: '甲在乙丙' },
  ];
  assert.equal(helpers.timedTextItemCoverage('甲在乙丙', currentItems).percent, 100);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.timedTextItemReuse(
    '甲乙丙', originalItems, '甲在乙丙', currentItems, 'partial',
  ))), {
    percent: 75,
    reusedCharacters: 3,
    totalCharacters: 4,
    sourceCharacters: 3,
    currentCharacters: 4,
  });
});

test('ignores inserted whitespace when reporting timing coverage and reuse', () => {
  const originalText = '频道上其实并不陌生';
  const currentText = '频道上 其实并不陌生';
  const items = [
    { start: 0, end: 400, text: '频道上' },
    { start: 400, end: 900, text: '其实并不陌生' },
  ];
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.timedTextItemCoverage(currentText, items))), {
    percent: 100,
    coveredCharacters: 9,
    totalCharacters: 9,
    validItemCount: 2,
    totalItemCount: 2,
  });
  assert.equal(
    helpers.timedTextItemReuse(originalText, items, currentText, items, 'partial').percent,
    100,
  );
  const report = helpers.buildTimedTextEditReport(
    [{ start: 0, end: 900, text: originalText, items }],
    [currentText],
  );
  assert.equal(report.rows[0].mappingStatus, 'partial');
  assert.equal(report.rows[0].itemCoverage, 100);
  assert.equal(report.rows[0].itemReuse, 100);
});

test('rematches later cues by text after splitting an earlier cue', () => {
  const source = [
    {
      id: 'cue-1', start: 0, end: 300, text: '甲乙丙',
      items: [
        { start: 0, end: 100, text: '甲' },
        { start: 100, end: 200, text: '乙' },
        { start: 200, end: 300, text: '丙' },
      ],
    },
    {
      id: 'cue-2', start: 400, end: 600, text: '丁戊',
      items: [{ start: 400, end: 500, text: '丁' }, { start: 500, end: 600, text: '戊' }],
    },
    {
      id: 'cue-3', start: 700, end: 900, text: '己庚',
      items: [{ start: 700, end: 800, text: '己' }, { start: 800, end: 900, text: '庚' }],
    },
  ];
  const report = helpers.buildTimedTextEditReport(source, ['甲', '乙', '丙', '丁戊', '己庚']);
  assert.equal(report.valid, true);
  assert.deepEqual(JSON.parse(JSON.stringify(report.previewSegments.map((segment) => [segment.text, segment.start, segment.end]))), [
    ['甲', 0, 100],
    ['乙', 100, 200],
    ['丙', 200, 300],
    ['丁戊', 400, 600],
    ['己庚', 700, 900],
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(report.outputRows.map((row) => [row.before, row.after]))), [
    ['甲乙丙', '甲'],
    ['甲乙丙', '乙'],
    ['甲乙丙', '丙'],
    ['丁戊', '丁戊'],
    ['己庚', '己庚'],
  ]);
  assert.equal(report.outputRows[3].itemCoverage, 100);
  assert.equal(report.outputRows[4].itemReuse, 100);
});

test('prefers complete unchanged cues over partial substring anchors', () => {
  const source = [
    {
      id: 'cue-1', start: 0, end: 1000, text: '原始句',
      items: [{ start: 0, end: 1000, text: '原始句' }],
    },
    {
      id: 'cue-2', start: 1100, end: 2100, text: '这个东西',
      items: [{ start: 1100, end: 2100, text: '这个东西' }],
    },
    {
      id: 'cue-3', start: 2200, end: 3200, text: '这真的',
      items: [{ start: 2200, end: 3200, text: '这真的' }],
    },
    {
      id: 'cue-4', start: 3300, end: 4300, text: '后面未改',
      items: [{ start: 3300, end: 4300, text: '后面未改' }],
    },
  ];
  const report = helpers.buildTimedTextEditReport(
    source,
    ['原始', '这个', '这个东西', '这真的', '后面未改'],
  );
  assert.equal(report.valid, true);
  assert.equal(report.structure.mode, 'anchor');
  assert.deepEqual(
    JSON.parse(JSON.stringify(report.outputRows.map((row) => ({
      before: row.before,
      after: row.after,
      sourceIndexes: row.sourceIndexes,
    })))),
    [
      { before: '原始句', after: '原始', sourceIndexes: [0] },
      { before: '原始句', after: '这个', sourceIndexes: [0] },
      { before: '这个东西', after: '这个东西', sourceIndexes: [1] },
      { before: '这真的', after: '这真的', sourceIndexes: [2] },
      { before: '后面未改', after: '后面未改', sourceIndexes: [3] },
    ],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(report.previewSegments.slice(2).map((segment) => [
      segment.text, segment.start, segment.end,
    ]))),
    [
      ['这个东西', 1100, 2100],
      ['这真的', 2200, 3200],
      ['后面未改', 3300, 4300],
    ],
  );
});


test('reports invalid regex without changing any rows', () => {
  const result = helpers.buildReplacementPreview(
    [{ text: 'abc' }],
    [0],
    '(',
    'x',
    { caseSensitive: false, useRegex: true },
  );
  assert.match(result.error, /Invalid|Unterminated|括号/i);
  assert.equal(result.rows.length, 0);
});


test('calculates current cue length and characters per second', () => {
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.cueMetrics('Hiya fellas.', 34690, 35550))),
    { totalLength: 6, charsPerSecond: 6.98 },
  );
});

test('uses one shared text-unit rule for lists and current-cue metrics', () => {
  assert.equal(helpers.countTextUnits('猫A\n😀!'), 3);
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.cueMetrics('猫A\n😀!', 0, 1000))),
    { totalLength: 3, charsPerSecond: 3 },
  );
});

test('counts subtitle units according to the configured language type', () => {
  assert.equal(helpers.countSubtitleUnits('Hello, world!', 'word'), 2);
  assert.equal(helpers.countSubtitleUnits('Hello, world!', 'continuous'), 10);
  assert.equal(helpers.countSubtitleUnits('你好，世界。', 'continuous'), 4);
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.cueMetrics('Hello, world!', 0, 1000, 'word'))),
    { totalLength: 2, charsPerSecond: 2 },
  );
});

test('joins merged subtitle text with the configured separator', () => {
  assert.equal(helpers.joinSegmentTexts([{ text: '第一句' }, { text: '第二句' }], '  '), '第一句  第二句');
  assert.equal(helpers.joinSegmentTexts([{ text: '第一句' }, { text: '第二句' }], ''), '第一句第二句');
});

test('measures Chinese characters and English words for short-subtitle detection', () => {
  assert.equal(helpers.subtitleTextLength('什么？'), 2);
  assert.equal(helpers.subtitleTextLength('一拍即合'), 4);
  assert.equal(helpers.subtitleTextLength('好的。'), 2);
  assert.equal(helpers.subtitleTextLength('hello world'), 2);
  assert.equal(helpers.subtitleTextLength('hello, world!'), 2);
  assert.equal(helpers.subtitleTextLength('one  two   three'), 3);
  assert.equal(helpers.subtitleTextLength('   '), 0);
  assert.equal(helpers.subtitleTextLength('--'), 0);
  assert.equal(helpers.isShortSubtitleText('什么？', 3), true);
  assert.equal(helpers.isShortSubtitleText('一拍即合', 3), false);
  assert.equal(helpers.isShortSubtitleText('yes', 3), true);
  assert.equal(helpers.isShortSubtitleText('one two three', 3), false);
  assert.equal(helpers.isShortSubtitleText('', 3), true);
});

test('plans gap snaps only within the threshold', () => {
  const segments = [
    { start: 0, end: 1000, text: '第一句字幕在这里' },
    { start: 1150, end: 2400, text: '第二句字幕在这里' },
    { start: 3000, end: 4200, text: '第三句字幕在这里' },
  ];
  const plan = JSON.parse(JSON.stringify(helpers.planAutoMerge(segments, { gapMs: 200, shortCount: 1 })));
  assert.deepEqual(plan.snaps, [{ index: 1, edge: 'start', time: 1000 }]);
  assert.deepEqual(plan.groups, []);
  // 阈值为 0 时不拼合任何间隔
  const disabled = JSON.parse(JSON.stringify(helpers.planAutoMerge(segments, { gapMs: 0, shortCount: 1 })));
  assert.deepEqual(disabled.snaps, []);
  // 输入不被改动
  assert.equal(segments[1].start, 1150);
});

test('snaps by extending the earlier subtitle forward when direction is forward', () => {
  const segments = [
    { start: 0, end: 1000, text: '第一句字幕在这里' },
    { start: 1150, end: 2400, text: '第二句字幕在这里' },
  ];
  const plan = JSON.parse(JSON.stringify(helpers.planAutoMerge(segments, {
    gapMs: 200, snapDirection: 'forward', shortCount: 1,
  })));
  assert.deepEqual(plan.snaps, [{ index: 0, edge: 'end', time: 1150 }]);
});

test('plans short-subtitle merges into the previous subtitle', () => {
  const segments = [
    { start: 0, end: 2000, text: '用卫星拍照片能得到' },
    { start: 2100, end: 2600, text: '什么？' },
    { start: 3000, end: 5000, text: '这个东西卖一亿元' },
  ];
  const plan = JSON.parse(JSON.stringify(helpers.planAutoMerge(segments, { gapMs: 200, shortCount: 3 })));
  assert.deepEqual(plan.snaps, [{ index: 1, edge: 'start', time: 2000 }]);
  assert.deepEqual(plan.groups, [[0, 1]]);
  // 关闭吸收后不产生任何合并组
  const noAbsorb = JSON.parse(JSON.stringify(helpers.planAutoMerge(segments, {
    gapMs: 200, shortCount: 3, absorbShort: false,
  })));
  assert.deepEqual(noAbsorb.groups, []);
});

test('absorbs short subtitles into the next subtitle when direction is next', () => {
  const segments = [
    { start: 0, end: 2000, text: '用卫星拍照片能得到' },
    { start: 2100, end: 2600, text: '什么？' },
    { start: 3000, end: 5000, text: '这个东西卖一亿元' },
    { start: 5100, end: 5400, text: '对吧' },
  ];
  const plan = JSON.parse(JSON.stringify(helpers.planAutoMerge(segments, {
    gapMs: 200, shortCount: 3, absorbDirection: 'next',
  })));
  // 「什么？」与下一条间隔超过阈值，因此退回并入上一条；「对吧」并入上一条。
  assert.deepEqual(plan.groups, [[0, 1], [2, 3]]);
});

test('merges a short first subtitle forward and chains consecutive shorts backward', () => {
  const segments = [
    { start: 0, end: 800, text: '嗯' },
    { start: 900, end: 2500, text: '我们今天来看看卫星' },
    { start: 2600, end: 2900, text: '对吧' },
    { start: 3000, end: 3300, text: '没错' },
    { start: 3400, end: 5000, text: '这个东西卖一亿元' },
  ];
  const plan = JSON.parse(JSON.stringify(helpers.planAutoMerge(segments, { gapMs: 200, shortCount: 3 })));
  // 首条「嗯」向前并入 1；「对吧」「没错」各自过短，链式并入上一条所在组
  assert.deepEqual(plan.groups, [[0, 1, 2, 3]]);
});

test('skips auto-merge pairs that are disabled or have different speakers', () => {
  const segments = [
    { start: 0, end: 2000, text: '第一句长字幕内容', speaker: 'S1' },
    { start: 2100, end: 2600, text: '什么？', speaker: 'S2' },
    { start: 3000, end: 5000, text: '第二句长字幕内容' },
    { start: 5100, end: 5600, text: '嗯', disabled: true },
  ];
  const plan = JSON.parse(JSON.stringify(helpers.planAutoMerge(segments, { gapMs: 200, shortCount: 3 })));
  assert.deepEqual(plan.groups, []);
});

test('only absorbs short subtitles when their adjacent gap is within the threshold', () => {
  const segments = [
    { start: 0, end: 2000, text: '前一句较长字幕' },
    { start: 2100, end: 2500, text: '短句' },
    { start: 3000, end: 3400, text: '短句' },
    { start: 3500, end: 5000, text: '后一句较长字幕' },
  ];
  const plan = JSON.parse(JSON.stringify(helpers.planAutoMerge(segments, { gapMs: 200, shortCount: 3 })));
  // 第一条短字幕与前句间隔 100ms，可吸收；第二条与前条间隔 500ms，不能沿链吸收，
  // 但它与后句间隔 100ms，因此仍可独立并入后句。
  assert.deepEqual(plan.groups, [[0, 1], [2, 3]]);

  const farShort = [
    { start: 0, end: 1000, text: '前一句较长字幕' },
    { start: 1500, end: 1800, text: '短句' },
    { start: 3000, end: 4000, text: '后一句较长字幕' },
  ];
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.planAutoMerge(farShort, { gapMs: 200, shortCount: 3 }).groups)),
    [],
  );
});

test('absorbs a short subtitle when it is directly adjacent with a zero gap', () => {
  const segments = [
    { start: 0, end: 1000, text: '这是个短' },
    { start: 1000, end: 2000, text: '字幕' },
  ];
  const plan = JSON.parse(JSON.stringify(helpers.planAutoMerge(segments, { gapMs: 200, shortCount: 3 })));
  assert.deepEqual(plan.groups, [[0, 1]]);
});

test('applies backward snaps by extending the later subtitle start earlier', () => {
  const segments = [
    { start: 0, end: 1000, text: '前一句字幕' },
    { start: 1150, end: 2400, text: '后一句字幕' },
  ];
  const changed = helpers.applyAutoMergeSnaps(segments, [{ index: 1, edge: 'start', time: 1000 }]);
  assert.equal(changed, 1);
  assert.deepEqual([segments[1].start, segments[1].end], [1000, 2400]);
  assert.equal(segments[1]._dirty, true);
});

test('applies forward snaps by extending the earlier subtitle end later', () => {
  const segments = [
    { start: 0, end: 1000, text: '前一句字幕' },
    { start: 1150, end: 2400, text: '后一句字幕' },
  ];
  const changed = helpers.applyAutoMergeSnaps(segments, [{ index: 0, edge: 'end', time: 1150 }]);
  assert.equal(changed, 1);
  assert.deepEqual([segments[0].start, segments[0].end], [0, 1150]);
});

test('whole-track offsets still check bounds and partial offsets keep disabled obstacles', () => {
  const segments = [
    { start: 0, end: 400 }, { start: 500, end: 900, disabled: true }, { start: 1000, end: 1400 },
  ];
  const selected = [2, '1', 0, 1];
  const all = helpers.planSubtitleTimeOffset(segments, selected, 600, 2000);
  assert.equal(all.ok, true);
  assert.deepEqual(Array.from(all.changes, cue => cue.start), [600, 1100, 1600]);
  assert.equal(helpers.planSubtitleTimeOffset(segments, selected, 601, 2000).reason, 'media_bounds');
  assert.equal(helpers.planSubtitleTimeOffset(segments, [2, 0, 2], 101, 2000).reason, 'overlap');
  const plan = helpers.planSubtitleExtension(segments, [2, '0', 0, -1, 4], { backwardMs: 50 });
  assert.deepEqual(Array.from(plan.indices), [0, 2]);
  assert.deepEqual(Array.from(helpers.planSubtitleExtension(segments, [-1]).indices), []);
});

test('extends all subtitles in two phases and keeps items at absolute times', () => {
  const segments = [
    { start: 0, end: 1000, text: '第一句', items: [{ text: '一', start: 200, end: 500 }] },
    { start: 1200, end: 2000, text: '第二句', items: [{ text: '二', start: 1300, end: 1600 }] },
    { start: 2300, end: 3000, text: '第三句', items: [{ text: '三', start: 2400, end: 2600 }] },
  ];
  const originalItems = JSON.parse(JSON.stringify(segments.map((segment) => segment.items)));
  const plan = helpers.applySubtitleExtension(segments, [], {
    forwardMs: 250,
    backwardMs: 200,
    durationMs: 3200,
  });
  assert.deepEqual(
    segments.map((segment) => [segment.start, segment.end]),
    [[0, 1000], [1000, 2050], [2050, 3200]],
  );
  assert.deepEqual(segments.map((segment) => segment.items), originalItems);
  assert.deepEqual(Array.from(plan.changedIndices), [1, 2]);
  assert.equal(plan.fullCount, 1);
  assert.equal(plan.partialCount, 1);
  assert.equal(plan.unchangedCount, 1);
});

test('extends only selected subtitles and stops at neighboring boundaries', () => {
  const segments = [
    { start: 0, end: 1000, text: '第一句' },
    { start: 1200, end: 2000, text: '第二句', items: [{ text: '二', start: 1400, end: 1700 }] },
    { start: 2300, end: 3000, text: '第三句' },
  ];
  const originalItems = JSON.parse(JSON.stringify(segments[1].items));
  const plan = helpers.applySubtitleExtension(segments, [1], { forwardMs: 500, backwardMs: 500 });
  assert.deepEqual([segments[1].start, segments[1].end], [1000, 2300]);
  assert.deepEqual([segments[0].start, segments[0].end], [0, 1000]);
  assert.deepEqual([segments[2].start, segments[2].end], [2300, 3000]);
  assert.deepEqual(segments[1].items, originalItems);
  assert.deepEqual(Array.from(plan.changedIndices), [1]);
  assert.equal(plan.fullCount, 0);
  assert.equal(plan.partialCount, 1);
  assert.equal(plan.unchangedCount, 0);
});

test('never shortens a subtitle when applying snaps', () => {
  const segments = [
    { start: 100, end: 1000, text: '前一句字幕' },
    { start: 1200, end: 2400, text: '后一句字幕' },
  ];
  // start 只会变小（前拓）、end 只会变大（后延）；相反方向的 snap 被忽略
  const changed = helpers.applyAutoMergeSnaps(segments, [
    { index: 0, edge: 'start', time: 500 },
    { index: 1, edge: 'end', time: 1000 },
  ]);
  assert.equal(changed, 0);
  assert.deepEqual([segments[0].start, segments[0].end], [100, 1000]);
  assert.deepEqual([segments[1].start, segments[1].end], [1200, 2400]);
});

test('translates snap-subtitles flash hints to English', () => {
  assert.equal(i18n.translateText('拼合字幕', 'en'), 'Join / merge subtitles');
  assert.equal(i18n.translateText('吸附方向', 'en'), 'Snap direction');
  assert.equal(i18n.translateText('没有需要拼合的间隔或过短字幕', 'en'), 'No intervals or short subtitles to join');
  assert.equal(
    i18n.translateText('已拼合字幕：拼合 2 处间隔，吸收 1 条短字幕', 'en'),
    'Join / merge subtitles: snapped 2 intervals, absorbed 1 short subtitles',
  );
  assert.equal(
    i18n.translateText('已拼合字幕：吸收 3 条短字幕', 'en'),
    'Join / merge subtitles: absorbed 3 short subtitles',
  );
  assert.equal(
    i18n.translateText('已拼接/合并字幕：吸附 2 处间隔，吸收 1 条短字幕', 'en'),
    'Join / merge subtitles: snapped 2 intervals, absorbed 1 short subtitles',
  );
  assert.equal(i18n.translateText('延长字幕', 'en'), 'Extend subtitles');
  assert.equal(
    i18n.translateText('已处理 3 个选中字幕：完整延长 1 条，部分延长 1 条，未延长 1 条', 'en'),
    'Processed 3 selected subtitles: 1 fully extended, 1 partially extended, 1 unchanged',
  );
  // 编辑器 AI 辅助（editor/ai/*.js）：静态表 + 动态规则抽样
  assert.equal(i18n.translateText('AI 功能', 'en'), 'AI features');
  assert.equal(i18n.translateText('加粗关键词…', 'en'), 'Bold keywords…');
  assert.equal(i18n.translateText('时间码→字词…', 'en'), 'Timecodes → word items…');
  assert.equal(i18n.translateText('智谱 Coding Plan', 'en'), 'Zhipu Coding Plan');
  assert.equal(i18n.translateText('关闭思考', 'en'), 'Off');
  assert.equal(i18n.translateText('重新连接', 'en'), 'Reconnect');
  assert.equal(i18n.translateText('AI 翻译为副字幕 · 已取消', 'en'), 'AI translate to secondary subtitles · Cancelled');
  assert.equal(
    i18n.translateText('AI 加粗关键词已更新 5 条字幕（2 条期间被修改已跳过；1 条模型未返回）', 'en'),
    'AI bold keywords updated 5 cues (2 changed during the task and were skipped; 1 had no model result)',
  );
  assert.equal(
    i18n.translateText('AI 翻译为副字幕：更新 2 条、新建 1 条（1 条已是该译文）；已自动开启双语字幕', 'en'),
    'AI translate to secondary subtitles: Updated 2; Created 1 (1 already carry this translation); bilingual subtitles were enabled automatically',
  );
  assert.equal(
    i18n.translateText('AI 拆分建议：1 条在任务期间被修改，已跳过；1 条断点不可用', 'en'),
    'AI split suggestion: 1 changed during the task and were skipped; 1 had an unusable break point',
  );
  assert.equal(
    i18n.translateText('合并已完成；AI 润色未应用（模型未返回结果，可撤销合并）', 'en'),
    'Merge complete; AI polish not applied (the model returned nothing; the merge can be undone)',
  );
  assert.equal(i18n.translateText('已为 4 条字幕写入字词时间码（1 条对齐失败）', 'en'), 'Wrote word timing for 4 cues (1 failed to align)');
  assert.equal(i18n.translateText('提交 AI 任务失败（HTTP 502）', 'en'), 'Failed to submit the AI task (HTTP 502)');
  assert.equal(i18n.translateText('未配置密钥', 'en'), 'No key configured');
  // 空主体 + 纯备注括号：不得把整串中文原样带出（自审 nit #1 的守门用例）
  assert.equal(i18n.translateText('AI 文本任务：（3 条已符合目标）', 'en'), 'AI text task: (3 already match the target)');
});

test('widens a zero-length trailing item and extends its segment', () => {
  const segments = [
    {
      start: 17790,
      end: 20340,
      text: '用卫星拍照片 能得到什么？',
      items: [
        { text: '用卫星拍照片 能得到', start: 17790, end: 20340 },
        { text: '什么？', start: 20340, end: 20340 },
      ],
    },
  ];
  const fixed = helpers.normalizeSegmentTimings(segments);
  assert.ok(fixed >= 1);
  assert.equal(segments[0].end, 20440);
  assert.equal(segments[0].items[1].end, 20440);
});

test('folds a neutral punctuation item into the adjacent timed item', () => {
  const segments = [{
    start: 0,
    end: 1000,
    text: '这真的没法比！',
    items: [
      { text: '这真的没', start: 0, end: 600 },
      { text: '法比', start: 600, end: 1000 },
      { text: '！', start: 1000, end: 1000 },
    ],
  }];

  const fixed = helpers.normalizeItemTimingRanges(segments);

  assert.equal(fixed, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(segments[0].items)), [
    { text: '这真的没', start: 0, end: 600 },
    { text: '法比！', start: 600, end: 1000 },
  ]);
});

test('removes a stale neutral punctuation item after its text is deleted', () => {
  const segments = [{
    start: 0,
    end: 1000,
    text: '这真的没法比',
    items: [
      { text: '这真的没', start: 0, end: 600 },
      { text: '法比', start: 600, end: 1000 },
      { text: '！', start: 1000, end: 1100 },
    ],
  }];

  const fixed = helpers.normalizeItemTimingRanges(segments);

  assert.equal(fixed, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(segments[0].items)), [
    { text: '这真的没', start: 0, end: 600 },
    { text: '法比', start: 600, end: 1000 },
  ]);
});

test('widens a zero-length segment and keeps following segments ordered', () => {
  const segments = [
    { start: 0, end: 1000, text: '第一句' },
    { start: 1000, end: 1000, text: '嗯' },
    { start: 1000, end: 2000, text: '第二句' },
  ];
  const fixed = helpers.normalizeSegmentTimings(segments);
  assert.ok(fixed >= 2);
  assert.deepEqual([segments[1].start, segments[1].end], [1000, 1100]);
  assert.equal(segments[2].start, 1100);
});

test('widens inverted items without touching genuine short timings', () => {
  const segments = [
    {
      start: 0,
      end: 300,
      text: 'The end.',
      items: [
        { text: 'The', start: 0, end: 60 },
        { text: ' end.', start: 60, end: 300 },
      ],
    },
    {
      start: 400,
      end: 460,
      text: 'short but valid',
      items: [{ text: 'oops', start: 460, end: 400 }],
    },
  ];
  const fixed = helpers.normalizeSegmentTimings(segments);
  assert.equal(fixed, 2);
  // 合法的 60ms 词保持不变
  assert.equal(segments[0].items[0].end, 60);
  assert.deepEqual([segments[0].start, segments[0].end], [0, 300]);
  // 倒挂 item 拉齐到 100ms，段 end 随之延伸
  assert.deepEqual([segments[1].items[0].start, segments[1].items[0].end], [460, 560]);
  assert.equal(segments[1].end, 560);
});

test('repairs a one-ms rounded item overlap before persistence', () => {
  const segments = [{
    start: 65000,
    end: 67000,
    text: '非常',
    items: [
      { text: '非', start: 65000, end: 66051 },
      { text: '常', start: 66050, end: 66130 },
    ],
  }];

  const fixed = helpers.normalizeSegmentTimings(segments);

  assert.equal(fixed, 1);
  assert.equal(segments[0].items[1].start, 66051);
});

test('keeps frame-projected item timings inside their fixed subtitle segment', () => {
  const segment = {
    start: 73383,
    end: 73842,
    items: [
      { start: 73383, end: 73425 },
      { start: 73425, end: 73467 },
      { start: 73467, end: 73509 },
      { start: 73509, end: 73509 },
      { start: 73509, end: 73592 },
      { start: 73592, end: 73634 },
      { start: 73634, end: 73675 },
      { start: 73675, end: 73717 },
      { start: 73717, end: 73759 },
      { start: 73759, end: 73801 },
      { start: 73801, end: 73842 },
      { start: 73801, end: 73842 },
    ],
  };

  const fixed = helpers.normalizeFrameItemTimingRanges(segment);

  assert.ok(fixed > 0);
  let previousEnd = segment.start;
  segment.items.forEach((item) => {
    assert.ok(item.start >= segment.start);
    assert.ok(item.end <= segment.end);
    assert.ok(item.end > item.start);
    assert.ok(item.start >= previousEnd);
    previousEnd = item.end;
  });
  assert.equal(segment.end, 73842);
});

for (const { label, fps } of [
  { label: '23.976', fps: 23.976 },
  { label: '24', fps: 24 },
  { label: '25', fps: 25 },
  { label: '29.97', fps: 29.97 },
  { label: '30', fps: 30 },
  { label: '50', fps: 50 },
  { label: '59.94', fps: 59.94 },
  { label: '60', fps: 60 },
]) {
  test(`remaps and splits dense word timings safely at ${label} FPS`, () => {
    const words = Array.from({ length: 48 }, (_, index) => `w${String(index).padStart(2, '0')}`);
    const sourceStart = 1000;
    const sourceEnd = 3000;
    const toFrameRange = (start, end) => {
      const startFrame = helpers.frameNumberFromMilliseconds(start, fps);
      const endFrame = Math.max(
        startFrame + 1,
        helpers.frameNumberFromMilliseconds(end, fps),
      );
      return {
        start: helpers.millisecondsFromFrameNumber(startFrame, fps),
        end: helpers.millisecondsFromFrameNumber(endFrame, fps),
        start_frame: startFrame,
        end_frame: endFrame,
      };
    };
    const segmentRange = toFrameRange(sourceStart, sourceEnd);
    const segment = {
      ...segmentRange,
      text: words.join(' '),
      // 20ms 的字词让低帧率下出现真实的同帧碰撞，模拟切换到帧模式后的投影结果。
      items: words.map((text, index) => ({
        text,
        ...toFrameRange(sourceStart + index * 20, sourceStart + (index + 1) * 20),
      })),
    };
    const originalFramePairs = segment.items.map(({ start_frame, end_frame }) => [
      start_frame, end_frame,
    ]);
    const originalSegmentRange = [segment.start, segment.end];

    helpers.normalizeFrameItemTimingRanges(segment);

    assert.deepEqual([segment.start, segment.end], originalSegmentRange);
    assert.deepEqual(
      segment.items.map(({ start_frame, end_frame }) => [start_frame, end_frame]),
      originalFramePairs,
    );
    assert.ok(Number.isInteger(segment.start_frame));
    assert.ok(Number.isInteger(segment.end_frame));
    assert.ok(segment.end_frame > segment.start_frame);
    let previousEnd = segment.start;
    segment.items.forEach((item) => {
      assert.ok(Number.isInteger(item.start_frame));
      assert.ok(Number.isInteger(item.end_frame));
      assert.ok(item.start_frame >= segment.start_frame);
      assert.ok(item.end_frame <= segment.end_frame);
      assert.ok(item.end_frame > item.start_frame);
      assert.ok(item.start >= segment.start);
      assert.ok(item.end <= segment.end);
      assert.ok(item.end > item.start);
      assert.ok(item.start >= previousEnd);
      previousEnd = item.end;
    });

    const legalOffsets = helpers.subtitleSplitOffsets(segment.text, 'word');
    assert.equal(legalOffsets.length, words.length - 1);
    for (let index = 1; index < words.length; index += 1) {
      const offset = segment.text.indexOf(words[index]);
      const leftItem = segment.items[index - 1];
      const rightItem = segment.items[index];
      const targetMs = (leftItem.end + rightItem.start) / 2;
      assert.equal(helpers.splitCharOffsetAtTime(segment, targetMs), offset);
      const parts = helpers.splitSubtitleText(segment.text, offset, 'word');
      assert.ok(parts?.left);
      assert.ok(parts?.right);
    }
  });
}

test('repairs item overlap without hiding a real subtitle-segment overlap', () => {
  const segments = [
    { start: 0, end: 1000, text: '第一句', items: [{ start: 0, end: 600 }] },
    { start: 900, end: 1800, text: '第二句', items: [{ start: 900, end: 1200 }] },
  ];

  const fixed = helpers.normalizeItemTimingRanges(segments);

  assert.equal(fixed, 0);
  assert.deepEqual(segments.map(({ start, end }) => [start, end]), [[0, 1000], [900, 1800]]);
});

test('repairs a subtitle-segment overlap by shifting the current cue', () => {
  const segments = [
    { start: 0, end: 1000, text: '第一句' },
    { start: 999, end: 1800, text: '第二句' },
  ];

  const result = helpers.repairSegmentOverlap(segments, 1, 'shift-current');

  assert.equal(result.changed, true);
  assert.equal(result.overlapMs, 1);
  assert.deepEqual(Array.from(result.changedIndices), [1]);
  assert.deepEqual(segments.map(({ start, end }) => [start, end]), [[0, 1000], [1000, 1800]]);
  assert.equal(segments[1]._dirty, true);
});

test('trimming a subtitle-segment overlap clears item timings that no longer fit', () => {
  const segments = [
    {
      start: 0,
      end: 1200,
      text: '第一句',
      items: [{ start: 0, end: 1200, text: '第一句' }],
    },
    { start: 1000, end: 1800, text: '第二句' },
  ];

  const result = helpers.repairSegmentOverlap(segments, 1, 'trim-previous');

  assert.equal(result.changed, true);
  assert.equal(result.itemsCleared, true);
  assert.equal(segments[0].end, 1000);
  assert.equal('items' in segments[0], false);
});

test('only small word overlaps that leave both words intact qualify for silent repair', () => {
  for (const normalize of [helpers.normalizeItemTimingRanges, helpers.normalizeSegmentTimings]) {
    for (const [start, end, micro, floor] of [
      [99, 120, 1, false], [98, 120, 1, false], [97, 120, 0, false],
      [99, 100, 0, true], [99, 99, 0, true], [99, 401, 0, false],
    ]) {
      const report = {};
      const items = [{ text: 'A', start: 0, end: 100 }, { text: 'B', start, end }];
      const fixed = normalize([{ start: 0, end: 400, items }], 100, { report });
      assert.ok(fixed > 0);
      assert.equal(report.micro || 0, micro);
      assert.equal(Boolean(report.usedFloor), floor);
      assert.equal(items[1].start, 100);
      assert.equal(items[1].end, floor ? 200 : end);
    }
  }
});

test('a fallback causing a second overlap never hides the second repair', () => {
  const report = {};
  const items = [{ text: 'A', start: 0, end: 0 }, { text: 'B', start: 99, end: 150 }];
  assert.equal(helpers.normalizeItemTimingRanges([{ start: 0, end: 200, items }], 100, { report }), 2);
  assert.deepEqual(report, { usedFloor: true });
});

test('segment overlaps and first-word overhangs are never silent', () => {
  const segments = [{ start: 0, end: 100 }, { start: 99, end: 300,
    items: [{ text: 'X', start: 98, end: 150 }] }];
  const report = {};
  assert.equal(helpers.normalizeItemTimingRanges(segments, 100, { report }), 1);
  assert.equal(segments[1].start, 99);
  assert.equal(helpers.normalizeSegmentTimings(segments, 100, { report }), 2);
  assert.equal(segments[1].start, 100);
  assert.deepEqual(report, {});
});

test('v2 punctuation keeps a valid zero duration across other repairs', () => {
  for (const normalize of [helpers.normalizeItemTimingRanges, helpers.normalizeSegmentTimings]) {
    const report = {};
    const items = [
      {text: 'A', start: 0, end: 100},
      {text: 'B', start: 99, end: 140},
      {text: '，', start: 140, end: 140},
      {text: 'C', start: 140, end: 141},
    ];
    assert.equal(normalize([{start: 0, end: 400, items}], 100, {preserveZero: true, report}), 1);
    assert.deepEqual(report, {micro: 1});
    assert.deepEqual(items.map(({start, end}) => [start, end]), [[0, 100], [100, 140], [140, 140], [140, 141]]);
  }
});

test('translates timing-repair flash hints to English', () => {
  assert.equal(i18n.translateText('已自动修复 1 处异常时间码', 'en'), 'Auto-repaired 1 timing issue');
  assert.equal(i18n.translateText('已自动修复 2 处异常时间码（保底 100ms）', 'en'),
    'Auto-repaired 2 timing issues (100 ms fallback)');
  assert.equal(
    i18n.translateText('已自动修复 2 处 0 长时间码（保底 100ms）', 'en'),
    'Auto-repaired 2 zero-length timings (100 ms minimum)',
  );
});

test('formats removed silence duration and media share for the summary', () => {
  assert.equal(helpers.formatHumanDuration(45_890), '45秒');
  assert.equal(helpers.formatHumanDuration(1_455_890), '24分15秒');
  assert.equal(helpers.formatHumanDuration(3_661_999), '1小时1分1秒');
  assert.equal(
    helpers.formatGapRemoveDuration(1_455_890, 5_823_560),
    '24分15秒（占比 25%）',
  );
  assert.equal(
    helpers.formatGapRemoveDuration(45_890, 100_000),
    '45秒（占比 45.9%）',
  );
  assert.equal(helpers.formatGapRemoveDuration(45_890, 0), '45秒');
});


test('finds previous and next visible cue for the current cue panel', () => {
  const segments = [
    { start: 0, end: 999, disabled: false },
    { start: 1000, end: 1999, disabled: true },
    { start: 2000, end: 2999, disabled: false },
    { start: 3000, end: 3999, disabled: false },
  ];
  assert.equal(helpers.findAdjacentCueIndex(segments, 2, -1, true), 0);
  assert.equal(helpers.findAdjacentCueIndex(segments, 0, 1, true), 2);
  assert.equal(helpers.findAdjacentCueIndex(segments, 2, 1, false), 3);
});

test('extends keyboard selection from its outer edge and skips hidden disabled cues', () => {
  const segments = [
    { start: 0, end: 999, disabled: false },
    { start: 1000, end: 1999, disabled: true },
    { start: 2000, end: 2999, disabled: false },
    { start: 3000, end: 3999, disabled: false },
  ];

  assert.equal(
    helpers.findCueSelectionExtensionTarget(segments, new Set([2]), 2, 0, -1, true),
    0,
  );
  assert.equal(
    helpers.findCueSelectionExtensionTarget(segments, new Set([0, 2]), 2, 0, 1, true),
    3,
  );
  assert.equal(
    helpers.findCueSelectionExtensionTarget(segments, new Set(), -1, 2500, 1, false),
    3,
  );
});

test('merge group inheritance keeps common membership and rejects mixed groups without mutating attributes', () => {
  const segments = [
    { id: 'red-head', start: 0, end: 1000, text: 'A', color_group_id: 'red' },
    { id: 'red-member-1', start: 1000, end: 2000, text: 'B', color_group_id: 'red' },
    { id: 'red-member-2', start: 2000, end: 3000, text: 'C', color_group_id: 'red' },
    { id: 'blue', start: 3000, end: 4000, text: 'D', color_group_id: 'blue' },
  ];
  const project = helpers.makeProject(segments, { projectFields: { subtitle_groups: { color: [
    { id: 'red', value: { name: 'red', value: '#e74c3c' } },
    { id: 'blue', value: { name: 'blue', value: '#3498db' } },
  ], sticker: [] } } });

  const refsOnly = helpers.resolveMergedGroupInheritance(
    segments, [1, 2], 'color', 'color_ref',
  );
  assert.equal(refsOnly.head, null);
  assert.equal(refsOnly.groupId, 'red');

  const includingHead = helpers.resolveMergedGroupInheritance(
    segments, [0, 1], 'color', 'color_ref',
  );
  assert.equal(includingHead.groupId, 'red');
  assert.equal(includingHead.ref, null);
  const projected = helpers.materializeTrackSegments(project, 'main');
  projected[0].color.name = 'changed';
  assert.equal(project.subtitle_groups.color[0].value.name, 'red', 'rendered group attributes must be detached');

  const mixed = helpers.resolveMergedGroupInheritance(
    segments, [2, 3], 'color', 'color_ref',
  );
  assert.deepEqual(JSON.parse(JSON.stringify(mixed)), {
    groupId: null,
    head: null,
    ref: null,
    headIdx: null,
  });
});

test('remaps group refs after a contiguous merge splice keeps groups valid', () => {
  // 复刻主轨合并联动副轨的数据面：副轨 [14,15] 合并成 1 条插在 14，
  // 其后所有 head 与 ref 都要前移 1 位（修复前正是保存报错的来源）。
  const segments = [
    { color: { name: 'red', start: 0, end: 1000 } },
    { color_ref: { name: 'red', headIdx: 0 } },
    { color_ref: { name: 'red', headIdx: 0 } }, // 被合并
    { color_ref: { name: 'red', headIdx: 0 } }, // 被合并
    { color: { name: 'green', start: 0, end: 1000 } },
    { color_ref: { name: 'green', headIdx: 4 } },
  ];
  const merged = { color_ref: { name: 'red', headIdx: 0 } };
  segments.splice(2, 2, merged);
  const changed = helpers.remapGroupRefsAfterMergeSplice(segments, [2, 3], ['color_ref'], 6);
  assert.equal(changed, 1);
  assert.equal(segments[2].color_ref.headIdx, 0, '合并产物仍指向前方 head');
  assert.equal(segments[3].color.name, 'green', '其后 head 前移 1 位');
  assert.equal(segments[4].color_ref.headIdx, 3);
});

test('remaps group refs after a merge splice with the head inside the merged set', () => {
  // head 本身被合并：同组继承时合并产物成为新 head，幸存 ref 改指产物位置。
  const segments = [
    { color: { name: 'yellow', start: 0, end: 1000 } }, // 被合并 head
    { color_ref: { name: 'yellow', headIdx: 0 } },     // 被合并
    { color_ref: { name: 'yellow', headIdx: 0 } },     // 幸存成员
    { color_ref: { name: 'yellow', headIdx: 0 } },     // 幸存成员
  ];
  const merged = { color: { name: 'yellow', start: 0, end: 1000 } };
  segments.splice(0, 2, merged);
  helpers.remapGroupRefsAfterMergeSplice(segments, [0, 1], ['color_ref'], 4);
  assert.equal(segments[0].color.name, 'yellow');
  assert.equal(segments[1].color_ref.headIdx, 0);
  assert.equal(segments[2].color_ref.headIdx, 0);
});

test('remaps group refs after a non-contiguous merge splice', () => {
  // 主轨合并联动副轨时被合并副轨段可以不连续：平移量按「前面被删数 - 1」。
  const segments = [
    { color: { name: 'red', start: 0, end: 1000 } },
    { color_ref: { name: 'red', headIdx: 0 } },      // 1 被合并
    { color: { name: 'green', start: 0, end: 1000 } },
    { color_ref: { name: 'red', headIdx: 0 } },      // 3 被合并
    { color_ref: { name: 'green', headIdx: 2 } },
    { color_ref: { name: 'red', headIdx: 0 } },
  ];
  const merged = { color_ref: { name: 'red', headIdx: 0 } };
  segments.splice(3, 1);
  segments.splice(1, 1);
  segments.splice(1, 0, merged);
  helpers.remapGroupRefsAfterMergeSplice(segments, [1, 3], ['color_ref'], 6);
  assert.equal(segments[2].color.name, 'green');
  assert.equal(segments[3].color_ref.headIdx, 2, '被删 1 个、回插 1 段：中间 head 不动');
  assert.equal(segments[4].color_ref.headIdx, 0, '指向前方 head 的 ref 不受影响');
});

test('remap after merge splice ignores out-of-range and empty inputs', () => {
  const segments = [{ color_ref: { name: 'red', headIdx: 0 } }];
  assert.equal(helpers.remapGroupRefsAfterMergeSplice(segments, [], ['color_ref'], 1), 0);
  assert.equal(helpers.remapGroupRefsAfterMergeSplice(segments, [99, -3], ['color_ref'], 1), 0);
  assert.equal(segments[0].color_ref.headIdx, 0);
  assert.equal(helpers.remapGroupRefsAfterMergeSplice(null, [0], undefined, 1), 0);
});

test('resolveMergedColorInheritance continues v2 groups and plans independent same-name crosses', () => {
  const project = { schema: 'moy.asr.project.v2', subtitle_groups: { color: [
    { id: 'red-a', value: { name: 'red', value: '#e74c3c' } },
    { id: 'red-b', value: { name: 'red', value: '#e74c3c' } },
    { id: 'green', value: { name: 'green' } },
  ] } };
  const segments = [
    { color_group_id: 'red-a' }, { color_group_id: 'red-a' },
    { color_group_id: 'red-b' }, { color_group_id: 'green' }, {},
  ];
  const continued = helpers.resolveMergedColorInheritance(segments, [0, 1], project);
  assert.equal(continued.groupInherited, true);
  assert.equal(continued.groupId, 'red-a');
  assert.equal(continued.value, null);
  const materialized = helpers.resolveMergedColorInheritance(segments, [1, 2], project);
  assert.equal(materialized.groupInherited, false);
  assert.equal(materialized.groupId, null);
  assert.deepEqual(JSON.parse(JSON.stringify(materialized.value)), { name: 'red', value: '#e74c3c' });
  assert.equal(helpers.resolveMergedColorInheritance(segments, [0, 3], project).value, null);
  assert.equal(helpers.resolveMergedColorInheritance(segments, [0, 4], project).value, null);
  const missing = [{ color_group_id: 'missing' }, { color_group_id: 'red-a' }];
  assert.equal(helpers.resolveMergedColorInheritance(missing, [0, 1], project).value, null);
});

test('resolveMergedColorInheritance rejects null and invalid inputs without changing them', () => {
  const segments = [{ color_group_id: 'red' }, { color_group_id: 'red' }];
  const project = { subtitle_groups: { color: [{ id: 'red', value: { name: 'red' } }] } };
  for (const [source, indexes] of [
    [null, [0, 1]], [undefined, [0]], [{}, [0]],
    [segments, null], [segments, undefined], [segments, {}], [segments, []],
    [segments, [-1, 0]], [segments, [0, 2]], [segments, [0, 0.5]],
    [segments, [0, '1']], [segments, [0, NaN]], [[null, {}], [0, 1]],
    [[{ color_group_id: 'red' }, 'invalid'], [0, 1]],
  ]) {
    assert.deepEqual(JSON.parse(JSON.stringify(helpers.resolveMergedColorInheritance(source, indexes, project))),
      { groupId: null, value: null, groupInherited: false });
  }
  assert.deepEqual(segments, [{ color_group_id: 'red' }, { color_group_id: 'red' }]);
});

test('resolveMergedColorInheritance uses v2 group values and returns independent copies', () => {
  const project = { subtitle_groups: { color: [
    { id: 'red-a', value: { name: 'red', value: { hex: '#aa0000' } } },
    { id: 'red-b', value: { name: 'red', value: '#bb0000' } },
  ] } };
  const segments = [
    { color_group_id: 'red-a' }, { color_group_id: 'red-a' },
    { color_group_id: 'red-b' }, { color_group_id: 'red-b' },
  ];
  const before = structuredClone({ segments, project });
  const indexes = Object.freeze([1, 2]);
  const merged = helpers.resolveMergedColorInheritance(segments, indexes, project);
  assert.equal(merged.value.name, 'red');
  assert.deepEqual(JSON.parse(JSON.stringify(merged.value.value)), { hex: '#aa0000' });
  merged.value.value.hex = '#ffffff';
  assert.deepEqual({ segments, project }, before, 'cross-group inheritance deep-clones the source value');
  assert.equal(helpers.resolveMergedColorInheritance(segments, [0, 1], project).groupId, 'red-a');
  project.subtitle_groups.color[0].value.name = 'blue';
  assert.equal(helpers.resolveMergedColorInheritance(segments, [1, 2], project).value, null,
    'different effective group names cannot inherit a color');
});

test('remaps trailing color refs after merging four of six cues', () => {
  const segments = [{}, {}, {}, {}, { color: { name: 'green' } }, { color_ref: { name: 'green', headIdx: 4 } }];
  const originalLength = segments.length;
  segments.splice(0, 4, {});
  assert.equal(helpers.remapGroupRefsAfterMergeSplice(segments, [0, 1, 2, 3], ['color_ref'], originalLength), 1);
  assert.equal(segments.length, 3);
  assert.equal(segments[2].color_ref.headIdx, 1);
  assert.equal(segments[segments[2].color_ref.headIdx].color.name, 'green');
});

test('remaps all old indexes after merging noncontiguous cues in an eight-cue track', () => {
  const segments = [{}, {}, {}, {}, {}, {}, { color: { name: 'green' } }, { color_ref: { name: 'green', headIdx: 6 } }];
  const originalLength = segments.length;
  const indexes = [0, 2, 4, 5];
  for (const index of indexes.toReversed()) segments.splice(index, 1);
  segments.splice(0, 0, {});
  assert.equal(helpers.remapGroupRefsAfterMergeSplice(segments, indexes, ['color_ref'], originalLength), 1);
  assert.equal(segments.length, 5);
  assert.equal(segments[4].color_ref.headIdx, 3);
});

test('remaps a removed head beyond the post-merge length to the merged cue', () => {
  const segments = [{}, {}, {}, {}, {}, { color: { name: 'green' } }, { color_ref: { name: 'green', headIdx: 5 } }];
  const originalLength = segments.length;
  segments.splice(3, 3, { color: { name: 'green' } });
  helpers.remapGroupRefsAfterMergeSplice(segments, [3, 4, 5], ['color_ref'], originalLength);
  assert.equal(segments[4].color_ref.headIdx, 3);
});

test('remaps true tail and complete merges without changing earlier refs', () => {
  const segments = [
    { color: { name: 'red' } }, { color_ref: { name: 'red', headIdx: 0 } }, {}, {},
    { color: { name: 'green' } }, { color_ref: { name: 'green', headIdx: 4 } },
  ];
  segments.splice(4, 2, { color: { name: 'green' } });
  assert.equal(helpers.remapGroupRefsAfterMergeSplice(segments, [4, 5], ['color_ref'], 6), 0);
  assert.equal(segments[1].color_ref.headIdx, 0);
  assert.equal(segments[4].color.name, 'green');
  const wholeTrack = [{ color: { name: 'green' } }];
  assert.equal(helpers.remapGroupRefsAfterMergeSplice(wholeTrack, [0, 1, 2, 3, 4, 5], undefined, 6), 0);
  assert.deepEqual(wholeTrack, [{ color: { name: 'green' } }]);
});

test('remaps using explicit original length despite duplicate and invalid indexes', () => {
  const segments = [{}, { color: { name: 'green' } }, { color_ref: { name: 'green', headIdx: 4 } }];
  const indexes = [3, 0, 1, 2, 2, 6, 7, 8, 99, -1, 1.5];
  assert.equal(helpers.remapGroupRefsAfterMergeSplice(segments, indexes, ['color_ref'], 6), 1);
  assert.equal(segments[2].color_ref.headIdx, 1);
});

test('remap after merge requires a valid explicit pre-merge length', () => {
  for (const originalLength of [undefined, null, -1, 0, 2.5, Infinity]) {
    const segments = [{}, { color_ref: { headIdx: 2 } }];
    assert.equal(helpers.remapGroupRefsAfterMergeSplice(segments, [0, 1], ['color_ref'], originalLength), 0);
    assert.equal(segments[1].color_ref.headIdx, 2);
  }
});

test('finds A/D navigation targets from selection or playhead', () => {
  const segments = [
    { start: 1000, end: 2000 },
    { start: 2500, end: 3000, disabled: true },
    { start: 3500, end: 4500 },
    { start: 5000, end: 6000 },
  ];

  assert.equal(helpers.findCueNavigationTarget(segments, 2, 3500, -1, false), 1);
  assert.equal(helpers.findCueNavigationTarget(segments, 2, 3500, -1, true), 0);
  assert.equal(helpers.findCueNavigationTarget(segments, -1, 4000, -1, false), 1);
  assert.equal(helpers.findCueNavigationTarget(segments, -1, 4000, -1, true), 0);
  assert.equal(helpers.findCueNavigationTarget(segments, -1, 4000, 1, true), 3);
  assert.equal(helpers.findCueNavigationTarget(segments, -1, 3200, -1, true), 0);
  assert.equal(helpers.findCueNavigationTarget(segments, -1, 3200, 1, true), 2);
});

test('prefers the later subtitle at a shared playhead boundary', () => {
  const segments = [
    { start: 1000, end: 2000 },
    { start: 2000, end: 3000 },
    { start: 4000, end: 5000 },
  ];

  assert.equal(helpers.findCueNavigationTarget(segments, -1, 2000, -1), 0);
  assert.equal(helpers.findCueNavigationTarget(segments, -1, 2000, 1), 2);
});


test('finds the first enabled subtitle for optional SRT alignment', () => {
  const segments = [
    { start: 1200, text: 'disabled', disabled: true },
    { start: 2450, text: 'first', disabled: false },
    { start: 4000, text: 'next' },
  ];
  assert.equal(helpers.getSrtExportFirstIndex(segments, true), 1);
  assert.equal(helpers.getSrtExportFirstIndex(segments, false), -1);
  assert.equal(helpers.getSrtExportOffset(segments, true), 2450);
  assert.equal(helpers.getSrtExportOffset(segments, false), 0);
  assert.equal(helpers.getSrtExportOffset(segments), 0);
  assert.equal(helpers.getSrtExportOffset([{ start: 500, disabled: true }], true), 0);
  assert.equal(helpers.getSrtExportFirstIndex([{ start: 500, text: '' }, { start: 800, text: 'visible' }], true), 1);
});


test('only extends the first SRT cue to zero without shifting later cues', () => {
  const segments = [
    { start: 1200, end: 1800, text: 'first' },
    { start: 2400, end: 3000, text: 'later' },
  ];
  assert.equal(helpers.buildSrtPayload(segments, {
    alignFirstStart: true,
    formatTime: (timeMs) => `${timeMs}ms`,
  }), [
    '1',
    '0ms --> 1800ms',
    'first',
    '',
    '2',
    '2400ms --> 3000ms',
    'later',
    '',
  ].join('\n'));
});

test('builds ASS subtitles with the selected font, size, color and safe text', () => {
  const ass = helpers.buildAssPayload([
    { start: 1200, end: 3456, text: '你好\nHello, {tag}\\path' },
    { start: 5000, end: 5011, text: 'later' },
    { start: 6000, end: 7000, text: 'disabled', disabled: true },
  ], {
    alignFirstStart: true,
    appearance: { font_family: 'yahei', font_size: 32, color: '#123456' },
  });

  assert.equal(helpers.assColorFromHex('#123456'), '&H00563412');
  assert.equal(helpers.normalizeAssFontFamily('song'), 'SimSun');
  assert.equal(helpers.normalizeAssFontFamily('MAW, Test'), 'MAW Test');
  assert.equal(helpers.formatAssTime(0), '0:00:00.00');
  assert.equal(helpers.formatAssTime(Infinity), '0:00:00.00');
  assert.equal(helpers.formatAssTime(3723456), '1:02:03.46');
  assert.match(ass, /\[Script Info\][\s\S]*\[V4\+ Styles\][\s\S]*\[Events\]/);
  assert.match(ass, /PlayResX: 1920[\s\S]*PlayResY: 1080/);
  assert.match(ass, /Style: Default,Microsoft YaHei,128,&H00563412,&H00563412,/);
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:03\.46,Default,,0,0,0,,你好\\NHello, \\{tag\\}\\\\path/);
  assert.match(ass, /Dialogue: 0,0:00:05\.00,0:00:05\.01,Default,,0,0,0,,later/);
  assert.doesNotMatch(ass, /disabled/);
});

test('global ASS emphasis syntax migrates from the active main style and respects explicit settings', () => {
  const legacy = {
    assignments: { assExportProfileId: 'custom-profile' },
    assProfiles: [{ id: 'custom-profile', styleId: 'custom-style' }],
    styles: [{ id: 'ass', emphasisSyntax: 'none' }, { id: 'custom-style', emphasisSyntax: 'single' }],
  };
  assert.equal(helpers.normalizeEditorSettings({}, legacy).assEmphasisSyntax, 'both');
  assert.equal(helpers.normalizeEditorSettings({ assEmphasisSyntax: 'double' }, legacy).assEmphasisSyntax, 'both');
  assert.equal(helpers.normalizeEditorSettings({}, { styles: [{ id: 'ass', emphasisSyntax: 'none' }] }).assEmphasisSyntax, 'none');
  assert.equal(Object.hasOwn(helpers.normalizeAssStyle({ emphasisSyntax: 'single' }), 'emphasisSyntax'), false);
});

test('ASS emphasis syntax colors only marked runs and preserves other export modes', () => {
  const cue = [{ start: 0, end: 1000, text: '前 **重点** 后 **再次**', color: { name: 'yellow' } }];
  const options = {
    assProfile: { id: 'ass', styleId: 'ass', animations: {} },
    assStyle: { id: 'ass', fontSize: 72, emphasisScale: 1.1, primaryColor: '#123456', outlineColor: '#000000',
      emphasisColor: '#ff0000', emphasisStyle: 'text' },
    appearance: { ass_color_style: 'text' },
  };
  const ass = helpers.buildAssPayload(cue, options);
  assert.match(ass, /前 \{\\1c&H000000FF&\\fs\d+\}重点\{\\1c&H001FCAF9&\\fs\d+\} 后 \{\\1c&H000000FF&\\fs\d+\}再次\{\\1c&H001FCAF9&\\fs\d+\}/);
  assert.match(ass, /\\fs79/);
  const enlarged = helpers.buildAssPayload(cue, {
    ...options, assStyle: { ...options.assStyle, fontSize: 40, emphasisScale: 1.25 },
  });
  assert.match(enlarged, /\{\\1c&H000000FF&\\fs50\}重点\{\\1c&H001FCAF9&\\fs40\}/);
  assert.doesNotMatch(ass, /\*\*/);
  const stroke = helpers.buildAssPayload(cue, {
    ...options, assStyle: { ...options.assStyle, emphasisStyle: 'stroke' },
  });
  assert.match(stroke, /\{\\3c&H000000FF&\\fs\d+\}重点\{\\3c&H00000000&\\fs\d+\}/);
  const disabled = helpers.buildAssPayload(cue, {
    ...options, assEmphasisSyntax: 'none',
  });
  assert.match(disabled, /前 \*\*重点\*\* 后 \*\*再次\*\*/);
  assert.match(helpers.buildAssPayload(cue), /前 \*\*重点\*\* 后/);
  assert.deepEqual(Array.from(helpers.assEmphasisRuns('a *b* **c**', 'single'), (run) => run.emphasized), [false, true, false, true]);
  const tracks = helpers.buildAssPayload(cue, {
    ...options,
    assExtensionStyle: { id: 'ass-extension', fontSize: 54, emphasisSyntax: 'none', emphasisColor: '#00ff00', emphasisScale: 1.5 },
    extensionSegments: [{ start: 0, end: 1000, text: '副 **重点**' }],
    overlaySegments: [{ start: 0, end: 1000, text: '叠 **重点**' }],
  });
  assert.match(tracks, /Dialogue: 1,[^\n]*副 \{\\1c&H0000FF00&\\fs81\}重点\{\\1c&H001FCAF9&\\fs54\}/);
  assert.match(tracks, /Dialogue: 2,[^\n]*叠 \{\\1c&H000000FF&\\fs\d+\}重点/);
  assert.equal(helpers.normalizeAssStyle({ emphasisScale: 1.27 }).emphasisScale, 1.25);
  assert.equal(helpers.normalizeAssStyle({ emphasisScale: 5 }).emphasisScale, 1.5);
  assert.equal(helpers.normalizeAssStyle({ emphasisScale: 'bad' }).emphasisScale, 1.3);
});

test('ASS underscore markers render as local underline alongside emphasis', () => {
  const text = '前 _下划线_ 与 _**共同**_ 后';
  const runs = Array.from(helpers.assInlineStyleRuns(text, 'double'), (run) => ({ ...run }));
  assert.deepEqual(runs, [
    { text: '前 ', emphasized: false, underlined: false, struck: false, size: null, comment: false, italic: false },
    { text: '下划线', emphasized: false, underlined: true, struck: false, size: null, comment: false, italic: false },
    { text: ' 与 ', emphasized: false, underlined: false, struck: false, size: null, comment: false, italic: false },
    { text: '共同', emphasized: true, underlined: true, struck: false, size: null, comment: false, italic: false },
    { text: ' 后', emphasized: false, underlined: false, struck: false, size: null, comment: false, italic: false },
  ]);
  const options = {
    assProfile: { id: 'ass', styleId: 'ass', animations: {} },
    assStyle: { id: 'ass', fontSize: 72, primaryColor: '#ffffff', emphasisColor: '#ff0000', emphasisScale: 1.25 },
  };
  const ass = helpers.buildAssPayload([{ start: 0, end: 1000, text }], options);
  assert.match(ass, /前 \{\\u1\}下划线\{\\u0\} 与 \{\\1c&H000000FF&\\fs90\\u1\}共同\{\\1c&H00FFFFFF&\\fs72\\u0\} 后/);
  assert.doesNotMatch(ass, /_下划线_|_\*\*共同\*\*_/);
  const disabledEmphasis = helpers.buildAssPayload([{ start: 0, end: 1000, text: '_下划线_ **原文**' }], {
    ...options, assEmphasisSyntax: 'none',
  });
  assert.match(disabledEmphasis, /\{\\u1\}下划线\{\\u0\} \*\*原文\*\*/);
  const alreadyUnderlined = helpers.buildAssPayload([{ start: 0, end: 1000, text: '_下划线_' }], {
    ...options, assStyle: { ...options.assStyle, underline: true },
  });
  assert.match(alreadyUnderlined, /Dialogue: 0,[^\n]*,,下划线/);
  assert.doesNotMatch(alreadyUnderlined, /\\u0/);
  assert.match(helpers.buildAssPayload([{ start: 0, end: 1000, text: '_下划线_' }]), /_下划线_/);
  assert.deepEqual(Array.from(helpers.assInlineStyleRuns('foo_bar_baz _未闭合', 'double'), (run) => run.text),
    ['foo_bar_baz _未闭合']);
});

test('ASS %%…%% subdued and //…// italic markers parse and export independently', () => {
  const text = '前 %%弱化%% 中 //斜体// 后';
  const runs = Array.from(helpers.assInlineStyleRuns(text, 'double'), (run) => ({ ...run }));
  assert.deepEqual(runs.map((run) => [run.text, run.comment, run.italic]), [
    ['前 ', false, false], ['弱化', true, false], [' 中 ', false, false],
    ['斜体', false, true], [' 后', false, false],
  ]);
  const options = {
    assProfile: { id: 'ass', styleId: 'ass', animations: {} },
    assStyle: { id: 'ass', fontSize: 40, commentColor: '#888888' },
    assExtensionStyle: { id: 'ass-extension', fontSize: 40, commentColor: '#888888' },
    extensionSegments: [{ start: 0, end: 1000, text }],
    overlaySegments: [{ start: 0, end: 1000, text }],
  };
  const cues = [{ start: 0, end: 1000, text }];
  const events = helpers.buildAssPayload(cues, options).split('\n').filter((line) => line.startsWith('Dialogue:'));
  assert.equal(events.length, 3);
  // 弱化 run 换注释色，斜体 run 写 \i 标签；两者互不干扰。
  events.forEach((line) => assert.match(line,
    /前 \{\\1c&H00888888&\}弱化\{\\1c&H[0-9A-F]{8}&\} 中 \{\\i1\}斜体\{\\i0\} 后/));
  // 样式级斜体已开启时不再写 \i 切换标签。
  const styleItalic = helpers.buildAssPayload(cues, {
    ...options, assStyle: { ...options.assStyle, italic: true },
    assExtensionStyle: { ...options.assExtensionStyle, italic: true },
  });
  styleItalic.split('\n').filter((line) => line.startsWith('Dialogue:'))
    .forEach((line) => assert.doesNotMatch(line, /\\i[01]/));
  // 同一段文字同时弱化+斜体：两个标记可嵌套，标签叠加。
  const mixedRuns = Array.from(helpers.assInlineStyleRuns('%%//又弱又斜//%%', 'double'),
    (run) => [run.text, run.comment, run.italic]);
  assert.deepEqual(mixedRuns, [['又弱又斜', true, true]]);
  // 孤儿符号与单个 % 字面保留。
  assert.equal(helpers.assInlineStyleRuns('//未配对 %50 100%%', 'double')
    .map((run) => run.text).join(''), '//未配对 %50 100%%');
});

test('ASS accepts single and double stars and tildes together, including nested delimiter widths', () => {
  const text = '*单星* **双星** ~单波浪~ ~~双波浪~~';
  for (const syntax of ['both', 'single', 'double']) {
    const runs = Array.from(helpers.assInlineStyleRuns(text, syntax), (run) => ({ ...run }));
    assert.equal(runs.map((run) => run.text).join(''), '单星 双星 单波浪 双波浪');
    assert.deepEqual(runs.filter((run) => run.emphasized).map((run) => run.text), ['单星', '双星']);
    assert.deepEqual(runs.filter((run) => run.struck).map((run) => run.text), ['单波浪', '双波浪']);
  }
  for (const text of ['*前 **内层** 后*', '**前 *内层* 后**']) {
    const runs = Array.from(helpers.assInlineStyleRuns(text, 'both'));
    assert.equal(runs.map((run) => run.text).join(''), '前 内层 后');
    assert.ok(runs.every((run) => run.emphasized));
  }
  const strikeRuns = Array.from(helpers.assInlineStyleRuns('~前 ~~内层~~ 后~', 'none'));
  assert.equal(strikeRuns.map((run) => run.text).join(''), '前 内层 后');
  assert.ok(strikeRuns.every((run) => run.struck));
  assert.equal(helpers.assInlineStyleRuns('***原文*** ~未闭合 **未闭合', 'both')
    .map((run) => run.text).join(''), '***原文*** ~未闭合 **未闭合');
  const cues = [{ start: 0, end: 1000, text }];
  const ass = helpers.buildAssPayload(cues, {
    assProfile: { id: 'ass', styleId: 'ass', animations: {} },
    assStyle: { id: 'ass', emphasisScale: 1 },
    assExtensionStyle: { id: 'ass-extension', emphasisScale: 1 },
    extensionSegments: cues, overlaySegments: cues,
  });
  const events = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
  assert.equal(events.length, 3);
  events.forEach((line) => {
    assert.doesNotMatch(line, /[~*]/);
    assert.match(line, /\{\\s1\}单波浪\{\\s0\} \{\\s1\}双波浪\{\\s0\}/);
    assert.match(line, /\}单星\{/);
    assert.match(line, /\}双星\{/);
  });
  // SRT/TXT 纯文本出口随任务 4 剥离成对 MASS 符号（孤儿保留字面）
  assert.ok(helpers.buildSrtPayload(cues).includes('单星 双星 单波浪 双波浪'));
  assert.ok(!helpers.buildSrtPayload(cues).includes('~'));
  assert.equal(helpers.buildSrtPayload([{ start: 0, end: 1000, text: '~未闭合 **未闭合' }])
    .split('\n')[2], '~未闭合 **未闭合');
});

test('ASS special text checkboxes independently disable marker parsing and preserve disabled markers', () => {
  const text = '*强调* _下划线_ ~删除~ -小字- +大字+';
  const switches = [
    ['assEmphasisSyntax', 'none', '*强调*'],
    ['assUnderlineEnabled', false, '_下划线_'],
    ['assStrikeEnabled', false, '~删除~'],
    ['assSmallTextEnabled', false, '-小字-'],
    ['assLargeTextEnabled', false, '+大字+'],
  ];
  for (const [key, value, marker] of switches) {
    const options = { [key]: value };
    const runs = helpers.assInlineStyleRuns(text, options.assEmphasisSyntax || 'both', options);
    assert.ok(runs.map((run) => run.text).join('').includes(marker));
    const cues = [{ start: 0, end: 1000, text }];
    const ass = helpers.buildAssPayload(cues, {
      ...options, assProfile: { id: 'ass', styleId: 'ass', animations: {} },
      assStyle: { id: 'ass' }, assExtensionStyle: { id: 'ass-extension' },
      extensionSegments: cues, overlaySegments: cues,
    });
    ass.split('\n').filter((line) => line.startsWith('Dialogue:')).forEach((line) => assert.ok(line.includes(marker)));
    if (key !== 'assEmphasisSyntax') {
      assert.equal(helpers.normalizeEditorSettings(options)[key], false);
      assert.equal(helpers.normalizeEditorSettings()[key], true);
    }
  }
  const off = Object.fromEntries(switches.map(([key, value]) => [key, value]));
  assert.equal(helpers.assInlineStyleRuns(text, 'none', off).map((run) => run.text).join(''), text);
});

test('ASS subdued and italic toggles disable parsing and normalize to enabled by default', () => {
  const text = '%%弱化%% //斜体//';
  for (const [key, marker] of [['assCommentEnabled', '%%弱化%%'], ['assItalicEnabled', '//斜体//']]) {
    const options = { [key]: false };
    const runs = helpers.assInlineStyleRuns(text, 'both', options);
    assert.ok(runs.map((run) => run.text).join('').includes(marker));
    const cues = [{ start: 0, end: 1000, text }];
    const ass = helpers.buildAssPayload(cues, {
      ...options, assProfile: { id: 'ass', styleId: 'ass', animations: {} },
      assStyle: { id: 'ass' }, assExtensionStyle: { id: 'ass-extension' },
      extensionSegments: cues, overlaySegments: cues,
    });
    ass.split('\n').filter((line) => line.startsWith('Dialogue:'))
      .forEach((line) => assert.ok(line.includes(marker)));
    assert.equal(helpers.normalizeEditorSettings(options)[key], false);
    assert.equal(helpers.normalizeEditorSettings()[key], true);
  }
  const off = { assCommentEnabled: false, assItalicEnabled: false };
  assert.equal(helpers.assInlineStyleRuns(text, 'both', off).map((run) => run.text).join(''), text);
});

test('the none symbol rule preserves fixed-double markers in preview runs and every ASS track', () => {
  const text = '%%弱化%% //斜体//';
  const cues = [{ start: 0, end: 1000, text }];
  for (const rule of ['none', 'double', 'both']) {
    const settings = helpers.normalizeEditorSettings({ assSpecialSymbolRule: rule });
    const runs = Array.from(helpers.assInlineStyleRuns(text, settings.assEmphasisSyntax, settings));
    assert.equal(runs.map(run => run.text).join(''), rule === 'none' ? text : '弱化 斜体');
    assert.equal(runs.some(run => run.comment), rule !== 'none');
    assert.equal(runs.some(run => run.italic), rule !== 'none');
    const ass = helpers.buildAssPayload(cues, { ...settings,
      assProfile: { animations: {} }, assStyle: { id: 'ass' },
      assExtensionStyle: { id: 'ass-extension' }, extensionSegments: cues, overlaySegments: cues });
    const events = ass.split('\n').filter(line => line.startsWith('Dialogue:'));
    assert.equal(events.length, 3);
    events.forEach(line => {
      if (rule === 'none') {
        assert.ok(line.includes(text));
        assert.doesNotMatch(line, /\\i[01]/);
      } else {
        assert.doesNotMatch(line, /%%|\/\//);
        assert.match(line, /\\i1/);
      }
    });
  }
});

test('ASS inline strike and size markers restore the base style and use each track style scale', () => {
  const text = '前 ~~删除~~ -小字- +大字+ 后';
  const options = {
    assProfile: { id: 'ass', styleId: 'ass', animations: {} },
    assStyle: { id: 'ass', fontSize: 40 },
    assExtensionStyle: { id: 'ass-extension', fontSize: 40 },
    extensionSegments: [{ start: 0, end: 1000, text }],
    overlaySegments: [{ start: 0, end: 1000, text }],
  };
  const cues = [{ start: 0, end: 1000, text }];
  const events = helpers.buildAssPayload(cues, options).split('\n').filter((line) => line.startsWith('Dialogue:'));
  assert.equal(events.length, 3);
  events.forEach((line) => assert.match(line, /前 \{\\s1\}删除\{\\s0\} \{\\fs32\}小字\{\\fs40\} \{\\fs60\}大字\{\\fs40\} 后/));
  const custom = helpers.buildAssPayload(cues, { ...options, assStyle: { ...options.assStyle, smallTextScale: 0.6, largeTextScale: 2 } });
  assert.match(custom, /\{\\fs24\}小字\{\\fs40\} \{\\fs80\}大字\{\\fs40\}/);
  assert.match(custom.split('\n').find((line) => line.startsWith('Dialogue: 1,')), /\{\\fs32\}小字\{\\fs40\} \{\\fs60\}大字\{\\fs40\}/);
  const strikeBase = helpers.buildAssPayload(cues, { ...options, assStyle: { ...options.assStyle, strikeOut: true } });
  assert.match(strikeBase, /Dialogue: 0,[^\n]*前 删除 /);
  assert.doesNotMatch(strikeBase.split('\n').find((line) => line.startsWith('Dialogue: 0,')), /\\s0/);
  assert.match(helpers.buildAssPayload(cues), /~~删除~~ -小字- \+大字\+/);
  assert.deepEqual(Array.from(helpers.assInlineStyleRuns('foo-bar-baz C++ 1+2+3 -未闭合', 'none'), (run) => run.text),
    ['foo-bar-baz C++ 1+2+3 -未闭合']);
  const combined = Array.from(helpers.assInlineStyleRuns('~~-**组合**-~~', 'double'), (run) => ({ ...run }));
  assert.deepEqual(combined, [{ text: '组合', emphasized: true, underlined: false, struck: true, size: 'small', comment: false, italic: false }]);
  const style = helpers.normalizeAssStyle({ smallTextScale: 0.63, largeTextScale: 5 });
  assert.equal(style.smallTextScale, 0.65);
  assert.equal(style.largeTextScale, 3);
  assert.equal(helpers.normalizeAssStyle().smallTextScale, 0.8);
  assert.equal(helpers.normalizeAssStyle().largeTextScale, 1.5);
});

test('keeps browser and server ASS defaults identical while preserving saved parameters', () => {
  const result = spawnSync(PYTHON_COMMAND, pythonCommandArgs(['-c',
    'import json; from maw.ass_styles import default_ass_style_library; print(json.dumps(default_ass_style_library()))']),
  { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
  assert.equal(result.status, 0, result.stderr);
  const browser = JSON.parse(JSON.stringify(helpers.defaultAssStyleLibrary()));
  const server = JSON.parse(result.stdout);
  for (const library of [browser, server]) for (const style of library.styles) delete style.fontName;
  assert.deepEqual(browser, server);
  assert.deepEqual(browser.assProfiles[0].animations.fad, { enabled: false, inMs: 250, outMs: 250 });
  assert.deepEqual(browser.assProfiles[0].animations.pop, { enabled: false, fromScale: 0.7, inMs: 120, accel: 1 });
  const saved = helpers.defaultAssStyleLibrary();
  Object.assign(saved.styles.find(style => style.id === 'ass'), {
    fontName: 'Arial', fontSize: 72, emphasisScale: 1.1, backColor: '#000000', backOpacity: 100,
    bold: false, outline: 4, marginV: 80,
  });
  for (const fadEnabled of [true, false]) for (const popEnabled of [true, false]) {
    Object.assign(saved.assProfiles[0].animations.fad, { enabled: fadEnabled, inMs: 150, outMs: 300 });
    Object.assign(saved.assProfiles[0].animations.pop, { enabled: popEnabled, fromScale: 0.8, inMs: 200 });
    const serialized = JSON.stringify(helpers.normalizeAssStyleLibrary(saved));
    assert.deepEqual(JSON.parse(serialized), JSON.parse(JSON.stringify(saved)));
    assert.deepEqual(JSON.parse(JSON.stringify(helpers.normalizeAssStyleLibrary(JSON.parse(serialized)))), JSON.parse(serialized));
  }
});

test('default ASS profile leaves ordinary cues unanimated in export and preview', () => {
  const library = helpers.defaultAssStyleLibrary();
  const profile = helpers.assProfileForId(library, 'ass');
  const ass = helpers.buildAssPayload([{ start: 0, end: 1000, text: 'ordinary cue' }], {
    assProfile: profile, assStyle: helpers.assStyleForId(library, 'ass'),
  });
  const dialogue = ass.split('\n').filter(line => line.startsWith('Dialogue:'));
  assert.equal(dialogue.length, 1);
  assert.ok(dialogue[0].endsWith(',,ordinary cue'), dialogue[0]);
  assert.doesNotMatch(dialogue[0], /\\(?:fad|fade|t|fscx|fscy)\b/);
  for (const elapsed of [0, 60, 500, 940]) {
    const state = helpers.assPreviewAnimationState(profile, elapsed, 1000);
    assert.equal(state.opacity, 1);
    assert.equal(state.popScale, 1);
    assert.equal(state.transformProgress, null);
  }
});

test('explicit ASS fad and pop switches still animate ordinary cues', () => {
  for (const [fadEnabled, popEnabled] of [[true, false], [false, true], [true, true]]) {
    const library = helpers.defaultAssStyleLibrary();
    library.assProfiles[0].animations.fad.enabled = fadEnabled;
    library.assProfiles[0].animations.pop.enabled = popEnabled;
    const profile = helpers.assProfileForId(library, 'ass');
    const ass = helpers.buildAssPayload([{ start: 0, end: 1000, text: 'ordinary cue' }], {
      assProfile: profile, assStyle: helpers.assStyleForId(library, 'ass'),
    });
    const dialogue = ass.split('\n').find(line => line.startsWith('Dialogue:'));
    assert.equal(dialogue.includes('\\fad(250,250)'), fadEnabled);
    assert.equal(dialogue.includes('\\fscx70\\fscy70\\t(0,120,1,\\fscx100\\fscy100)'), popEnabled);
    const start = helpers.assPreviewAnimationState(profile, 0, 1000);
    assert.equal(start.opacity, fadEnabled ? 0 : 1);
    assert.equal(start.popScale, popEnabled ? 0.7 : 1);
    const end = helpers.assPreviewAnimationState(profile, 500, 1000);
    assert.equal(end.opacity, 1);
    assert.equal(end.popScale, 1);
  }
});

test('default-off ASS switches retain single-cue fade and pop marker effects', () => {
  const library = helpers.defaultAssStyleLibrary();
  const profile = helpers.assProfileForId(library, 'ass');
  const segments = ['>>fade<<', '{{pop}}', '>>{{both}}<<', 'ordinary cue']
    .map((text, index) => ({ start: index * 1000, end: (index + 1) * 1000, text }));
  const ass = helpers.buildAssPayload(segments, {
    assProfile: profile, assStyle: helpers.assStyleForId(library, 'ass'),
  });
  const dialogue = ass.split('\n').filter(line => line.startsWith('Dialogue:'));
  assert.equal(dialogue.length, 4);
  assert.ok(dialogue[0].endsWith('{\\fad(250,250)}fade'), dialogue[0]);
  assert.ok(dialogue[1].endsWith('{\\fscx70\\fscy70\\t(0,120,1,\\fscx100\\fscy100)}pop'), dialogue[1]);
  assert.ok(dialogue[2].endsWith('{\\fscx70\\fscy70\\t(0,120,1,\\fscx100\\fscy100)\\fad(250,250)}both'), dialogue[2]);
  assert.ok(dialogue[3].endsWith(',,ordinary cue'), dialogue[3]);
  const markers = helpers.assSentenceAnimationTags(segments[2].text, profile, 'both');
  const state = helpers.assPreviewAnimationState(profile, 60, 1000, markers);
  assert.equal(state.opacity, 60 / 250);
  assert.equal(state.popScale, 0.85);
});

test('keeps all 64 legacy ASS styles and their references when adding the extension builtin', () => {
  const legacy = {
    version: 1,
    styles: [
      { id: 'default', name: 'SRT 默认' }, { id: 'ass', name: 'ASS' },
      ...Array.from({ length: 62 }, (_, index) => ({ id: `custom-${index}`, name: `Custom ${index}` })),
    ],
    assProfiles: [{ id: 'last-profile', name: 'Last profile', styleId: 'custom-61' }],
    assignments: { srtBurnStyleId: 'custom-61', assExtensionStyleId: 'custom-61' },
  };
  const migrated = helpers.normalizeAssStyleLibrary(legacy);
  assert.equal(migrated.styles.length, 65);
  assert.ok(migrated.styles.some(style => style.id === 'ass-extension'));
  assert.ok(migrated.styles.some(style => style.id === 'custom-61'));
  assert.equal(migrated.assProfiles.find(profile => profile.id === 'last-profile').styleId, 'custom-61');
  assert.equal(migrated.assignments.srtBurnStyleId, 'custom-61');
  assert.equal(migrated.assignments.assExtensionStyleId, 'custom-61');
  const reopened = helpers.normalizeAssStyleLibrary(JSON.parse(JSON.stringify(migrated)));
  assert.deepEqual(JSON.parse(JSON.stringify(reopened)), JSON.parse(JSON.stringify(migrated)));
});

test('ASS outline and shadow opacity map to alpha bytes and rgba previews', () => {
  // 旧样式没有不透明度字段：归一化补 100（不透明），导出与旧字节一致。
  const legacy = helpers.normalizeAssStyle({ id: 'legacy', outlineColor: '#112233', backColor: '#000000' });
  assert.equal(legacy.outlineOpacity, 100);
  assert.equal(legacy.backOpacity, 100);
  assert.match(helpers.assStyleLine(legacy, 'Legacy'), /&H00332211,&H00000000/);

  const style = helpers.normalizeAssStyle({
    id: 'alpha', outlineColor: '#112233', backColor: '#445566', outlineOpacity: 50, backOpacity: 0,
  });
  const line = helpers.assStyleLine(style, 'Alpha');
  assert.match(line, /&H80332211,&HFF665544/);
  assert.equal(helpers.assAlphaFromOpacity(100), 0);
  assert.equal(helpers.assAlphaFromOpacity(50), 128);
  assert.equal(helpers.assAlphaFromOpacity(0), 255);
  assert.equal(helpers.assAlphaFromOpacity(150), 0);
  assert.equal(helpers.assAlphaFromOpacity(30), 179);
  assert.equal(helpers.assAlphaFromOpacity(70), 77);
  assert.equal(helpers.assAlphaFromOpacity(50.5), 126);
  assert.equal(helpers.assAlphaFromOpacity(NaN), 0);
  const alphaStyle = helpers.normalizeAssStyle({ outlineOpacity: 50.5, backOpacity: null });
  assert.equal(alphaStyle.outlineOpacity, 51);
  assert.equal(alphaStyle.backOpacity, 0);
  assert.equal(helpers.assColorFromHex('#112233', '#000000', 50), '&H80332211');
  assert.equal(helpers.assCssColorWithOpacity('#112233', 100), 'rgba(17, 34, 51, 1)');
  assert.equal(helpers.assCssColorWithOpacity('#112233', 0), 'rgba(17, 34, 51, 0)');
  assert.equal(helpers.assCssColorWithOpacity('#112233', 40), 'rgba(17, 34, 51, 0.4)');
  // 非法值回落默认色与默认不透明度。
  assert.equal(helpers.assCssColorWithOpacity('not-a-color', 30), 'rgba(255, 255, 255, 0.3)');
  assert.equal(helpers.assColorFromHex('nope', '#112233', 50), '&H80332211');
});

test('builds ASS metadata and five palette styles at the source video resolution', () => {
  const ass = helpers.buildAssPayload([
    { start: 0, end: 1000, text: 'red line', color: { name: 'red' } },
    { start: 1200, end: 2200, text: 'plain line' },
  ], {
    title: 'project-name',
    mediaMetadata: { video_width: 3840, video_height: 2160 },
    appearance: { font_size: 32, font_family: 'sans', color: '#ffffff' },
  });

  assert.match(ass, /Title: project-name/);
  assert.match(ass, /PlayResX: 3840[\s\S]*PlayResY: 2160/);
  // 无 assProfile 时走 legacy 外观导出：预览字体键 'sans' 固定映射 Arial。
  assert.match(ass, /Style: Default,Arial,256,/);
  assert.match(ass, /Style: YELLOW,Arial,256,&H001FCAF9,&H001FCAF9,/);
  assert.match(ass, /Style: GREEN,Arial,256,&H006ABB66,&H006ABB66,/);
  assert.match(ass, /Style: RED,Arial,256,&H006F7FF0,&H006F7FF0,/);
  assert.match(ass, /Style: PURPLE,Arial,256,&H00E689BF,&H00E689BF,/);
  assert.match(ass, /Style: BLUE,Arial,256,&H00FAA761,&H00FAA761,/);
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:01\.00,RED,,0,0,0,,red line/);
  assert.match(ass, /Dialogue: 0,0:00:01\.20,0:00:02\.20,Default,,0,0,0,,plain line/);
});

test('migrates legacy builtin names while preserving custom names', () => {
  const library = helpers.normalizeAssStyleLibrary({
    styles: [
      { id: 'ass', name: 'ASS' },
      { id: 'default', name: 'SRT 默认' },
    ],
    assProfiles: [{ id: 'ass', name: 'ASS' }],
  });
  assert.equal(helpers.assStyleForId(library, 'ass').name, 'ASS 默认样式');
  assert.equal(helpers.assProfileForId(library, 'ass').name, 'ASS 输出方案');
  assert.equal(helpers.assStyleForId(library, 'default').name, 'SRT 渲染样式');

  // 用户自定义过的名字不被迁移覆盖。
  const renamed = helpers.normalizeAssStyleLibrary({
    styles: [{ id: 'ass', name: '我的字幕样式' }, { id: 'default', name: '我的烧录样式' }],
    assProfiles: [{ id: 'ass', name: '我的方案' }],
  });
  assert.equal(helpers.assStyleForId(renamed, 'ass').name, '我的字幕样式');
  assert.equal(helpers.assStyleForId(renamed, 'default').name, '我的烧录样式');
  assert.equal(helpers.assProfileForId(renamed, 'ass').name, '我的方案');
});

test('preserves saved subtitle palette colors while applying new defaults to missing values', () => {
  assert.equal(helpers.normalizeSubtitleColorPalette().yellow, '#f9ca1f');
  assert.equal(helpers.normalizeSubtitleColorPalette({ yellow: '#c4a019' }).yellow, '#c4a019');
  assert.equal(helpers.normalizeSubtitleColorPalette([{ name: 'yellow', value: '#c4a019' }]).yellow, '#c4a019');
});

test('migrates the legacy builtin extension style color while preserving custom colors', () => {
  const library = helpers.normalizeAssStyleLibrary({
    styles: [{ id: 'ass-extension', primaryColor: '#ffd34d' }],
    assProfiles: [{ id: 'ass' }],
  });
  assert.equal(helpers.assStyleForId(library, 'ass-extension').primaryColor, '#f9ca1f');

  const customized = helpers.normalizeAssStyleLibrary({
    styles: [{ id: 'ass-extension', primaryColor: '#ff0000' }],
    assProfiles: [{ id: 'ass' }],
  });
  assert.equal(helpers.assStyleForId(customized, 'ass-extension').primaryColor, '#ff0000');
  const previousDefault = helpers.normalizeAssStyleLibrary({
    styles: [{ id: 'ass-extension', primaryColor: '#eac953' }],
  });
  assert.equal(helpers.assStyleForId(previousDefault, 'ass-extension').primaryColor, '#eac953');
});

test('migrates v1 emphasis defaults for builtins without changing custom or current values', () => {
  const legacy = helpers.normalizeAssStyleLibrary({
    version: 1,
    styles: [
      { id: 'default', emphasisScale: 1 },
      { id: 'ass', emphasisScale: 1 },
      { id: 'ass-extension', emphasisScale: 1 },
      { id: 'custom-one', emphasisScale: 1 },
    ],
  });
  assert.equal(legacy.version, 2);
  for (const id of ['default', 'ass', 'ass-extension']) {
    assert.equal(helpers.assStyleForId(legacy, id).emphasisScale, 1.1);
  }
  assert.equal(helpers.assStyleForId(legacy, 'custom-one').emphasisScale, 1);
  const current = helpers.normalizeAssStyleLibrary({
    version: 2,
    styles: [{ id: 'ass', emphasisScale: 1 }],
  });
  assert.equal(helpers.assStyleForId(current, 'ass').emphasisScale, 1);
  assert.equal(helpers.defaultAssStyleLibrary().version, 2);
  assert.equal(helpers.assStyleForId(helpers.defaultAssStyleLibrary(), 'ass').emphasisScale, 1.3);
});

test('normalizes ASS libraries without corrupting comma-delimited animation tags', () => {
  const library = helpers.normalizeAssStyleLibrary({
    styles: [{ id: 'motion', name: 'Motion' }],
    assProfiles: [{
      id: 'motion-profile', styleId: 'motion',
      animations: { t: { enabled: true, tags: String.raw`{\pos(10,20)\clip(0,0,100,100)}` } },
    }],
  });
  const profile = helpers.assProfileForId(library, 'motion-profile');

  assert.equal(
    profile.animations.t.tags,
    String.raw`\pos(10,20)\clip(0,0,100,100)`,
  );
  assert.equal(
    helpers.assAnimationOverrideTags(profile),
    String.raw`\t(0,1000,1,\pos(10,20)\clip(0,0,100,100))`,
  );
});

test('keeps complex ASS animation time ranges monotonic and within bounds', () => {
  const animations = helpers.normalizeAssAnimations({
    fade: { t1: 900, t2: -10, t3: 70000, t4: 2 },
    move: { t1: 800, t2: 20 },
    t: { startMs: 700, endMs: -5, accel: 0, tags: '' },
  });

  assert.deepEqual(JSON.parse(JSON.stringify({
    fade: [animations.fade.t1, animations.fade.t2, animations.fade.t3, animations.fade.t4],
    move: [animations.move.t1, animations.move.t2],
    transform: [animations.t.startMs, animations.t.endMs, animations.t.accel],
  })), {
    fade: [900, 900, 60000, 60000],
    move: [800, 800],
    transform: [700, 700, 0.01],
  });
});

test('uses the selected ASS profile style and adds every configured animation to each cue', () => {
  const library = helpers.normalizeAssStyleLibrary({
    styles: [{
      id: 'caption', name: 'Caption', fontName: 'Microsoft YaHei', fontSize: 30,
      primaryColor: '#123456', outlineColor: '#654321', outline: 4,
      bold: true, underline: true, marginV: 80,
    }],
    assProfiles: [{
      id: 'animated', name: 'Animated', styleId: 'caption',
      animations: {
        fad: { enabled: true, inMs: 120, outMs: 240 },
        move: { enabled: true, x1: 100, y1: 200, x2: 300, y2: 400, t1: 50, t2: 900 },
        t: { enabled: true, startMs: 10, endMs: 800, accel: 1.5, tags: String.raw`\fs42\pos(10,20)` },
      },
    }],
  });
  const profile = helpers.assProfileForId(library, 'animated');
  const style = helpers.assStyleForId(library, profile.styleId);
  const ass = helpers.buildAssPayload([
    { start: 0, end: 1000, text: '你好', color: { name: 'yellow' } },
    { start: 1200, end: 2200, text: '第二句' },
  ], {
    assProfile: profile,
    assStyle: style,
    appearance: { color_underline: false },
    mediaMetadata: { video_width: 1920, video_height: 1080 },
    speakerLabelsEnabled: true,
    speakerLabels: { yellow: 'Host' },
    speakerLabelSeparator: '：',
  });

  assert.match(ass, /Style: Default,Microsoft YaHei,30,\&H00563412,[^\n]*,-1,0,-1,0,100,100,0,0,1,4,0,2,10,10,80,1/);
  const dialogue = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
  assert.equal(dialogue.length, 2);
  // color_underline 只控制 CSS 预览；ASS 导出的颜色映射不受它影响。
  assert.match(dialogue[0], /\{\\fad\(120,240\)\\move\(100,200,300,400,50,900\)\\t\(10,800,1\.5,\\fs42\\pos\(10,20\)\)\}\{\\c&H001FCAF9&\}Host：\{\\c&H001FCAF9&\}你好/);
  assert.match(dialogue[1], /\{\\fad\(120,240\)\\move\(100,200,300,400,50,900\)\\t\(10,800,1\.5,\\fs42\\pos\(10,20\)\)\}第二句/);
});

test('keeps ASS palette colours applied when the CSS colour preview toggle is off', () => {
  const ass = helpers.buildAssPayload([
    { start: 0, end: 1000, text: 'red line', color: { name: 'red' } },
  ], {
    assProfile: { id: 'ass', styleId: 'ass', animations: {} },
    assStyle: { id: 'ass', primaryColor: '#123456', outlineColor: '#000000', outline: 2 },
    appearance: { color_underline: false, ass_color_style: 'text' },
  });

  assert.match(ass, new RegExp(`Style: RED,${helpers.ASS_DEFAULT_ASS_STYLE.fontName},${helpers.ASS_DEFAULT_ASS_STYLE.fontSize},&H006F7FF0,&H006F7FF0,[^\\n]*`));
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:01\.00,RED,,0,0,0,,red line/);

  const noneAss = helpers.buildAssPayload([
    { start: 0, end: 1000, text: 'red line', color: { name: 'red' } },
  ], {
    assProfile: { id: 'ass', styleId: 'ass', animations: {} },
    assStyle: { id: 'ass', primaryColor: '#123456', outlineColor: '#000000', outline: 2 },
    appearance: { color_underline: false, ass_color_style: 'none' },
  });
  assert.doesNotMatch(noneAss, /Style: RED,/);
  assert.match(noneAss, /Dialogue: 0,0:00:00\.00,0:00:01\.00,Default,,0,0,0,,red line/);
});

test('keeps speaker labels in the base colour when ASS palette colours are strokes', () => {
  const ass = helpers.buildAssPayload([
    { start: 0, end: 1000, text: '你好', color: { name: 'yellow' } },
  ], {
    assProfile: { id: 'ass', styleId: 'ass', animations: {} },
    assStyle: { id: 'ass', primaryColor: '#123456', outlineColor: '#000000', outline: 2 },
    appearance: { color_underline: true, ass_color_style: 'stroke' },
    speakerLabelsEnabled: true,
    speakerLabels: { yellow: 'Host' },
    speakerLabelSeparator: '：',
  });

  assert.match(ass, new RegExp(`Style: YELLOW,${helpers.ASS_DEFAULT_ASS_STYLE.fontName},${helpers.ASS_DEFAULT_ASS_STYLE.fontSize},[^\\n]*,&H001FCAF9`));
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:01\.00,YELLOW,Host,0,0,0,,\{\\c&H00563412&\}Host：\{\\c&H00563412&\}你好/);
});

test('applies ASS speaker-only colour to the label without a palette style variant', () => {
  const ass = helpers.buildAssPayload([
    { start: 0, end: 1000, text: '你好', color: { name: 'yellow' } },
  ], {
    assProfile: {
      id: 'speaker-label', styleId: 'ass',
      animations: { fad: { enabled: true, inMs: 120, outMs: 240 } },
    },
    assStyle: {
      id: 'ass', fontName: 'Arial', fontSize: 72,
      primaryColor: '#123456', outlineColor: '#112233', outline: 4, shadow: 2,
    },
    appearance: { ass_color_style: 'speaker' },
    speakerLabelsEnabled: true,
    speakerLabels: { yellow: 'Host' },
    speakerLabelSeparator: '：',
  });

  assert.match(ass, /Style: Default,Arial,72,&H00563412,&H00FFFFFF,&H00332211,/);
  assert.doesNotMatch(ass, /Style: YELLOW,/);
  assert.match(
    ass,
    /Dialogue: 0,0:00:00\.00,0:00:01\.00,Default,Host,0,0,0,,\{\\fad\(120,240\)\}\{\\c&H001FCAF9&\}Host：\{\\c&H00563412&\}你好/,
  );

  const withoutLabels = helpers.buildAssPayload([
    { start: 0, end: 1000, text: '你好', color: { name: 'yellow' } },
  ], {
    assProfile: { id: 'speaker-label', styleId: 'ass', animations: {} },
    assStyle: { id: 'ass', primaryColor: '#123456', outlineColor: '#112233', outline: 4 },
    appearance: { ass_color_style: 'speaker' },
  });
  assert.match(withoutLabels, /Dialogue: 0,0:00:00\.00,0:00:01\.00,Default,,0,0,0,,你好/);
});

test('previews ASS fade, movement, and transform timing at the cue playhead', () => {
  const profile = {
    animations: {
      fad: { enabled: true, inMs: 200, outMs: 200 },
      move: { enabled: true, x1: 10, y1: 20, x2: 110, y2: 220, t1: 100, t2: 900 },
      t: { enabled: true, startMs: 200, endMs: 800, accel: 2, tags: String.raw`\fs40\bord6` },
    },
  };
  const state = helpers.assPreviewAnimationState(profile, 500, 1000, {
    playResX: 1920, playResY: 1080, stageWidth: 960, stageHeight: 540,
  });
  assert.equal(state.opacity, 1);
  assert.equal(state.moveX, 60);
  assert.equal(state.moveY, 120);
  assert.equal(state.moveOffsetX, 25);
  assert.equal(state.moveOffsetY, 50);
  assert.equal(state.transformProgress, 0.25);
  const animatedStyle = helpers.assPreviewStyleAt(
    { fontSize: 20, outline: 2 },
    profile.animations.t.tags,
    state.transformProgress,
  );
  assert.deepEqual(
    {
      fontSize: animatedStyle.fontSize,
      outline: animatedStyle.outline,
      rotationX: animatedStyle.rotationX,
      rotationY: animatedStyle.rotationY,
      alpha: animatedStyle.alpha,
    },
    { fontSize: 25, outline: 3, rotationX: 0, rotationY: 0, alpha: 0 },
  );
});

test('converts the responsive default ASS font size at the source video resolution', () => {
  const segments = [{ start: 0, end: 1000, text: 'auto size' }];
  const metadata = { video_width: 3840, video_height: 2160 };
  const withoutStoredSize = helpers.buildAssPayload(segments, {
    mediaMetadata: metadata,
    appearance: { font_size: null },
  });
  const explicitAuto = helpers.buildAssPayload(segments, {
    mediaMetadata: metadata,
    fontSize: 'auto',
  });

  assert.equal(helpers.resolveAssFontSize(null, 1080), 72);
  assert.equal(helpers.resolveAssFontSize(32, 1080), 128);
  assert.match(withoutStoredSize, new RegExp(`Style: Default,${helpers.ASS_DEFAULT_ASS_STYLE.fontName},144,`));
  assert.match(explicitAuto, new RegExp(`Style: Default,${helpers.ASS_DEFAULT_ASS_STYLE.fontName},144,`));
});

test('optionally prefixes configured speaker names in ASS output', () => {
  const ass = helpers.buildAssPayload([
    { start: 0, end: 1000, text: 'yellow line', color: { name: 'yellow' } },
    { start: 1200, end: 2200, text: 'green line', color: { name: 'green' } },
    { start: 2400, end: 3400, text: 'plain line' },
    { start: 3600, end: 4600, text: 'disabled', color: { name: 'red' }, disabled: true },
  ], {
    speakerLabelsEnabled: true,
    speakerLabels: { yellow: 'Host', green: 'Guest', red: 'Editor' },
    speakerLabelSeparator: ' ',
  });

  assert.deepEqual(ass.split('\n').filter((line) => line.startsWith('Dialogue:')), [
    'Dialogue: 0,0:00:00.00,0:00:01.00,YELLOW,Host,0,0,0,,Host yellow line',
    'Dialogue: 0,0:00:01.20,0:00:02.20,GREEN,Guest,0,0,0,,Guest green line',
    'Dialogue: 0,0:00:02.40,0:00:03.40,Default,,0,0,0,,plain line',
  ]);
});


test('keeps the shared timeline when a color export starts after the first cue', () => {
  const segments = [
    { start: 1200, end: 1800, text: 'blue', color: { name: 'blue' } },
    { start: 2400, end: 3000, text: 'red', color: { name: 'red' } },
  ];
  assert.equal(helpers.buildSrtPayload(segments, {
    colorName: 'red',
    alignFirstStart: true,
    firstEnabledIndex: 0,
    formatTime: (timeMs) => `${timeMs}ms`,
  }), ['1', '2400ms --> 3000ms', 'red', ''].join('\n'));
});


test('resolves referenced subtitle colors from their head when available', () => {
  const segments = [
    { color: { name: 'red' } },
    { color_ref: { name: 'stale', headIdx: 0 } },
    { color_ref: { name: 'blue', headIdx: 99 } },
    {},
  ];
  assert.equal(helpers.effectiveColorName(segments[0], segments), 'red');
  assert.equal(helpers.effectiveColorName(segments[1], segments), 'red');
  assert.equal(helpers.effectiveColorName(segments[2], segments), 'blue');
  assert.equal(helpers.effectiveColorName(segments[3], segments), null);
});


test('normalizes speaker label settings with defaults and safe names', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.normalizeSpeakerLabelSettings({
    enabled: true,
    separator: ' ',
    names: {
      yellow: '  Host\nOne  ',
      green: '',
      red: 'r'.repeat(helpers.SPEAKER_LABEL_MAX_LENGTH + 1),
      purple: 42,
      blue: 'Guest',
    },
  }))), {
    mapping_enabled: true,
    enabled: true,
    export_enabled: false,
    separator: ' ',
    names: {
      yellow: 'Host One',
      green: '',
      red: 'SP3',
      purple: 'SP4',
      blue: 'Guest',
    },
  });
  assert.equal(helpers.normalizeSpeakerLabelSettings({}).mapping_enabled, false);
  assert.equal(helpers.normalizeSpeakerLabelSettings({}).enabled, true);
  assert.equal(helpers.normalizeSpeakerLabelSettings({ export_enabled: true }).export_enabled, true);
  assert.equal(helpers.normalizeSpeakerLabelSettings({ export_enabled: 'true' }).export_enabled, false);
  assert.equal(helpers.normalizeSpeakerLabelSettings({ enabled: false }).enabled, false);
  assert.equal(helpers.normalizeSpeakerLabelSettings({ enabled: true }).mapping_enabled, true);
  assert.equal(
    helpers.normalizeSpeakerLabelSettings({ enabled: true, mapping_enabled: false }).mapping_enabled,
    false,
  );
});


test('normalizes speaker label separators without trimming spaces', () => {
  assert.equal(helpers.normalizeSpeakerLabelSeparator(undefined), '：');
  assert.equal(helpers.normalizeSpeakerLabelSeparator(''), '');
  assert.equal(helpers.normalizeSpeakerLabelSeparator(' '), ' ');
  assert.equal(helpers.normalizeSpeakerLabelSeparator('"'), '"');
  assert.equal(helpers.normalizeSpeakerLabelSeparator(' \n"'), ' "');
  assert.equal(
    helpers.normalizeSpeakerLabelSeparator('s'.repeat(helpers.SPEAKER_LABEL_SEPARATOR_MAX_LENGTH + 1)),
    '：',
  );
});


test('formats speaker names from subtitle colors without changing plain text', () => {
  const segments = [
    { color: { name: 'yellow' } },
    { color_ref: { name: 'yellow', headIdx: 0 } },
    { color: { name: 'blue' } },
    {},
  ];
  const labels = { yellow: '主持人', blue: '' };

  assert.equal(helpers.formatSpeakerLabelledText('第一句', segments[0], segments, labels), '主持人：第一句');
  assert.equal(helpers.formatSpeakerLabelledText('第二句', segments[1], segments, labels), '主持人：第二句');
  assert.equal(helpers.formatSpeakerLabelledText('第一句', segments[0], segments, labels, ' '), '主持人 第一句');
  assert.equal(helpers.formatSpeakerLabelledText('第二句', segments[1], segments, labels, '"'), '主持人"第二句');
  assert.equal(helpers.formatSpeakerLabelledText('第三句', segments[2], segments, labels), '第三句');
  assert.equal(helpers.formatSpeakerLabelledText('普通句', segments[3], segments, labels), '普通句');
});


test('shifts color and sticker references when a subtitle is inserted', () => {
  const segments = [
    { color: { name: 'blue' }, sticker: { name: 'blue-sticker' } },
    { color: { name: 'red' }, sticker: { name: 'red-sticker' } },
    {
      color_ref: { name: 'red', headIdx: 1 },
      sticker_ref: { name: 'red-sticker', headIdx: 1 },
    },
  ];
  segments.splice(0, 0, { start: 0, end: 1000, text: '' });

  assert.equal(helpers.shiftGroupReferenceIndices(segments, 0), 2);
  assert.equal(segments[3].color_ref.headIdx, 2);
  assert.equal(segments[3].sticker_ref.headIdx, 2);
  assert.equal(helpers.effectiveColorName(segments[3], segments), 'red');
});


test('repairs stale group references by the saved head name', () => {
  const segments = [
    { color: { name: 'blue' } },
    { color: { name: 'red' } },
    { color_ref: { name: 'red', headIdx: 0 } },
  ];

  assert.equal(helpers.repairGroupReferenceIndices(segments), 1);
  assert.equal(segments[2].color_ref.headIdx, 1);
  assert.equal(helpers.effectiveColorName(segments[2], segments), 'red');
});


test('builds a color SRT on the shared full-export timeline and excludes disabled cues', () => {
  const segments = [
    { start: 500, end: 900, text: 'plain' },
    { start: 1000, end: 1800, text: 'lead', color: { name: 'red' } },
    { start: 2000, end: 2800, text: 'member', color_ref: { name: 'red', headIdx: 1 } },
    { start: 3000, end: 3800, text: 'disabled', color_ref: { name: 'red', headIdx: 1 }, disabled: true },
  ];
  assert.equal(helpers.buildSrtPayload(segments, {
    colorName: 'red',
    timeOffset: 500,
    formatTime: (timeMs) => `${timeMs}ms`,
  }), [
    '1',
    '500ms --> 1300ms',
    'lead',
    '',
    '2',
    '1500ms --> 2300ms',
    'member',
    '',
  ].join('\n'));
});

test('resolves overlay color references through per-track contexts in merged exports', () => {
  // 合并数组里叠加段的 color_ref.headIdx 指向叠加轨自身下标；
  // 没有按轨上下文时会错解析到主轨 head，导致按色过滤丢失叠加字幕。
  const main = [{ start: 0, end: 1000, text: 'main red', color: { name: 'red' } }];
  const overlay = [
    { start: 200, end: 400, text: 'overlay blue head', color: { name: 'blue' } },
    { start: 500, end: 700, text: 'overlay blue ref', color_ref: { name: 'blue', headIdx: 0 } },
  ];
  const merged = helpers.mergeMainAndOverlaySegments(main, overlay);
  const overlaySet = new Set(overlay);
  const resolver = (segment) => (overlaySet.has(segment) ? overlay : main);
  const blueSrt = helpers.buildSrtPayload(merged, {
    colorName: 'blue',
    colorContextResolver: resolver,
    formatTime: (timeMs) => `${timeMs}ms`,
  });
  assert.ok(blueSrt.includes('overlay blue head'));
  assert.ok(blueSrt.includes('overlay blue ref'));
  assert.ok(!blueSrt.includes('main red'));
  const redSrt = helpers.buildSrtPayload(merged, {
    colorName: 'red',
    colorContextResolver: resolver,
    formatTime: (timeMs) => `${timeMs}ms`,
  });
  assert.ok(redSrt.includes('main red'));
  assert.ok(!redSrt.includes('overlay blue'));
});

test('optionally prefixes configured speaker names in SRT output', () => {
  const segments = [
    { start: 0, end: 1000, text: 'yellow line', color: { name: 'yellow' } },
    { start: 1200, end: 2200, text: 'green line', color: { name: 'green' } },
    { start: 2400, end: 3400, text: 'disabled', disabled: true, color: { name: 'red' } },
  ];
  const options = {
    speakerLabelsEnabled: true,
    speakerLabels: { yellow: 'Host', green: 'Guest', red: 'Editor' },
    formatTime: (timeMs) => `${timeMs}ms`,
  };

  assert.equal(helpers.buildSrtPayload(segments, options), [
    '1',
    '0ms --> 1000ms',
    'Host：yellow line',
    '',
    '2',
    '1200ms --> 2200ms',
    'Guest：green line',
    '',
  ].join('\n'));
  assert.equal(helpers.buildSrtPayload(segments, {
    ...options,
    speakerLabelSeparator: ' ',
  }), [
    '1',
    '0ms --> 1000ms',
    'Host yellow line',
    '',
    '2',
    '1200ms --> 2200ms',
    'Guest green line',
    '',
  ].join('\n'));
  assert.equal(helpers.buildSrtPayload(segments, {
    ...options,
    speakerLabelsEnabled: false,
  }), [
    '1',
    '0ms --> 1000ms',
    'yellow line',
    '',
    '2',
    '1200ms --> 2200ms',
    'green line',
    '',
  ].join('\n'));
});

test('builds the default-color SRT from enabled subtitles without a color', () => {
  const segments = [
    { start: 0, end: 500, text: 'plain' },
    { start: 500, end: 1000, text: 'red', color: { name: 'red' } },
    { start: 1000, end: 1500, text: 'disabled plain', disabled: true },
  ];
  assert.equal(helpers.buildSrtPayload(segments, {
    colorName: 'default',
    formatTime: (timeMs) => `${timeMs}ms`,
  }), ['1', '0ms --> 500ms', 'plain', ''].join('\n'));
});

test('builds plain text as enabled subtitle lines', () => {
  assert.equal(helpers.buildPlainTextPayload([
    { text: '第一行' },
    { text: '第二行\n续行' },
    { text: '不导出', disabled: true },
  ]), '第一行\n第二行\n续行');
});


test('builds a gap-mapped color SRT with positive cue durations', () => {
  const segments = [
    { start: 1000, end: 1400, text: 'red', color: { name: 'red' } },
    { start: 1500, end: 1600, text: 'blue', color: { name: 'blue' } },
  ];
  assert.equal(helpers.buildSrtPayload(segments, {
    colorName: 'red',
    mapTime: () => 500,
    ensurePositiveDuration: true,
    formatTime: (timeMs) => `${timeMs}ms`,
  }), [
    '1',
    '500ms --> 501ms',
    'red',
    '',
  ].join('\n'));
});


test('finds only internal audio gaps that pass the gate threshold and minimum duration', () => {
  const gaps = helpers.detectAudioGapRemoveGaps({
    peaks: new Int8Array([
      -100, 100, 0, 0, 0, 0, 0, 0, 0, 0, -100, 100, 0, 0,
    ]),
    peaks_per_second: 10,
    duration_ms: 700,
  }, {
    minimumMs: 300,
    thresholdDb: -20,
    hysteresisDb: 6,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(gaps)), [
    { start: 100, end: 500, removed: true },
  ]);
});


test('uses hysteresis so a quieter but still audible section does not make a false gap', () => {
  const waveform = {
    peaks: new Int8Array([-30, 30, -10, 10, -10, 10, -30, 30]),
    peaks_per_second: 10,
    duration_ms: 400,
  };
  const withoutHysteresis = helpers.detectAudioGapRemoveGaps(waveform, {
    minimumMs: 100,
    thresholdDb: -20,
    hysteresisDb: 0,
  });
  const withHysteresis = helpers.detectAudioGapRemoveGaps(waveform, {
    minimumMs: 100,
    thresholdDb: -20,
    hysteresisDb: 6,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(withoutHysteresis)), [
    { start: 100, end: 300, removed: true },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(withHysteresis)), []);
});


test('applies lead-in and lead-out padding so gaps keep surrounding silence', () => {
  const waveform = {
    peaks: new Int8Array([
      -100, 100, 0, 0, 0, 0, 0, 0, 0, 0, -100, 100, 0, 0,
    ]),
    peaks_per_second: 10,
    duration_ms: 700,
  };
  const withoutPadding = helpers.detectAudioGapRemoveGaps(waveform, {
    minimumMs: 100,
    thresholdDb: -20,
    hysteresisDb: 6,
  });
  const withPadding = helpers.detectAudioGapRemoveGaps(waveform, {
    minimumMs: 100,
    thresholdDb: -20,
    hysteresisDb: 6,
    leadInMs: 30,
    leadOutMs: 100,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(withoutPadding)), [
    { start: 100, end: 500, removed: true },
  ]);
  // 原始静音 100–500；前端预留 30 抬到 130，后端预留 100 压到 400
  assert.deepEqual(JSON.parse(JSON.stringify(withPadding)), [
    { start: 130, end: 400, removed: true },
  ]);
});


test('drops a gap entirely when lead padding consumes its duration', () => {
  const gaps = helpers.detectAudioGapRemoveGaps({
    peaks: new Int8Array([
      -100, 100, 0, 0, 0, 0, 0, 0, 0, 0, -100, 100, 0, 0,
    ]),
    peaks_per_second: 10,
    duration_ms: 700,
  }, {
    minimumMs: 100,
    thresholdDb: -20,
    hysteresisDb: 6,
    leadInMs: 250,
    leadOutMs: 250,
  });
  // 预留总量 500ms 把原始 400ms 静音完全吃掉，整段不再算移除
  assert.deepEqual(JSON.parse(JSON.stringify(gaps)), []);
});


test('only skips a removed gap while playing and respects an explicit gap preview', () => {
  const gaps = [{ start: 100, end: 300, removed: true }];
  assert.equal(gapCore.getGapPlaybackSkip(gaps, 150, {
    skipPlayback: true,
    isPlaying: false,
  }), null);
  assert.deepEqual(gapCore.getGapPlaybackSkip(gaps, 150, {
    skipPlayback: true,
    isPlaying: true,
  }), gaps[0]);
  assert.equal(gapCore.getGapPlaybackSkip(gaps, 150, {
    skipPlayback: true,
    isPlaying: true,
    previewRange: { start: 100, end: 300 },
  }), null);
});


test('Alt-middle restoration only affects removed parts overlapped by the range', () => {
  const gaps = helpers.applyGapRemoveRange([
    { start: 100, end: 500, removed: true },
    { start: 700, end: 1000, removed: true },
  ], 300, 800, false);
  assert.deepEqual(JSON.parse(JSON.stringify(gaps)), [
    { start: 100, end: 300, removed: true },
    { start: 300, end: 500, removed: false },
    { start: 700, end: 800, removed: false },
    { start: 800, end: 1000, removed: true },
  ]);
});


test('middle-button range adds arbitrary silence and overrides restored ranges', () => {
  const gaps = helpers.applyGapRemoveRange([
    { start: 100, end: 400, removed: false },
    { start: 700, end: 900, removed: true },
  ], 250, 800, true);
  assert.deepEqual(JSON.parse(JSON.stringify(gaps)), [
    { start: 100, end: 250, removed: false },
    { start: 250, end: 900, removed: true },
  ]);
});


test('shrinks existing gaps by lead padding without mutating source', () => {
  const gaps = [
    { start: 1000, end: 2000, removed: true },
    { start: 3000, end: 3400, removed: false },
  ];
  const result = helpers.shrinkGapRemoveGaps(gaps, 100, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), [
    { start: 1100, end: 1800, removed: true },
    { start: 3100, end: 3200, removed: false },
  ]);
  assert.deepEqual(gaps, [
    { start: 1000, end: 2000, removed: true },
    { start: 3000, end: 3400, removed: false },
  ]);
});


test('drops gaps consumed by inward padding and keeps neighboring ranges normalized', () => {
  const result = helpers.shrinkGapRemoveGaps([
    { start: 0, end: 100, removed: true },
    { start: 1000, end: 2000, removed: true },
  ], 60, 50);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), [
    { start: 1060, end: 1950, removed: true },
  ]);
});


test('moves one gap as a whole, clamps it to the media, and preserves its state', () => {
  const gaps = helpers.moveGapRemoveRange([
    { start: 1000, end: 1600, removed: false },
    { start: 3000, end: 3400, removed: true },
  ], 0, -1300, 5000);
  assert.deepEqual(JSON.parse(JSON.stringify(gaps)), [
    { start: 0, end: 600, removed: false },
    { start: 3000, end: 3400, removed: true },
  ]);
});


test('copies one gap without removing the original range', () => {
  const gaps = helpers.copyGapRemoveRange([
    { start: 1000, end: 1600, removed: true },
  ], 0, 1200, 5000);
  assert.deepEqual(JSON.parse(JSON.stringify(gaps)), [
    { start: 1000, end: 1600, removed: true },
    { start: 2200, end: 2800, removed: true },
  ]);
});


test('whole-gap moves can cross an earlier row boundary', () => {
  const gaps = helpers.moveGapRemoveRange([
    { start: 10050, end: 10600, removed: true },
  ], 0, -900, 20000);
  assert.deepEqual(JSON.parse(JSON.stringify(gaps)), [
    { start: 9150, end: 9700, removed: true },
  ]);
});


test('dragging a shared gap boundary expands only the selected gap', () => {
  const gaps = helpers.resizeGapRemoveBoundary([
    { start: 100, end: 400, removed: true },
    { start: 400, end: 700, removed: false },
  ], 0, 'end', 520);
  assert.deepEqual(JSON.parse(JSON.stringify(gaps)), [
    { start: 100, end: 520, removed: true },
    { start: 520, end: 700, removed: false },
  ]);
});


test('dragging a gap boundary partially covering the next gap trims that gap', () => {
  const gaps = helpers.resizeGapRemoveBoundary([
    { start: 100, end: 400, removed: true },
    { start: 700, end: 900, removed: false },
    { start: 1100, end: 1300, removed: true },
  ], 0, 'end', 750);
  assert.deepEqual(JSON.parse(JSON.stringify(gaps)), [
    { start: 100, end: 750, removed: true },
    { start: 750, end: 900, removed: false },
    { start: 1100, end: 1300, removed: true },
  ]);
});


test('gap mapping snapshots merged cuts and preserves endpoints in arbitrary query order', () => {
  const gaps = [
    { start: 800, end: 900 }, { start: 300, end: 500 }, { start: 100, end: 350 },
    { start: 0, end: 100 }, { start: 500, end: 800, removed: false },
  ];
  const { mapTime, containsRange } = gapCore.createGapTimeMapping(gaps);
  gaps[0].removed = false;
  assert.deepEqual([999, 0, 500, 600, 800, 900, 350, 810].map(mapTime), [399, 0, 0, 100, 300, 300, 0, 300]);
  assert.equal(containsRange(0, 500), true);
  assert.equal(containsRange(500, 800), false);
  assert.equal(containsRange(799, 900), false);
  assert.equal(containsRange(800, 900), true);
  assert.equal(containsRange(800, 800), false);
  assert.equal(gapCore.createGapTimeMapping(gaps).mapTime(999), 499);
});

test('maps source time and media intervals after restored gaps are excluded', () => {
  const gaps = [
    { start: 1000, end: 1600, removed: true },
    { start: 2400, end: 3000, removed: false },
    { start: 4000, end: 4500, removed: true },
  ];
  assert.equal(helpers.mapGapRemovedTime(900, gaps), 900);
  assert.equal(helpers.mapGapRemovedTime(1400, gaps), 1000);
  assert.equal(helpers.mapGapRemovedTime(5000, gaps), 3900);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.buildGapRemovedIntervals(6000, gaps))), [
    { start: 0, end: 1000 },
    { start: 1600, end: 4000 },
    { start: 4500, end: 6000 },
  ]);
});

test('detects subtitle ranges fully inside removed gaps', () => {
  const gaps = [
    { start: 1000, end: 1600, removed: true },
    { start: 2400, end: 3000, removed: false },
    { start: 4000, end: 4500, removed: true },
  ];
  // 完全位于已移除空隙内：整体丢弃（否则映射后与同空隙字幕挤在同一时刻）。
  assert.equal(helpers.isRangeInsideRemovedGap(1100, 1500, gaps), true);
  assert.equal(helpers.isRangeInsideRemovedGap(1000, 1600, gaps), true);
  // 跨越切点、贴边与未移除空隙：保留，维持原映射规则。
  assert.equal(helpers.isRangeInsideRemovedGap(900, 1700, gaps), false);
  assert.equal(helpers.isRangeInsideRemovedGap(800, 1000, gaps), false);
  assert.equal(helpers.isRangeInsideRemovedGap(2500, 2900, gaps), false);
  assert.equal(helpers.isRangeInsideRemovedGap(1600, 2400, gaps), false);
  // 退化区间（零/负时长）不算字幕。
  assert.equal(helpers.isRangeInsideRemovedGap(1200, 1200, gaps), false);
});

test('maps dynamic caption segments and item timing without mutating the source', () => {
  const gaps = [
    { start: 1000, end: 1600, removed: true },
    { start: 3000, end: 3300, removed: true },
  ];
  const segments = [
    {
      id: 'crossing',
      start: 800,
      end: 2200,
      text: 'ABC',
      items: [
        { text: 'A', start: 800, end: 1000 },
        { text: 'B', start: 1200, end: 1500 },
        { text: 'C', start: 1600, end: 1900 },
      ],
    },
    { id: 'inside-gap', start: 1100, end: 1500, text: 'omit' },
    { id: 'after', start: 2000, end: 3600, text: 'after', items: [{ text: 'x', start: 3300, end: 3500 }] },
  ];
  const before = JSON.stringify(segments);
  const mapped = helpers.buildGapRemovedDynamicSegments(segments, gaps);
  assert.deepEqual(mapped.map(({ id, start, end, items }) => ({
    id,
    start,
    end,
    items: items?.map(({ text, start: itemStart, end: itemEnd }) => ({
      text, start: itemStart, end: itemEnd,
    })),
  })), [
    {
      id: 'crossing',
      start: 800,
      end: 1600,
      items: [
        { text: 'A', start: 800, end: 1000 },
        { text: 'B', start: 1000, end: 1000 },
        { text: 'C', start: 1000, end: 1300 },
      ],
    },
    {
      id: 'after',
      start: 1400,
      end: 2700,
      items: [{ text: 'x', start: 2400, end: 2600 }],
    },
  ]);
  assert.equal(JSON.stringify(segments), before);
});

test('characterizes removed-gap mapping and sticker inheritance without mutation', () => {
  const gaps = [
    { start: 1000, end: 1600, removed: true },
    { start: 2400, end: 3000, removed: false },
    { start: 4000, end: 4500, removed: true },
  ];
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.getRemovedGapRanges(gaps))), [
    { start: 1000, end: 1600 },
    { start: 4000, end: 4500 },
  ]);
  const project = helpers.makeProject([
    { id: 'head', start: 0, end: 1000, text: 'head', sticker_group_id: 'sticker' },
    { id: 'member', start: 1000, end: 2000, text: 'member', sticker_group_id: 'sticker' },
  ], { projectFields: { subtitle_groups: { color: [], sticker: [{ id: 'sticker', value: { name: 'head', path: 'head.png' } }] } } });
  const segments = helpers.getMainTrack(project).segments;
  const before = JSON.stringify(segments);
  const inherited = helpers.resolveMergedGroupInheritance(segments, [1], 'sticker', 'sticker_ref');
  assert.equal(inherited.groupId, 'sticker');
  const projection = helpers.materializeTrackSegments(project, 'main');
  assert.deepEqual(JSON.parse(JSON.stringify(projection[1].sticker_ref)), { name: 'head', headIdx: 0 });
  projection[1].sticker_ref.name = 'changed';
  assert.equal(JSON.stringify(segments), before);
});

test('clips an Alt-drag restore selection to removed gap ranges only', () => {
  const removed = [
    { start: 1000, end: 1600 },
    { start: 2200, end: 2600 },
    { start: 4000, end: 4500 },
  ];
  const before = JSON.stringify(removed);
  assert.deepEqual(JSON.parse(JSON.stringify(gapCore.clipRemovedGapRanges(removed, 1200, 4300))), [
    { start: 1200, end: 1600 },
    { start: 2200, end: 2600 },
    { start: 4000, end: 4300 },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(gapCore.clipRemovedGapRanges(removed, 1600, 2200))), []);
  assert.deepEqual(JSON.parse(JSON.stringify(gapCore.clipRemovedGapRanges(removed, 4500, 4000))), []);
  assert.equal(JSON.stringify(removed), before, 'clipping must not mutate cached removed ranges');
});

test('builds an immutable gap-removed export plan with cue and sticker projection', () => {
  const project = {
    media: { path: 'C:\\Media\\测试 & take.mp4', type: 'video', durationMs: 6000 },
    gaps: [
      { start: 1000, end: 1600, removed: true },
      { start: 4000, end: 4500, removed: true },
    ],
    segments: [
      { id: 'a', start: 700, end: 950, text: 'before', sticker: { name: 's', path: 's.png' } },
       { id: 'b', start: 1200, end: 1800, text: 'crossing', sticker_ref: { name: 'wrong', headIdx: 0 } },
      { id: 'c', start: 1300, end: 1500, text: 'removed', sticker_ref: { name: 's', headIdx: 0 } },
      { id: 'd', start: 2000, end: 2200, text: 'disabled', disabled: true },
      { id: 'e', start: 4700, end: 5200, text: 'after', sticker_ref: { name: 's', headIdx: 0 } },
      { id: 'f', start: 2500, end: 2600, text: 'dangling', sticker_ref: { name: 'bad', headIdx: 99 } },
    ],
    multi_subtitle: { enabled: true, tracks: [{ id: 'translation', segments: [
      { id: 'x', start: 2100, end: 2300, text: '副轨' },
      { id: 'y', start: 4100, end: 4700, text: 'disabled extension', disabled: true },
    ] }] },
  };
  const snapshot = JSON.stringify(project);
  const plan = helpers.buildProjectExportPlan(project, {
    mode: 'gap_removed', fps: '30000/1001', dropFrame: false,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(plan.keptIntervals)), [
    { start: 0, end: 1000 }, { start: 1600, end: 4000 }, { start: 4500, end: 6000 },
  ]);
  assert.equal(plan.outputDurationMs, 4900);
  assert.equal(plan.mapSourceToOutput(5000), 3900);
  const serializedPlan = JSON.parse(JSON.stringify(plan));
  assert.equal(helpers.mapExportTime(serializedPlan.mapping, 5000), 3900);
  assert.equal(helpers.exportPolicyMsToFrames(serializedPlan.framePolicy, 1001), 30);
  assert.deepEqual(plan.cues.main.map((cue) => cue.id), ['a', 'b', 'e', 'f']);
  assert.deepEqual(Array.from(plan.cues.extension, (cue) => cue.id), ['x']);
  assert.deepEqual(JSON.parse(JSON.stringify(plan.cues.extension.map((cue) => [cue.startMs, cue.endMs]))), [[1500, 1700]]);
  const disabledExtension = helpers.buildProjectExportPlan({
    ...project, multi_subtitle: { ...project.multi_subtitle, enabled: false },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(disabledExtension.cues.extension)), []);
  assert.ok(plan.cues.main.find((cue) => cue.id === 'b').endMs > plan.cues.main.find((cue) => cue.id === 'b').startMs);
  assert.deepEqual(JSON.parse(JSON.stringify(plan.stickers.map((sticker) => sticker.headIndex))), [0, 1, 4]);
  assert.ok(plan.warnings.some((warning) => warning.code === 'dangling_sticker_reference'));
  assert.ok(plan.warnings.some((warning) => warning.code === 'stale_sticker_reference'));
  assert.equal(JSON.stringify(project), snapshot);
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(Object.isFrozen(plan.keptIntervals), true);
  project.gaps[0].start = 0;
  assert.equal(plan.mapSourceToOutput(1400), 1000);
});

test('consumes schema-shaped media, duration, gap_remove, and sticker resources', () => {
  const plan = helpers.buildProjectExportPlan({
    media: 'fixture.mp4',
    waveform: { duration_ms: 6000 },
    gap_remove: { gaps: [{ start: 1000, end: 1600, removed: true }] },
    segments: [{ id: 'head', start: 0, end: 900, sticker: {
      name: 'schema-sticker', rel: 'nested/sticker.png', filename: 'sticker.png', start: 100, end: 800,
    } }],
  });
  assert.equal(plan.media.path, 'fixture.mp4');
  assert.equal(plan.sourceDurationMs, 6000);
  assert.deepEqual(JSON.parse(JSON.stringify(plan.keptIntervals)), [
    { start: 0, end: 1000 }, { start: 1600, end: 6000 },
  ]);
  assert.equal(plan.stickers[0].path, 'nested/sticker.png');
});

test('omits malformed cue timings without coercion', () => {
  const plan = helpers.buildProjectExportPlan({
    media: 'fixture.mp4', duration_ms: 1000,
    segments: [
      { id: 'string', start: '0', end: 100 },
      { id: 'fraction', start: 100, end: 100.5 },
      { id: 'negative', start: -1, end: 200 },
      { id: 'inverted', start: 300, end: 200 },
      { id: 'good', start: 400, end: 500 },
    ],
  }, { mode: 'gap_removed' });
  assert.deepEqual(plan.cues.main.map((cue) => cue.id), ['good']);
  assert.equal(plan.warnings.filter((warning) => warning.code === 'invalid_cue').length, 4);
});

test('uses sticker bounds when present and reports self references and empty exports', () => {
  const project = {
    media: { path: 'fixture.mp4', durationMs: 3000 },
    gaps: [{ start: 1000, end: 2000, removed: true }],
    segments: [
      { start: 0, end: 3000, sticker: { name: 'bounded', path: 's.png', start: 2200, end: 2800 } },
      { start: 0, end: 500, sticker: { name: 'self', path: 'self.png' }, sticker_ref: { headIdx: 1 } },
      { start: 0, end: 500, disabled: true },
    ],
  };
  const plan = helpers.buildProjectExportPlan(project);
  assert.deepEqual(JSON.parse(JSON.stringify(plan.stickers.map(({ sourceStartMs, sourceEndMs }) => [sourceStartMs, sourceEndMs]))), [[2200, 2800]]);
  assert.ok(plan.warnings.some((warning) => warning.code === 'dangling_sticker_reference'));

  const disabled = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', durationMs: 3000 },
    gaps: [{ start: 1000, end: 2000, removed: true }],
    segments: [{ start: 0, end: 500, disabled: true }],
  });
  assert.ok(disabled.warnings.some((warning) => warning.code === 'no_enabled_cues'));
});

test('omits disabled sticker heads and their references, including all-disabled projects', () => {
  const project = {
    media: { path: 'fixture.mp4', durationMs: 2000 },
    segments: [
      { start: 0, end: 500, disabled: true, sticker: { path: 'disabled.png' } },
      { start: 500, end: 1000, sticker_ref: { headIdx: 0 } },
    ],
  };
  const plan = helpers.buildProjectExportPlan(project, { mode: 'source' });
  assert.deepEqual(JSON.parse(JSON.stringify(plan.stickers)), []);
  assert.ok(plan.warnings.some((warning) => warning.code === 'dangling_sticker_reference'));
  const allDisabled = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', durationMs: 2000 },
    segments: [{ start: 0, end: 500, disabled: true, sticker: { path: 'disabled.png' } }],
  }, { mode: 'source' });
  assert.equal(allDisabled.stickers.length, 0);
});

test('uses exact fractional frame profiles and rejects drop-frame requests', () => {
  for (const fps of [24, 25, 30, 50, 60, '30000/1001', '60000/1001']) {
    assert.equal(helpers.resolveExportFrameProfile(fps).name, String(fps));
  }
  assert.equal(helpers.exportMsToFrames(1001, '30000/1001', 'floor'), 30);
  assert.equal(helpers.exportMsToFrames(1001, '30000/1001', 'ceil'), 30);
  assert.equal(helpers.exportMsToFrames(41, 24, 'ceil'), 1);
  assert.throws(() => helpers.resolveExportFrameProfile('30000/1001', true), /drop-frame/);
  assert.throws(() => helpers.resolveExportFrameProfile(29.97, false), /unsupported/);
});

test('rejects malformed export inputs and unknown options explicitly', () => {
  const base = { media: { path: 'fixture.mp4', durationMs: 1000 }, segments: [] };
  assert.throws(() => helpers.buildProjectExportPlan({ ...base, media: { durationMs: 1000 } }), /missing export media path/);
  assert.throws(() => helpers.buildProjectExportPlan({ ...base, media: { path: 'x', durationMs: 0 } }), /missing export media duration/);
  assert.throws(() => helpers.buildProjectExportPlan({ ...base, gaps: [{ start: 500, end: 400 }] }), /invalid export gap interval/);
  assert.throws(() => helpers.buildProjectExportPlan({ ...base, gaps: [{ start: '1', end: 2 }] }), /invalid export gap interval/);
  assert.throws(() => helpers.buildProjectExportPlan({ ...base, gaps: [{ start: 1.5, end: 2 }] }), /invalid export gap interval/);
  assert.throws(() => helpers.buildProjectExportPlan({ ...base, gaps: [{ start: -1, end: 2 }] }), /invalid export gap interval/);
  assert.throws(() => helpers.buildProjectExportPlan({ ...base, gaps: 'bad' }), /invalid export gaps/);
  assert.throws(() => helpers.buildProjectExportPlan({ ...base, gaps: [{ start: 1, end: 2 }] }, { mode: 'unknown' }), /unsupported export mode/);
  assert.throws(() => helpers.buildProjectExportPlan(base, { dropFrame: 'false' }), /must be boolean/);
  assert.ok(helpers.buildProjectExportPlan(base).warnings.some((warning) => warning.code === 'no_removed_gaps'));
});

test('baseline export plan keeps Todo 2 defaults and source path content', () => {
  const project = {
    media: 'C:\\fixtures\\baseline take.mp4',
    waveform: { duration_ms: 1000 },
    segments: [],
  };
  const plan = helpers.buildProjectExportPlan(project);
  assert.equal(plan.mode, 'gap_removed');
  assert.equal(plan.frameProfile.name, '30');
  assert.equal(plan.media.path, project.media);
  assert.equal(plan.framePolicy.dropFrame, false);
});

test('defines a portable export-options contract from synthetic fixture data', () => {
  const fixtureRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'export');
  const fixturePaths = ['synthetic-windows.mosp', 'synthetic-posix.mosp'].map((name) => path.join(fixtureRoot, name));
  assert.deepEqual(fixturePaths.map((fixturePath) => fs.existsSync(fixturePath)), [true, true]);
  const options = helpers.normalizeExportOptions({
    timelineMode: 'gap_removed', fps: '30000/1001', subtitleTracks: 'main',
    baseName: '测试-take',
  });
  assert.deepEqual(JSON.parse(JSON.stringify(options)), JSON.parse(fs.readFileSync(
    path.join(fixtureRoot, 'expected-options.json'), 'utf8',
  )));
  assert.equal(options.nativeTextObjects, false);
  assert.equal(options.dropFrame, false);
  fixturePaths.forEach((fixturePath, index) => {
    const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
    const plan = helpers.buildProjectExportPlan(fixture, options);
    assert.equal(plan.media.path, fixture.media);
    assert.equal(plan.outputDurationMs, index === 0 ? 4900 : 6000);
    assert.equal(plan.stickers.length, 1);
  });
  assert.equal(Object.isFrozen(options), true);
});

test('reads paired positive-integer video size metadata for export canvas defaults', () => {
  assert.equal(helpers.exportVideoSize(null), null);
  assert.equal(helpers.exportVideoSize({}), null);
  assert.equal(helpers.exportVideoSize({ media_metadata: null }), null);
  assert.equal(helpers.exportVideoSize({ media_metadata: { video_width: 1920 } }), null);
  assert.equal(helpers.exportVideoSize({ media_metadata: { video_height: 1080 } }), null);
  assert.equal(helpers.exportVideoSize({ media_metadata: { video_width: 0, video_height: 1080 } }), null);
  assert.equal(helpers.exportVideoSize({ media_metadata: { video_width: 1.5, video_height: 1080 } }), null);
  assert.equal(JSON.stringify(
    helpers.exportVideoSize({ media_metadata: { video_width: 3840, video_height: 2160 } }),
  ), JSON.stringify({ width: 3840, height: 2160 }));
});

test('normalizes closed FPS and track choices without guessing unsupported values', () => {
  for (const fps of [24, 25, 30, 50, 60, '30000/1001', '60000/1001']) {
    assert.equal(helpers.normalizeExportOptions({ fps }).fps, String(fps));
  }
  assert.equal(helpers.normalizeExportOptions({ subtitleTracks: 'main_and_extension' }).subtitleTracks, 'main_and_extension');
  assert.equal(helpers.normalizeExportOptions({ subtitleTracks: 'overlay' }).subtitleTracks, 'overlay');
  assert.equal(helpers.normalizeExportOptions({ subtitleTracks: 'all' }).subtitleTracks, 'all');
  assert.throws(() => helpers.normalizeExportOptions({ fps: 29.97 }), /unsupported export FPS/);
  assert.throws(() => helpers.normalizeExportOptions({ dropFrame: true }), /drop-frame/);
  assert.throws(() => helpers.normalizeExportOptions({ subtitleTracks: 'bogus' }), /unsupported subtitle tracks/);
  assert.throws(() => helpers.normalizeExportOptions([]), /export options must be an object/);
  assert.throws(() => helpers.normalizeExportOptions({ unknownOption: true }), /unknown export option: unknownOption/);
});

test('sanitizes deterministic names and escapes XML and file URLs', () => {
  const names = helpers.buildExportNames('..\\CON: 测试 / take?.mp4');
  assert.equal(names.baseName, '__CON_ 测试 _ take_');
  assert.deepEqual(JSON.parse(JSON.stringify(names.files)), {
    project: '__CON_ 测试 _ take_.xml',
    subtitles: '__CON_ 测试 _ take_.srt',
  });
  assert.ok(!/[\\/\u0000-\u001f]/.test(names.baseName));
  assert.notEqual(names.baseName, '.');
  assert.notEqual(names.baseName, '..');
  for (const reserved of ['CON', 'PRN', 'AUX', 'NUL', 'COM1', 'LPT9', 'con. ', 'AUX...']) {
    const safe = helpers.buildExportNames(reserved).baseName;
    assert.notEqual(safe.toUpperCase(), reserved.trim().toUpperCase());
    assert.equal(safe, safe.replace(/[. ]+$/, ''));
    assert.ok(!/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[. ]*)$/i.test(safe));
  }
  const dottedProject = helpers.buildExportNames('MAW-1.4更新说明');
  assert.equal(dottedProject.baseName, 'MAW-1.4更新说明');
  assert.deepEqual(JSON.parse(JSON.stringify(dottedProject.files)), {
    project: 'MAW-1.4更新说明.xml',
    subtitles: 'MAW-1.4更新说明.srt',
  });
  assert.equal(helpers.escapeExportXml('a<&>"\''), 'a&lt;&amp;&gt;&quot;&apos;');
  assert.equal(
    helpers.exportPathToFileUrl('C:\\Fixtures\\测试 & take\".mp4'),
    'file://localhost/c%3a/Fixtures/%E6%B5%8B%E8%AF%95%20%26%20take%22.mp4',
  );
  assert.equal(
    helpers.exportPathToFileUrl('file:///E:/素材/表情包.gif'),
    'file://localhost/e%3a/%E7%B4%A0%E6%9D%90/%E8%A1%A8%E6%83%85%E5%8C%85.gif',
  );
  // POSIX 路径中形如 D: 的目录名是合法名称：不得被当作盘符改写大小写或编码形态。
  assert.equal(
    helpers.exportPathToFileUrl('/media/D:/take.mp4'),
    'file:///media/D:/take.mp4',
  );
  assert.equal(
    helpers.exportPathToFileUrl('/fixtures/测试 & take.mp4'),
    'file:///fixtures/%E6%B5%8B%E8%AF%95%20%26%20take.mp4',
  );
  assert.equal(
    helpers.exportPathToFileUrl('file://server/share/测试.mp4'),
    'file://server/share/%E6%B5%8B%E8%AF%95.mp4',
  );
  assert.equal(
    helpers.exportPathToFileUrl('\\\\server\\share\\测试.mp4'),
    'file://server/share/%E6%B5%8B%E8%AF%95.mp4',
  );
  assert.throws(() => helpers.exportPathToFileUrl('file://server'), /UNC file URL must include a share/);
});

test('rejects XML 1.0 forbidden controls and preserves allowed whitespace controls', () => {
  for (const codePoint of [0, 8, 11, 12, 14, 31]) {
    assert.throws(() => helpers.escapeExportXml(`bad${String.fromCodePoint(codePoint)}`), /XML 1\.0 forbidden control/);
  }
  assert.equal(helpers.escapeExportXml('tab\tline\nreturn\r'), 'tab\tline\nreturn\r');
});

test('rejects pathless or malformed names before any output ownership is claimed', () => {
  assert.throws(() => helpers.normalizeExportOptions({ baseName: '' }), /base name/);
  assert.throws(() => helpers.normalizeExportOptions({ baseName: '\u0000' }), /base name/);
  assert.throws(() => helpers.normalizeExportOptions({ baseName: '.' }), /base name/);
  assert.throws(() => helpers.exportPathToFileUrl(''), /path/);
});

test('serializes the shared plan as deterministic FCP 7 XML and mapped SRT', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'C:\\fixtures\\测试 & take.mp4', type: 'video', durationMs: 6000 },
    gaps: [{ start: 1000, end: 1600, removed: true }, { start: 4000, end: 4500, removed: true }],
    segments: [
      { id: 'before', start: 700, end: 950, text: 'A & <B>' },
      { id: 'crossing', start: 1200, end: 1800, text: 'crossing' },
      { id: 'after', start: 4700, end: 5200, text: 'quote " and apostrophe \'', sticker: {
        name: 'sticker', rel: 'icons/测试 & icon.png', start: 4700, end: 5200,
      } },
    ],
  }, { fps: '30000/1001', nativeTextObjects: false });
  const xml = helpers.serializeFcp7Xml(plan, { nativeTextObjects: false });
  const srt = helpers.serializeMappedSrt(plan);
  parseXml(xml);
  assert.equal((xml.match(/<clipitem\b/g) || []).length, 7);
  assert.equal((xml.match(/<generatoritem\b/g) || []).length, 0);
  assert.equal(xmlElements(xml, 'track').length, 3);
  assert.ok(xml.includes('<duration>147</duration>'));
  assert.ok(xml.includes('<in>47</in><out>119</out>'));
  assert.ok(xml.includes('file://localhost/c%3a/fixtures/%E6%B5%8B%E8%AF%95%20%26%20take.mp4'));
  assert.ok(xml.includes('file:///icons/%E6%B5%8B%E8%AF%95%20%26%20icon.png'));
  assert.deepEqual(parseSrt(srt).map(({ start, end }) => [start, end]), [
    ['00:00:00,700', '00:00:00,950'],
    ['00:00:01,000', '00:00:01,200'],
    ['00:00:03,600', '00:00:04,100'],
  ]);
  assert.equal(helpers.serializeFcp7Xml(plan, { nativeTextObjects: false }), xml);
  assert.equal(helpers.serializeMappedSrt(plan), srt);
});

test('places gap-removed media clips and cues on one ms-mapped frame grid', () => {
  // 保留区间边界故意取非整帧毫秒：旧实现逐段「向外取整再累加」会让片段位置随
  // 空隙数量漂移（本例 2 个空隙累计偏 3-4 帧），字幕因此越往后越提前。
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'C:\\fixtures\\drift.mp4', type: 'video', durationMs: 20000 },
    gaps: [
      { start: 1001, end: 1633, removed: true },
      { start: 5007, end: 5999, removed: true },
    ],
    segments: [
      { id: 'a', start: 500, end: 1000, text: 'first' },
      { id: 'b', start: 1633, end: 2100, text: 'boundary' },
      { id: 'c', start: 5999, end: 6500, text: 'second boundary' },
    ],
  }, { fps: 30 });
  const xml = helpers.serializeFcp7Xml(plan, { nativeTextObjects: true });
  const clipFrames = (id) => {
    const match = new RegExp(`<clipitem id="${id}">[\\s\\S]*?<start>(\\d+)</start><end>(\\d+)</end>`).exec(xml);
    return match ? [Number(match[1]), Number(match[2])] : null;
  };
  // 输出 ms 边界 0 / 1001 / 4375 在 30fps 帧网格上 floor → 0 / 30 / 131；末边界 ceil(551.28) = 552。
  assert.deepEqual(clipFrames('video-clip-1'), [0, 30]);
  assert.deepEqual(clipFrames('video-clip-2'), [30, 131]);
  assert.deepEqual(clipFrames('video-clip-3'), [131, 552]);
  assert.deepEqual(clipFrames('audio-clip-2'), [30, 131]);
  // 恰好落在保留区间开头的字幕必须与片段边界同帧（修复前 video-clip-2 从 31 开始，
  // 字幕 30 提前 1 帧；空隙越多偏移越大）。
  assert.deepEqual(clipFrames('text-main-2'), [30, 45]);
  assert.deepEqual(clipFrames('text-main-3'), [131, 147]);
  assert.match(xml, /<sequence id="MAW-sequence"><name>MAW FCP 7 Premiere handoff<\/name><duration>552<\/duration>/);
  // 每个媒体片段的源区间必须与时间线区间等长（1:1 播放速率）。
  for (const match of xml.matchAll(/<clipitem id="(?:video|audio)-clip-\d+">[\s\S]*?<duration>(\d+)<\/duration>[\s\S]*?<start>(\d+)<\/start><end>(\d+)<\/end>[\s\S]*?<in>(\d+)<\/in><out>(\d+)<\/out>/g)) {
    const [duration, start, end, inFrame, outFrame] = match.slice(1).map(Number);
    assert.equal(duration, end - start);
    assert.equal(outFrame - inFrame, end - start);
  }
});

test('resolves sticker media from sticker_root and emits one clip per subtitle occurrence', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'C:\\fixtures\\source.mp4', type: 'video', durationMs: 12000 },
    sticker_root: 'E:/素材/表情包',
    segments: [
      {
        id: 'cue-1', start: 1000, end: 2000,
        sticker: { name: '你得死', filename: '你得死.gif', rel: '描边gif/你得死.gif' },
      },
      {
        id: 'cue-2', start: 3000, end: 4000,
        sticker_ref: { name: '你得死', headIdx: 0 },
      },
    ],
  }, { mode: 'source' });
  assert.equal(plan.stickers.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(plan.stickers.map(({ path, startMs, endMs }) => ({ path, startMs, endMs })))), [
    { path: 'E:/素材/表情包/描边gif/你得死.gif', startMs: 1000, endMs: 2000 },
    { path: 'E:/素材/表情包/描边gif/你得死.gif', startMs: 3000, endMs: 4000 },
  ]);
  const xml = helpers.serializeFcp7Xml(plan);
  parseXml(xml);
  assert.equal((xml.match(/<clipitem id="sticker-clip-/g) || []).length, 2);
  assert.equal((xml.match(/<file id="file-sticker-[^"]+">/g) || []).length, 1);
  assert.match(xml, /<pathurl>file:\/\/localhost\/e%3a\/%E7%B4%A0%E6%9D%90\/%E8%A1%A8%E6%83%85%E5%8C%85\/%E6%8F%8F%E8%BE%B9gif\/.+<\/pathurl>/);
  assert.match(xml, /<clipitem id="sticker-clip-1"><masterclipid>master-sticker-1<\/masterclipid><name>[^<]+<\/name><enabled>TRUE<\/enabled><alphatype>straight<\/alphatype><pixelaspectratio>square<\/pixelaspectratio>/);
  assert.match(xml, /<file id="file-sticker-[^"]+">[\s\S]*?<timecode><rate><timebase>30<\/timebase><ntsc>FALSE<\/ntsc><\/rate><string>00:00:00:00<\/string><frame>0<\/frame><displayformat>NDF<\/displayformat><\/timecode>[\s\S]*?<media><video><samplecharacteristics>[\s\S]*?<width>720<\/width><height>480<\/height>/);
  assert.match(xml, /<clipitem id="sticker-clip-1">[\s\S]*?<start>30<\/start><end>60<\/end>/);
  assert.match(xml, /<clipitem id="sticker-clip-2">[\s\S]*?<start>90<\/start><end>120<\/end>/);
});

// 达芬奇兼容契约（BV195xo6JExV 实测）：
// ① pathurl 必须紧贴 </name> 且位于 <media> 之前；
// ② Windows 盘符编码必须是小写盘符 + 小写 %3a（大写 D%3A 会让达芬奇整段离线）；
// ③ 每个定义型 <file> 节点都必须恰好带一个 <timecode>，且在 <media> 之前；
//    引用型空节点 <file id="x"/> 不计（继承首次定义）。
function assertDaVinciFileContract(xml) {
  parseXml(xml);
  const definingFiles = xml.match(/<file id="[^"]+">[\s\S]*?<\/file>/g) || [];
  const stubFiles = xml.match(/<file id="[^"]+"\/>/g) || [];
  assert.ok(definingFiles.length > 0);
  for (const file of definingFiles) {
    const hasPathurl = file.includes('<pathurl>');
    if (hasPathurl) {
      assert.ok(file.includes('</name><pathurl>'), `pathurl must directly follow </name>: ${file.slice(0, 160)}`);
      assert.ok(file.indexOf('<pathurl>') < file.indexOf('<media>'), `pathurl must precede <media>: ${file.slice(0, 160)}`);
    }
    assert.equal((file.match(/<timecode>/g) || []).length, 1, `defining file needs exactly one timecode: ${file.slice(0, 160)}`);
    assert.ok(file.indexOf('<timecode>') < file.indexOf('<media>'), `timecode must precede <media>: ${file.slice(0, 160)}`);
    if (hasPathurl) {
      const url = /<pathurl>([^<]+)<\/pathurl>/.exec(file)[1];
      // 盘符位置（localhost 后）必须是小写盘符 + 小写 %3a：禁止大写编码形态
      // 与裸冒号形态；路径其余段不受此约束（POSIX 目录名可能形如 D:）。
      assert.doesNotMatch(url, /localhost\/[A-Za-z]%3A\//);
      assert.doesNotMatch(url, /localhost\/[A-Za-z]:/);
    }
  }
  const timecodeCount = (xml.match(/<timecode>/g) || []).length;
  assert.equal(timecodeCount, definingFiles.length);
  return { definingFiles, stubFiles };
}

for (const imageFormat of ['png', 'webp']) for (const includeMedia of [false, true]) {
  test(`FCP7 ${imageFormat} image files obey timecode compatibility with media=${includeMedia}`, () => {
    const plan = helpers.buildProjectExportPlan({
      media: { path: 'C:/demo/source.mp4', type: 'video', durationMs: 3000 },
      segments: [{ id: 'caption', start: 0, end: 2000, text: 'Caption' }],
    }, { timelineMode: 'source', fps: '25', durationMs: 3000 });
    const manifest = { fps: '25', durationFrames: 75, width: 1920, height: 1080, imageFormat,
      tracks: [{ clips: [
        { startFrame: 0, endFrame: 25, path: `C:/demo/caption.${imageFormat}` },
        { startFrame: 25, endFrame: 50, path: `C:/demo/caption.${imageFormat}` },
      ] }] };
    const xml = helpers.serializeFcp7PngXml(plan, manifest, { includeMedia });
    const { definingFiles, stubFiles } = assertDaVinciFileContract(xml);
    assert.equal(definingFiles.filter(file => file.includes(`caption.${imageFormat}`)).length, 1);
    assert.ok(stubFiles.some(file => file.includes('png-file-1')));
    assert.match(xml, /<timecode><rate><timebase>25<\/timebase><ntsc>FALSE<\/ntsc><\/rate><string>00:00:00:00<\/string><frame>0<\/frame><displayformat>NDF<\/displayformat><\/timecode>/);
  });
}

test('keeps every FCP7 file node DaVinci-compatible (pathurl placement, lowercase drive, timecode)', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'E:\\素材\\take 1.mp4', type: 'video', durationMs: 9000 },
    gaps: [{ start: 2000, end: 3000, removed: true }],
    sticker_root: 'D:/素材/表情包',
    segments: [
      { id: 'a', start: 0, end: 1500, text: 'before', sticker: { name: '星', rel: '包/星.png', start: 0, end: 1500 } },
      { id: 'b', start: 3500, end: 5000, text: 'after' },
    ],
  }, { fps: 30, nativeTextObjects: true });
  const xml = helpers.serializeFcp7Xml(plan, { nativeTextObjects: true });
  // 主媒体（多区间 → 1 定义 + 1 stub）、链接音频（1 定义 + 1 stub）、贴纸（1 定义）、
  // GraphicAndType 生成器（每条字幕一个定义，共 2 个，无 pathurl）。
  const { definingFiles, stubFiles } = assertDaVinciFileContract(xml);
  assert.equal(definingFiles.length, 5);
  assert.equal(stubFiles.length, 2);
  assert.equal((xml.match(/<pathurl>/g) || []).length, 3);
  // ② Windows 盘符 URL 一律小写盘符 + 小写 %3a。
  for (const match of xml.matchAll(/<pathurl>file:\/\/localhost\/([^<]+)<\/pathurl>/g)) {
    assert.match(match[1], /^[a-z]%3a\//, match[1]);
  }
  assert.ok(xml.includes('<pathurl>file://localhost/e%3a/%E7%B4%A0%E6%9D%90/take%201.mp4</pathurl>'));
  assert.ok(xml.includes('<pathurl>file://localhost/d%3a/%E7%B4%A0%E6%9D%90/%E8%A1%A8%E6%83%85%E5%8C%85/%E5%8C%85/%E6%98%9F.png</pathurl>'));
  // 主媒体与链接音频的 file 节点同样带 timecode（回归：此前只有贴纸带）。
  assert.match(xml, /<file id="file-source-video-1"><name>take 1\.mp4<\/name><pathurl>[^<]+<\/pathurl><duration>\d+<\/duration><rate><timebase>30<\/timebase><ntsc>FALSE<\/ntsc><\/rate><timecode><rate><timebase>30<\/timebase><ntsc>FALSE<\/ntsc><\/rate><string>00:00:00:00<\/string><frame>0<\/frame><displayformat>NDF<\/displayformat><\/timecode><media>/);
  assert.match(xml, /<file id="file-source-audio"><name>take 1\.mp4<\/name><pathurl>[^<]+<\/pathurl>[\s\S]*?<timecode>[\s\S]*?<\/timecode><media><audio>/);
});

test('keeps audio-only FCP7 exports DaVinci-compatible as well', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'C:\\fixtures\\session.wav', type: 'audio', durationMs: 8000 },
    gaps: [{ start: 3000, end: 4000, removed: true }],
    segments: [
      { id: 'a', start: 0, end: 2000, text: 'one' },
      { id: 'b', start: 4500, end: 7000, text: 'two' },
    ],
  }, { fps: 30 });
  const xml = helpers.serializeFcp7Xml(plan, { nativeTextObjects: true });
  assert.doesNotMatch(xml, /<video>/);
  const { definingFiles, stubFiles } = assertDaVinciFileContract(xml);
  assert.equal(definingFiles.length, 1);
  assert.equal(stubFiles.length, 1);
  assert.ok(xml.includes('<pathurl>file://localhost/c%3a/fixtures/session.wav</pathurl>'));
});

test('preserves supplied sticker dimensions in FCP7 media metadata', () => {
  const project = {
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    gaps: [],
    sticker_root: 'E:/素材/表情包',
    segments: [{ start: 0, end: 1000, text: '问号', sticker: {
      name: '超多疑问-黑', filename: '超多疑问-黑.jpg', rel: '超多疑问-黑.jpg',
      width: 1920, height: 1080, start: 0, end: 1000,
    } }],
  };
  const plan = helpers.buildProjectExportPlan(project, { timelineMode: 'source', fps: 30 });
  const xml = helpers.serializeFcp7Xml(plan);
  assert.match(xml, /<width>1920<\/width><height>1080<\/height>/);
  assert.doesNotMatch(xml, /<width>720<\/width><height>480<\/height>/);
});

test('keeps FCP7 sticker source range equal to its timeline range', () => {
  const project = {
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1001 }, gaps: [], sticker_root: 'E:/素材/表情包',
    segments: [{ start: 101, end: 901, text: '问号', sticker: {
      name: '超多疑问-黑', filename: '超多疑问-黑.jpg', rel: '超多疑问-黑.jpg', width: 1920, height: 1080,
      start: 101, end: 901,
    } }],
  };
  const plan = helpers.buildProjectExportPlan(project, { timelineMode: 'source', fps: 30 });
  const xml = helpers.serializeFcp7Xml(plan);
  const sticker = xml.match(/<clipitem id="sticker-clip-1">[\s\S]*?<duration>(\d+)<\/duration>[\s\S]*?<start>(\d+)<\/start><end>(\d+)<\/end>[\s\S]*?<in>(\d+)<\/in><out>(\d+)<\/out>/);
  assert.ok(sticker, 'sticker clip should be serialized');
  assert.equal(Number(sticker[1]), Number(sticker[3]) - Number(sticker[2]));
  assert.equal(Number(sticker[1]), Number(sticker[5]) - Number(sticker[4]));
});

test('declares two-channel video source audio for linked FCP7 media', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'C:\\fixtures\\stereo.mp4', type: 'video', durationMs: 1000 },
    segments: [{ id: 'cue', start: 100, end: 400, text: 'stereo source' }],
  }, { mode: 'source' });
  const xml = helpers.serializeFcp7Xml(plan);
  parseXml(xml);
  const videoFile = /<file id="file-source-video-1">[\s\S]*?<\/file>/.exec(xml)?.[0];
  const audioFile = /<file id="file-source-audio">[\s\S]*?<\/file>/.exec(xml)?.[0];
  assert.ok(videoFile);
  assert.ok(audioFile);
  assert.match(videoFile, /<audio><duration>30<\/duration><channelcount>2<\/channelcount><\/audio>/);
  assert.match(audioFile, /<audio><duration>30<\/duration><channelcount>2<\/channelcount><\/audio>/);
  assert.deepEqual(parseXmlFileAudio(xml).filter(({ id }) => id.startsWith('file-source-')), [
    { id: 'file-source-video-1', channelcount: '2' },
    { id: 'file-source-audio', channelcount: '2' },
  ]);
  assert.match(xml, /<clipitem id="audio-clip-1">[\s\S]*?<sourcetrack><mediatype>audio<\/mediatype><trackindex>1<\/trackindex><channel>1<\/channel><channelcount>2<\/channelcount><\/sourcetrack>[\s\S]*?<link><linkclipref>video-clip-1<\/linkclipref><mediatype>audio<\/mediatype><trackindex>1<\/trackindex>/);
});

test('emits visible GraphicAndType text clips and omits video for audio-only plans', () => {
  const audioPlan = helpers.buildProjectExportPlan({
    media: { path: '/fixtures/audio.wav', type: 'audio', durationMs: 1000 },
    segments: [{ id: 'cue', start: 100, end: 400, text: 'Audio cue' }],
  }, { mode: 'source', fps: 30 });
  const xml = helpers.serializeFcp7Xml(audioPlan, { nativeTextObjects: true });
  parseXml(xml);
  assert.equal((xml.match(/<track>/g) || []).length, 1);
  assert.equal((xml.match(/<clipitem\b/g) || []).length, 1);
  assert.equal((xml.match(/<generatoritem\b/g) || []).length, 0);
  assert.doesNotMatch(xml, /<video>/);
  const videoPlan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    segments: [{ id: 'cue', start: 100, end: 400, text: 'Video cue' }],
  }, { mode: 'source', fps: 30 });
  const videoXml = helpers.serializeFcp7Xml(videoPlan, { nativeTextObjects: true });
  assert.equal((videoXml.match(/<generatoritem\b/g) || []).length, 0);
  assert.match(videoXml, /<clipitem id="text-main-1">[\s\S]*?<effectid>GraphicAndType<\/effectid>[\s\S]*?<parameterid>1<\/parameterid>[\s\S]*?<value>[A-Za-z0-9+/=]+<\/value>/);
  assert.match(videoXml, /<mediaSource>GraphicAndType<\/mediaSource>/);
});

test('encodes native GraphicAndType text as Premiere UTF-16LE payload', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    segments: [{ id: 'cue', start: 100, end: 400, text: 'TETe 改名' }],
  }, { mode: 'source', fps: 30 });
  const xml = helpers.serializeFcp7Xml(plan, { nativeTextObjects: true });
  const effect = /<effectid>GraphicAndType<\/effectid>[\s\S]*?<\/effect>/.exec(xml)?.[0];
  const encoded = /<parameterid>1<\/parameterid>[\s\S]*?<value>([^<]+)<\/value>/.exec(effect)?.[1];
  assert.ok(encoded);
  const bytes = Buffer.from(encoded, 'base64');
  assert.equal(bytes[0], 0xf6);
  assert.deepEqual([...bytes.subarray(1, 8)], [10, 0, 0, 0, 0, 0, 0]);
  const payload = JSON.parse(bytes.subarray(8).toString('utf16le'));
  assert.equal(payload.mTextParam.mStyleSheet.mText, 'TETe 改名');
  assert.equal(payload.mTextParam.mAlignment, 2);
  assert.equal(payload.mTextParam.mStyleSheet.mFontSize.mParamValues[0][1], 60);
  assert.equal(payload.mVersion, 1);
  // 顶层与样式表结构必须逐字段对齐真实 Premiere 导出的单一样式 run payload：
  // 实机验证多余或异形字段（mUnderline / mShadowFontMapHash 等）会让 PR 静默
  // 丢弃整个样式表——文字渲染但字体、字号回落默认。
  assert.deepEqual(Object.keys(payload), ['mTextParam', 'mVersion']);
  assert.equal(payload.mTextParam.mStyleSheet.mUnderline, undefined);
});

test('writes the preview subtitle font into the GraphicAndType payload', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    preview: { subtitle: { font_family: 'song' } },
    segments: [{ id: 'cue', start: 100, end: 400, text: '字体' }],
  }, { mode: 'source', fps: 30 });
  const xml = helpers.serializeFcp7Xml(plan, { nativeTextObjects: true });
  const effect = /<effectid>GraphicAndType<\/effectid>[\s\S]*?<\/effect>/.exec(xml)?.[0];
  const encoded = /<parameterid>1<\/parameterid>[\s\S]*?<value>([^<]+)<\/value>/.exec(effect)?.[1];
  const bytes = Buffer.from(encoded, 'base64');
  const payload = JSON.parse(bytes.subarray(8).toString('utf16le'));
  assert.equal(payload.mTextParam.mStyleSheet.mFontName.mParamValues[0][1], 'FangSong');
});

test('maps the default preview font to a platform CJK family instead of Arial', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    segments: [{ id: 'cue', start: 100, end: 400, text: '默认字体' }],
  }, { mode: 'source', fps: 30 });
  assert.equal(plan.subtitleFontFamily, 'Noto Sans CJK SC');
  const yaheiPlan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    preview: { subtitle: { font_family: 'yahei' } },
    segments: [{ id: 'cue', start: 100, end: 400, text: '字体' }],
  }, { mode: 'source', fps: 30 });
  assert.equal(yaheiPlan.subtitleFontFamily, 'Microsoft YaHei');
  const localPlan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    preview: { subtitle: { font_family: 'AlimamaFangYuanTiVF-SemiBoldRound' } },
    segments: [{ id: 'cue', start: 100, end: 400, text: '字体' }],
  }, { mode: 'source', fps: 30 });
  assert.equal(localPlan.subtitleFontFamily, 'AlimamaFangYuanTiVF-SemiBoldRound');
});

test('declares the sequence frame size and integer timebase for Premiere import', () => {
  const sizedPlan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    media_metadata: { video_width: 3840, video_height: 2160 },
    segments: [{ id: 'cue', start: 100, end: 400, text: '尺寸' }],
  }, { mode: 'source', fps: '30000/1001' });
  const sizedXml = helpers.serializeFcp7Xml(sizedPlan);
  const videoFormat = /<video><format><samplecharacteristics>[\s\S]*?<\/samplecharacteristics><\/format>/.exec(sizedXml)?.[0];
  assert.ok(videoFormat, 'sequence video format should be declared');
  assert.match(videoFormat, /<timebase>30<\/timebase><ntsc>TRUE<\/ntsc>/);
  assert.match(videoFormat, /<width>3840<\/width><height>2160<\/height><anamorphic>FALSE<\/anamorphic><pixelaspectratio>square<\/pixelaspectratio>/);
  assert.match(sizedXml, /<audio><format><samplecharacteristics><depth>16<\/depth><samplerate>48000<\/samplerate><\/samplecharacteristics><\/format>/);
  assert.doesNotMatch(sizedXml, /<timebase>\d+\/\d+<\/timebase>/);
  const legacyPlan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    segments: [{ id: 'cue', start: 100, end: 400, text: '旧工程' }],
  }, { mode: 'source', fps: 60 });
  const legacyXml = helpers.serializeFcp7Xml(legacyPlan);
  const legacyFormat = /<video><format><samplecharacteristics>[\s\S]*?<\/samplecharacteristics><\/format>/.exec(legacyXml)?.[0];
  assert.match(legacyFormat, /<timebase>60<\/timebase><ntsc>FALSE<\/ntsc>/);
  assert.match(legacyFormat, /<width>1920<\/width><height>1080<\/height>/);
});

test('writes the full transform parameter set with a centered lower-third Position into GraphicAndType clips', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    media_metadata: { video_width: 3840, video_height: 2160 },
    segments: [{ id: 'cue', start: 100, end: 400, text: '位置' }],
  }, { mode: 'source', fps: 30 });
  const xml = helpers.serializeFcp7Xml(plan, { nativeTextObjects: true });
  const effect = /<effectid>GraphicAndType<\/effectid>[\s\S]*?<\/effect>/.exec(xml)?.[0];
  assert.ok(effect, 'GraphicAndType effect should be serialized');
  for (const parameterid of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]) {
    assert.match(effect, new RegExp(`<parameterid>${parameterid}</parameterid>`), `transform parameter ${parameterid} should exist`);
  }
  assert.match(effect, /<parameterid>2<\/parameterid><name>Transform<\/name><ParameterControlType>11<\/ParameterControlType><UpperBound>false<\/UpperBound><value>-91445760000000000,false,0,0,0,0,0,0<\/value><\/parameter>/);
  assert.match(effect, /<parameterid>3<\/parameterid><name>Position<\/name><value>-91445760000000000,0\.5:0\.85,0,0,0,0,0,0,5,4,0,0,0,0<\/value><\/parameter>/);
  assert.match(effect, /<parameterid>4<\/parameterid><name>Scale<\/name><LowerBound>0<\/LowerBound><UpperBound>4000<\/UpperBound><value>-91445760000000000,100\.,0,0,0,0,0,0<\/value><\/parameter>/);
  assert.match(effect, /<parameterid>8<\/parameterid><name>Opacity<\/name><LowerBound>0<\/LowerBound><UpperBound>100<\/UpperBound><value>-91445760000000000,100\.,0,0,0,0,0,0<\/value><\/parameter>/);
  assert.match(effect, /<parameterid>9<\/parameterid><name>Anchor Point<\/name><value>-91445760000000000,0:0,0,0,0,0,0,0,5,4,0,0,0,0<\/value><\/parameter>/);
  assert.match(effect, /<parameterid>21<\/parameterid><name>Parent Rotation<\/name><ParameterControlType>3<\/ParameterControlType><LowerBound>-32768<\/LowerBound><UpperBound>32767<\/UpperBound><value>-91445760000000000,0\.,0,0,0,0,0,0<\/value><\/parameter>/);
  const encoded = /<parameterid>1<\/parameterid>[\s\S]*?<value>([^<]+)<\/value>/.exec(effect)?.[1];
  const payload = JSON.parse(Buffer.from(encoded, 'base64').subarray(8).toString('utf16le'));
  assert.equal(payload.mTextParam.mStyleSheet.mFontSize.mParamValues[0][1], 120);
});

test('declares sequence-sized Graphic canvas and Vector Motion for native text clips', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    media_metadata: { video_width: 3840, video_height: 2160 },
    segments: [{ id: 'cue', start: 100, end: 400, text: '画布' }],
  }, { mode: 'source', fps: 30 });
  const xml = helpers.serializeFcp7Xml(plan, { nativeTextObjects: true });
  const textFile = /<file id="file-text-main-1">[\s\S]*?<\/file>/.exec(xml)?.[0];
  assert.ok(textFile, 'text file should be serialized');
  assert.match(textFile, /<samplecharacteristics><rate><timebase>30<\/timebase><ntsc>FALSE<\/ntsc><\/rate><width>3840<\/width><height>2160<\/height><anamorphic>FALSE<\/anamorphic><pixelaspectratio>square<\/pixelaspectratio><fielddominance>none<\/fielddominance><\/samplecharacteristics>/);
  const vectorMotion = /<effectid>GraphicGroup<\/effectid>[\s\S]*?<\/effect>/.exec(xml)?.[0];
  assert.ok(vectorMotion, 'Vector Motion (GraphicGroup) effect should be serialized before GraphicAndType');
  assert.match(xml, /<name>Vector Motion<\/name><effectid>GraphicGroup<\/effectid>/);
  assert.match(vectorMotion, /<parameterid>1<\/parameterid><name>Position<\/name><value>-91445760000000000,0:0,0,0,0,0,0,0,5,4,0,0,0,0<\/value><\/parameter>/);
  assert.match(vectorMotion, /<parameterid>2<\/parameterid><name>Scale<\/name><LowerBound>0<\/LowerBound><UpperBound>10000<\/UpperBound><UpperUIBound>200<\/UpperUIBound><value>-91445760000000000,100\.,0,0,0,0,0,0<\/value><\/parameter>/);
  assert.match(vectorMotion, /<parameterid>6<\/parameterid><name>Anchor Point<\/name><value>-91445760000000000,0:0,0,0,0,0,0,0,5,4,0,0,0,0<\/value><\/parameter>/);
  assert.ok(xml.indexOf('<effectid>GraphicGroup</effectid>') < xml.indexOf('<effectid>GraphicAndType</effectid>'), 'Vector Motion should precede GraphicAndType');
});

test('selects main, extension, and both subtitle tracks in XML and SRT', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    segments: [{ start: 100, end: 300, text: 'main' }],
    multi_subtitle: { enabled: true, tracks: [{ segments: [{ start: 400, end: 700, text: 'extension' }] }] },
  }, { mode: 'source' });
  for (const subtitleTracks of ['main', 'main_and_extension']) {
    const xml = helpers.serializeFcp7Xml(plan, { subtitleTracks, nativeTextObjects: true });
    const srt = helpers.serializeMappedSrt(plan, { subtitleTracks });
    assert.equal((xml.match(/<clipitem id="text-/g) || []).length, subtitleTracks === 'main' ? 1 : 2);
    assert.equal(parseSrt(srt).length, subtitleTracks === 'main' ? 1 : 2);
  }
});

test('exports the overlay track as its own cues, text track, and sticker tracks', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 5000 },
    sticker_root: 'C:/stickers',
    segments: [{ start: 100, end: 300, text: 'main' }],
    overlay_track: {
      enabled: true,
      segments: [
        { start: 400, end: 700, text: 'overlay one', sticker: { name: 'cat', rel: 'cat.png', width: 320, height: 240 } },
        { start: 800, end: 1100, text: 'overlay two', sticker_ref: { name: 'cat', headIdx: 0 } },
      ],
    },
  }, { mode: 'source' });
  assert.equal(plan.cues.overlay.length, 2);
  assert.equal(plan.cues.overlay[0].text, 'overlay one');
  assert.equal(plan.overlayStickers.length, 2);
  assert.equal(plan.overlayStickers[0].track, 'overlay');
  assert.equal(plan.overlayStickers[0].path, 'C:/stickers/cat.png');
  assert.equal(plan.overlayStickers[1].path, 'C:/stickers/cat.png');

  // 叠加轨字幕独立成轨；主轨 stickers 与叠加轨 stickers 各用各的轨道。
  const xml = helpers.serializeFcp7Xml(plan, { subtitleTracks: 'all', nativeTextObjects: true });
  assert.equal((xml.match(/<clipitem id="text-main-/g) || []).length, 1);
  assert.equal((xml.match(/<clipitem id="text-overlay-/g) || []).length, 2);
  assert.ok(xml.includes('<name>overlay one</name>'));
  assert.ok(xml.includes('clipitem id="overlay-sticker-clip-1"'));
  assert.ok(xml.includes('<name>MAW sticker - cat</name>'));
  assert.equal((xml.match(/<track>/g) || []).length >= 4, true);
  // 仅叠加轨 / 映射 SRT 选择。
  const overlayOnlyXml = helpers.serializeFcp7Xml(plan, { subtitleTracks: 'overlay', nativeTextObjects: true });
  assert.equal((overlayOnlyXml.match(/<clipitem id="text-/g) || []).length, 2);
  const overlaySrt = helpers.serializeMappedSrt(plan, { subtitleTracks: 'overlay' });
  assert.equal(parseSrt(overlaySrt).length, 2);
  // 关闭叠加轨（schema：enabled=false 不导出）→ 没有叠加 cue，也没有表情包。
  const disabledPlan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 5000 },
    segments: [{ start: 100, end: 300, text: 'main' }],
    overlay_track: { enabled: false, segments: [{ start: 400, end: 700, text: 'hidden' }] },
  }, { mode: 'source' });
  assert.equal(disabledPlan.cues.overlay.length, 0);
  assert.equal(disabledPlan.overlayStickers.length, 0);
});

test('buildAssPayload writes overlay cues on layer 2 with a baked Overlay style', () => {
  const ass = helpers.buildAssPayload(
    [{ start: 100, end: 300, text: 'main' }],
    { overlaySegments: [
      { start: 150, end: 350, text: 'overlay' },
      { start: 400, end: 200, text: 'invalid' },
      { start: 500, end: 600, text: 'skip me', disabled: true },
    ] },
  );
  const dialogueLines = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
  assert.equal(dialogueLines.length, 2);
  assert.match(dialogueLines[0], /^Dialogue: 0,/);
  assert.match(dialogueLines[1], /^Dialogue: 2,/);
  assert.ok(dialogueLines[1].includes(',Overlay,,0,0,0,'));
  // 叠加轨引用独立样式，MarginV 固化进样式行（legacy：80 + 1.2×72 = 166），
  // 事件行不再携带边距覆盖。
  const overlayStyle = ass.split('\n').find((line) => line.startsWith('Style: Overlay,'));
  assert.ok(overlayStyle);
  assert.ok(overlayStyle.endsWith(',10,10,166,1'));
});

test('buildAssPayload anchors overlay cues to the active main style margin', () => {
  // ASS 模式：主字幕垂直边距来自样式库（用户可改），叠加轨按
  // 「主样式边距 + 1.2 × 字号」固化（120 + round(86.4) = 206）。
  const styled = helpers.buildAssPayload(
    [{ start: 100, end: 300, text: 'main' }],
    {
      assProfile: { id: 'ass', styleId: 'ass', animations: {} },
      assStyle: { id: 'ass', fontSize: 72, marginV: 120, primaryColor: '#ffffff', outlineColor: '#000000', outline: 2 },
      overlaySegments: [{ start: 150, end: 350, text: 'overlay' }],
      appearance: {},
    },
  );
  const styledOverlay = styled.split('\n').find((line) => line.startsWith('Dialogue: 2,'));
  assert.ok(styledOverlay.includes(',Overlay,,0,0,0,'));
  const overlayStyleLine = styled.split('\n').find((line) => line.startsWith('Style: Overlay,'));
  assert.ok(overlayStyleLine.endsWith(',10,10,206,1'));
  const defaultStyleLine = styled.split('\n').find((line) => line.startsWith('Style: Default,'));
  assert.ok(defaultStyleLine.endsWith(',10,10,120,1'));
});

test('buildAssPayload styles overlay cues exactly like main cues in every ass_color_style mode', () => {
  const overlaySegments = [
    { start: 150, end: 350, text: 'overlay blue', color: { name: 'blue' } },
    { start: 400, end: 600, text: 'overlay plain' },
  ];
  const options = {
    assProfile: { id: 'ass', styleId: 'ass', animations: {} },
    assStyle: { id: 'ass', primaryColor: '#123456', outlineColor: '#000000', outline: 2 },
    overlaySegments,
    appearance: {},
  };
  // text（默认）：叠加轨带颜色标记的句子与主字幕一样引用调色板变体，
  // 但挂在独立的 Overlay 前缀样式上。
  const textMode = helpers.buildAssPayload(
    [{ start: 100, end: 300, text: 'main red', color: { name: 'red' } }],
    { ...options, appearance: { ass_color_style: 'text' } },
  );
  const textOverlay = textMode.split('\n').filter((line) => line.startsWith('Dialogue: 2,'));
  assert.equal(textOverlay.length, 3); // Blue cue splits at the main cue's end.
  assert.ok(textOverlay[0].includes(',Overlay BLUE,'));
  assert.ok(textOverlay[2].includes(',Overlay,'));
  assert.ok(textMode.includes('Style: Overlay,'));
  assert.ok(textMode.includes('Style: Overlay BLUE,'));
  // none：调色板样式不导出，主轨与叠加轨一起回落，不再悬挂未定义引用。
  const noneMode = helpers.buildAssPayload(
    [{ start: 100, end: 300, text: 'main red', color: { name: 'red' } }],
    { ...options, appearance: { ass_color_style: 'none' } },
  );
  const noneOverlay = noneMode.split('\n').filter((line) => line.startsWith('Dialogue: 2,'));
  assert.equal(noneOverlay.length, 3);
  assert.ok(noneOverlay.every((line) => line.includes(',Overlay,')));
  assert.ok(!noneMode.split('\n').some((line) => line.startsWith('Style: Overlay BLUE,')));
});

test('buildAssPayload preserves fade and transform clocks while overlay follows main movement', () => {
  const ass = helpers.buildAssPayload(
    [{ start: 100, end: 900, text: 'main' }],
    {
      assProfile: {
        id: 'ass', styleId: 'ass',
        animations: {
          fad: { enabled: true, inMs: 200, outMs: 300 },
          move: { enabled: true, x1: 0, y1: 960, x2: 100, y2: 500, t1: 0, t2: 1000 },
          t: { enabled: true, startMs: 0, endMs: 500, accel: 1, tags: String.raw`\fs40` },
        },
      },
      assStyle: { id: 'ass', primaryColor: '#123456', outlineColor: '#000000', outline: 2 },
      overlaySegments: [{ start: 150, end: 850, text: 'overlay' }],
      appearance: {},
    },
  );
  const dialogue = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
  assert.ok(dialogue.length > 2, 'active boundaries and clamp crossings split movement pieces');
  const overlay = dialogue.filter(line => line.startsWith('Dialogue: 2,'));
  assert.ok(overlay.length > 0);
  assert.ok(overlay.some(line => line.includes('\\move(')), 'overlay follows the active main movement');
  assert.ok(overlay.every(line => /\\t\(-?\d+,/.test(line)), 'each piece carries the original transform clock');
  assert.ok(overlay.every(line => /\\(?:fad|fade)\(/.test(line)));
  assert.ok(dialogue[0].includes('\\move(0,960,100,500,0,1000)'));
});

test('buildAssPayload turns single-cue fade markers into fad tags from the style-library durations', () => {
  const ass = helpers.buildAssPayload(
    [{ start: 0, end: 1000, text: '>>淡入<<' }],
    {
      assProfile: {
        id: 'ass', styleId: 'ass',
        animations: { fad: { enabled: false, inMs: 120, outMs: 240 } },
      },
      assStyle: { id: 'ass', primaryColor: '#123456', outlineColor: '#000000', outline: 2 },
      assExtensionStyle: { id: 'ass-extension' },
      appearance: {},
      extensionSegments: [{ start: 0, end: 1000, text: '淡出<<' }],
      overlaySegments: [{ start: 0, end: 1000, text: '>>叠加' }],
    },
  );
  const dialogue = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
  // 主轨：两端标记 → fad(in,out)，字面标记剥离。
  assert.ok(dialogue[0].includes('{\\fad(120,240)}淡入'), dialogue[0]);
  assert.ok(!dialogue[0].includes('>>') && !dialogue[0].includes('<<'), dialogue[0]);
  // 副字幕轨（Layer 1）：只有行尾 << → fad(0,out)。
  const extension = dialogue.find((line) => line.startsWith('Dialogue: 1,'));
  assert.ok(extension.includes('{\\fad(0,240)}淡出'), extension);
  // 叠加轨（Layer 2）：只有行首 >> → fad(in,0)。
  const overlay = dialogue.find((line) => line.startsWith('Dialogue: 2,'));
  assert.ok(overlay.includes('{\\fad(120,0)}叠加'), overlay);
});

test('single-cue fade markers override the global ASS animation switch', () => {
  const ass = helpers.buildAssPayload(
    [{ start: 0, end: 1000, text: '>>句子' }],
    {
      assProfile: {
        id: 'ass', styleId: 'ass',
        animations: {
          fade: { enabled: true, alpha1: 0, alpha2: 255, alpha3: 0, t1: 0, t2: 250, t3: 750, t4: 1000 },
          fad: { enabled: true, inMs: 500, outMs: 600 },
        },
      },
      assStyle: { id: 'ass', primaryColor: '#123456', outlineColor: '#000000', outline: 2 },
      appearance: {},
    },
  );
  const dialogue = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
  // 单句标记优先：用句内 fad 覆盖全局 fade/fad 开关。
  assert.ok(dialogue[0].includes('{\\fad(500,0)}句子'), dialogue[0]);
  assert.ok(!dialogue[0].includes('\\fade('), dialogue[0]);
});

test('parses single-cue fade markers with the special-symbol rule', () => {
  const bothEnds = helpers.parseSentenceFadeMarkers('>>你好<<', 'double');
  assert.equal(bothEnds.text, '你好');
  assert.equal(bothEnds.fadeIn, true);
  assert.equal(bothEnds.fadeOut, true);
  const inOnly = helpers.parseSentenceFadeMarkers('>>你好', 'double');
  assert.equal(inOnly.text, '你好');
  assert.equal(inOnly.fadeIn, true);
  assert.equal(inOnly.fadeOut, false);
  const outOnly = helpers.parseSentenceFadeMarkers('你好<<', 'double');
  assert.equal(outOnly.text, '你好');
  assert.equal(outOnly.fadeIn, false);
  assert.equal(outOnly.fadeOut, true);
  // 双符号默认只认双符号：单符号保持原样。
  const doubleIgnoresSingle = helpers.parseSentenceFadeMarkers('>你好<', 'double');
  assert.equal(doubleIgnoresSingle.text, '>你好<');
  assert.equal(doubleIgnoresSingle.fadeIn, false);
  assert.equal(doubleIgnoresSingle.fadeOut, false);
  // both：单符号也识别为 fad。
  const bothRuleSingle = helpers.parseSentenceFadeMarkers('>你好<', 'both');
  assert.equal(bothRuleSingle.text, '你好');
  assert.equal(bothRuleSingle.fadeIn, true);
  assert.equal(bothRuleSingle.fadeOut, true);
  // 旧值 single 与设置归一化一致，迁移为 both。
  const legacySingle = helpers.parseSentenceFadeMarkers('>你好<', 'single');
  assert.equal(legacySingle.text, '你好');
  assert.equal(legacySingle.fadeIn, true);
  assert.equal(legacySingle.fadeOut, true);
  assert.equal(helpers.stripSentenceFadeMarkers('>>你好<<'), '你好');
  assert.equal(helpers.stripSentenceFadeMarkers('你好'), '你好');
});

test('SRT export strips single-cue fade markers without touching the text', () => {
  const srt = helpers.buildSrtPayload(
    [{ start: 0, end: 1000, text: '>>你好<<' }, { start: 1000, end: 2000, text: '普通' }],
    { formatTime: (ms) => `T${ms}` },
  );
  assert.ok(srt.includes('\n你好\n'), srt);
  assert.ok(!srt.includes('>>') && !srt.includes('<<'), srt);
  assert.ok(srt.includes('\n普通\n'), srt);
});

test('buildAssPayload writes extension cues on layer 1 with a single Extension style', () => {
  const ass = helpers.buildAssPayload(
    [{ start: 100, end: 900, text: 'main' }],
    {
      assProfile: {
        id: 'ass', styleId: 'ass',
        animations: {
          fad: { enabled: true, inMs: 150, outMs: 250 },
          move: { enabled: true, x1: 0, y1: 900, x2: 0, y2: 400, t1: 0, t2: 800 },
        },
      },
      assStyle: { id: 'ass', primaryColor: '#123456', outlineColor: '#000000', outline: 2 },
      assExtensionStyle: { id: 'ass-extension', fontSize: 54, marginV: 166, primaryColor: '#ffd34d' },
      extensionSegments: [
        { start: 120, end: 880, text: 'extension line' },
        { start: 900, end: 950, text: 'disabled', disabled: true },
      ],
      overlaySegments: [{ start: 150, end: 850, text: 'overlay' }],
      appearance: {},
    },
  );
  const dialogue = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
  assert.ok(dialogue.length > 3);
  const extensions = dialogue.filter(line => line.startsWith('Dialogue: 1,'));
  assert.ok(extensions.length > 0 && extensions.every(line => line.includes(',Extension,,0,0,0,')));
  // 副字幕固定在样式预设位置：绝对 \pos、无移动动画（不跟随主字幕 \move）。
  assert.ok(extensions.every(line => line.includes('\\pos(')), 'secondary cues keep their preset position');
  assert.ok(extensions.every(line => !line.includes('\\move(')), 'secondary cues do not follow main movement');
  assert.ok(extensions.every(line => /\\(?:fad|fade)\(/.test(line)));
  // 副字幕样式：独立样式行，字号按 1080p 参考换算，边距完全来自样式。
  const extensionStyle = ass.split('\n').find((line) => line.startsWith('Style: Extension,'));
  assert.ok(extensionStyle);
  assert.ok(extensionStyle.includes(',54,'));
  assert.ok(extensionStyle.endsWith(',10,10,166,1'));
});

test('secondary cue position is fixed without changing other secondary cues or creating a scale override', () => {
  const main = [{ start: 0, end: 1000, text: 'main' }];
  const automatic = { id: 'auto', start: 0, end: 1000, text: 'Automatic' };
  // #443 的定位操作只写入坐标。逐句缩放是独立能力；不能把两者混为一谈，
  // 否则会掩盖“拖动定位不应凭空改变字号”的回归。
  const manual = { id: 'manual', start: 100, end: 900, text: 'Manual',
    assOverride: { pos: { x: 320, y: 140 } } };
  const frame = extensionSegments => {
    let plan;
    const ass = helpers.buildAssPayload(main, {
      assProfile: { id: 'ass', styleId: 'ass', animations: {} },
      assExtensionStyle: { id: 'ass-extension', fontSize: 54, marginV: 100 },
      extensionSegments, onAssPlan: value => { plan = value; },
    });
    return { ass, items: helpers.assStackFrame(plan, 500).items };
  };
  const baseline = frame([automatic]).items.find(item => item.segment.id === 'auto');
  const { ass, items } = frame([automatic, manual]);
  const positioned = items.find(item => item.segment.id === 'manual');
  assert.deepEqual({ ...positioned.anchor }, { x: 320, y: 140 });
  assert.equal(positioned.cueScale, 1);
  assert.deepEqual(items.find(item => item.segment.id === 'auto').anchor, baseline.anchor);
  const dialogue = ass.split('\n').filter(line => line.startsWith('Dialogue:') && line.includes('Manual'));
  assert.ok(dialogue.length > 0 && dialogue.every(line => line.includes('\\pos(320,140)')));
});

test('buildAssPayload chains the overlay anchor above the extension track', () => {
  const options = {
    assProfile: { id: 'ass', styleId: 'ass', animations: {} },
    assStyle: { id: 'ass', fontSize: 72, marginV: 80, primaryColor: '#ffffff', outlineColor: '#000000', outline: 2 },
    overlaySegments: [{ start: 150, end: 850, text: 'overlay' }],
    appearance: {},
  };
  // 无副字幕：叠加锚定 = 主样式边距 80 + 1.2 × 72 = 166。
  const withoutExtension = helpers.buildAssPayload(
    [{ start: 100, end: 900, text: 'main' }], options,
  );
  const overlayStyleOnly = withoutExtension.split('\n')
    .find((line) => line.startsWith('Style: Overlay,'));
  assert.ok(overlayStyleOnly.endsWith(',10,10,166,1'));
  // 副字幕位置跟随其样式预设（本例 marginV 166），不再参与叠加字幕的锚定：
  // 有无副字幕，叠加字幕都固定锚定在主字幕上方 166。
  const withExtension = helpers.buildAssPayload(
    [{ start: 100, end: 900, text: 'main' }],
    {
      ...options,
      assExtensionStyle: { id: 'ass-extension', fontSize: 54, marginV: 166 },
      extensionSegments: [{ start: 120, end: 880, text: 'extension line' }],
    },
  );
  const overlayStyleChained = withExtension.split('\n')
    .find((line) => line.startsWith('Style: Overlay,'));
  assert.ok(overlayStyleChained.endsWith(',10,10,166,1'));
  // 副字幕事件行不覆盖 MarginV（第三个边距位为 0 = 使用样式预设值）。
  const extensionEvent = withExtension.split('\n').find((line) => line.startsWith('Dialogue: 1,'));
  assert.ok(extensionEvent.includes(',Extension,,0,0,0,'));
});

test('buildAssPayload overlay style inherits the anchor layer horizontal alignment and side margins', () => {
  const options = {
    videoWidth: 1920,
    videoHeight: 1080,
    assProfile: { id: 'ass', styleId: 'ass', animations: {} },
    assStyle: { id: 'ass', fontSize: 72, marginV: 80, primaryColor: '#ffffff', outlineColor: '#000000', outline: 2 },
    overlaySegments: [{ start: 150, end: 850, text: 'overlay' }],
    appearance: {},
  };
  // 副字幕样式为顶部居中（Alignment 8，左右边距 40/50）：它只影响副字幕
  // 自己的固定位置；叠加字幕始终锚定主字幕上方，对齐与水平边距来自主样式
  // （80 + round(1.2 × 72) = 166）。
  const topExtension = helpers.buildAssPayload(
    [{ start: 100, end: 900, text: 'main' }],
    {
      ...options,
      assExtensionStyle: {
        id: 'ass-extension', fontSize: 54, marginV: 100, marginL: 40, marginR: 50, alignment: 8,
      },
      extensionSegments: [{ start: 120, end: 880, text: 'extension line' }],
    },
  );
  const overlayStyleChained = topExtension.split('\n')
    .find((line) => line.startsWith('Style: Overlay,'));
  assert.ok(overlayStyleChained);
  assert.match(overlayStyleChained, /,2,10,10,166,1$/);
  // 副字幕全部禁用：叠加字幕同样是主样式锚定的 166。
  const disabledExtension = helpers.buildAssPayload(
    [{ start: 100, end: 900, text: 'main' }],
    {
      ...options,
      assExtensionStyle: {
        id: 'ass-extension', fontSize: 54, marginV: 100, marginL: 40, marginR: 50, alignment: 8,
      },
      extensionSegments: [{ start: 120, end: 880, text: 'extension line', disabled: true }],
    },
  );
  const overlayStyleFallback = disabledExtension.split('\n')
    .find((line) => line.startsWith('Style: Overlay,'));
  assert.ok(overlayStyleFallback);
  assert.match(overlayStyleFallback, /,2,10,10,166,1$/);
});

test('buildAssPayload uses shared absolute stacked positions for top, middle and mixed alignments', () => {
  for (const playResY of [1080, 2160]) {
    const playResX = playResY * 16 / 9;
    for (const mainAlignment of [1, 5, 9]) {
      for (const extensionAlignment of [3, 4, 8]) {
        const mainStyle = { id: 'ass', fontSize: 72, marginV: 160, alignment: mainAlignment };
        const extensionStyle = { id: 'ass-extension', fontSize: 54, marginV: 7,
          alignment: extensionAlignment, marginL: 40, marginR: 50 };
        let plan;
        const ass = helpers.buildAssPayload([{ start: 0, end: 1000, text: 'main' }], {
          onAssPlan: value => { plan = value; },
          playResX, playResY, assStyle: mainStyle, assExtensionStyle: extensionStyle,
          assProfile: { id: 'ass', styleId: 'ass', animations: {} },
          extensionSegments: [{ start: 0, end: 1000, text: 'extension' }],
          overlaySegments: [{ start: 0, end: 1000, text: 'overlay' }],
        });
        const events = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
        const frame = helpers.assStackFrame(plan, 500);
        assert.equal(frame.items.length, 3);
        for (const [index, item] of Array.from(frame.items).entries()) {
          const position = events[index].match(/\\pos\(([-\d.]+),([-\d.]+)\)/);
          assert.ok(position);
          assert.ok(Math.abs(Number(position[1]) - item.anchor.x) < 0.001);
          assert.ok(Math.abs(Number(position[2]) - item.anchor.y) < 0.001);
          assert.ok(events[index].includes(`\\an${item.alignment}\\q2`));
          // 副字幕跟随样式预设定位，不参与避碰收缩：允许按预设贴边。
          if (item.role === 'extension') continue;
          assert.ok(item.anchor.y + item.rect.top * item.scale >= 0);
          assert.ok(item.anchor.y + item.rect.bottom * item.scale <= playResY);
        }
        const byRole = (role) => frame.items.find((item) => item.role === role);
        const mainItem = byRole('main');
        const extensionItem = byRole('extension');
        const overlayItem = byRole('overlay');
        assert.ok(mainItem && extensionItem && overlayItem);
        // 叠加字幕在主字幕上方，两层不重叠。
        assert.ok(overlayItem.anchor.y + overlayItem.rect.bottom * overlayItem.scale
          < mainItem.anchor.y + mainItem.rect.top * mainItem.scale);
        // 副字幕固定层：锚点 = 样式对齐 + MarginV 的标准锚点，越界时按文字
        // 边界收进画面（与排布平移、主字幕的移动动画完全无关）。
        const padding = Math.max(2, Math.round(playResY / 135));
        const extensionExpected = helpers.assCanvasAnchorPoint({
          alignment: extensionStyle.alignment,
          margins: { left: extensionStyle.marginL, right: extensionStyle.marginR, vertical: extensionStyle.marginV },
          playResX, playResY,
        });
        const clampedExpected = {
          x: Math.min(Math.max(extensionExpected.x, padding - extensionItem.rect.left), playResX - padding - extensionItem.rect.right),
          y: Math.min(Math.max(extensionExpected.y, padding - extensionItem.rect.top), playResY - padding - extensionItem.rect.bottom),
        };
        assert.ok(Math.abs(extensionItem.anchor.x - clampedExpected.x) < 0.001);
        assert.ok(Math.abs(extensionItem.anchor.y - clampedExpected.y) < 0.001);
      }
    }
  }
});

test('reports malformed intervals, missing sticker paths, and stale serializer warnings', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    gaps: [{ start: 100, end: 200, removed: true }],
    segments: [
      { start: 100, end: 100, text: 'empty' },
      { start: 250, end: 300, text: 'missing sticker', sticker: { name: 'missing', start: 250, end: 300 } },
    ],
  });
  assert.ok(plan.warnings.some((warning) => warning.code === 'invalid_cue'));
  assert.ok(plan.warnings.some((warning) => warning.code === 'missing_sticker_path'));
  assert.throws(() => helpers.serializeFcp7Xml({ ...plan, keptIntervals: [{ start: 0, end: 0 }] }), /empty export interval/);
});

test('clamps gap-removed cues and stickers to source duration before serialization', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    gaps: [{ start: 200, end: 300, removed: true }, { start: 700, end: 800, removed: true }],
    segments: [
      { start: 900, end: 5000, text: 'outside', sticker: { path: 's.png', start: 900, end: 5000 } },
    ],
  }, { fps: 30 });
  assert.equal(plan.cues.main[0].sourceEndMs, 1000);
  assert.equal(plan.stickers[0].sourceEndMs, 1000);
  assert.ok(plan.warnings.some((warning) => warning.code === 'clamped_cue_to_duration'));
  assert.ok(plan.warnings.some((warning) => warning.code === 'clamped_sticker_to_duration'));
  const xml = helpers.serializeFcp7Xml(plan, { nativeTextObjects: true });
  const sequenceDuration = Number(/<sequence id="MAW-sequence">[\s\S]*?<duration>(\d+)<\/duration>/.exec(xml)[1]);
  for (const match of xml.matchAll(/<(?:clipitem|generatoritem)[^>]*>[\s\S]*?<start>(\d+)<\/start><end>(\d+)<\/end>/g)) {
    assert.ok(Number(match[2]) <= sequenceDuration);
  }
});

test('resolves every source video and audio file reference to one definition', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    gaps: [{ start: 200, end: 300, removed: true }],
    segments: [
      { start: 0, end: 200, sticker: { path: 'one.png' } },
      { start: 300, end: 600, sticker: { path: 'two.png' } },
    ],
  });
  const xml = helpers.serializeFcp7Xml(plan);
  const sourceVideoRefs = [...xml.matchAll(/<clipitem id="video-clip-\d+">[\s\S]*?<file id="([^"]+)"/g)].map((match) => match[1]);
  const sourceAudioRefs = [...xml.matchAll(/<clipitem id="audio-clip-\d+">[\s\S]*?<file id="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(sourceVideoRefs.length > 1);
  assert.deepEqual(new Set(sourceVideoRefs), new Set(['file-source-video-1']));
  assert.deepEqual(new Set(sourceAudioRefs), new Set(['file-source-audio']));
  assert.equal((xml.match(/<file id="file-source-video-1"><name>/g) || []).length, 1);
  assert.equal((xml.match(/<file id="file-source-audio"><name>/g) || []).length, 1);
  assert.match(xml, /<clipitem id="video-clip-1">[\s\S]*?<in>0<\/in><out>6<\/out>/);
  assert.match(xml, /<clipitem id="video-clip-2">[\s\S]*?<in>9<\/in><out>30<\/out>/);
  assert.match(xml, /<clipitem id="audio-clip-1">[\s\S]*?<in>0<\/in><out>6<\/out>/);
  assert.match(xml, /<clipitem id="audio-clip-2">[\s\S]*?<in>9<\/in><out>30<\/out>/);
});

test('clamps public export mappings beyond source duration to output duration', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', durationMs: 1000 },
    gaps: [{ start: 200, end: 300, removed: true }], segments: [],
  });
  assert.equal(plan.mapSourceToOutput(5000), plan.outputDurationMs);
  assert.equal(helpers.mapExportTime(plan.mapping, 5000), plan.outputDurationMs);
});

test('rejects unsupported serializer subtitle track values', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', durationMs: 1000 }, segments: [],
  }, { mode: 'source' });
  assert.throws(() => helpers.serializeFcp7Xml(plan, { subtitleTracks: 'invalid' }), /unsupported subtitle tracks/);
  assert.throws(() => helpers.serializeMappedSrt(plan, { subtitleTracks: 'invalid' }), /unsupported subtitle tracks/);
});

test('rejects serializer input that lacks media path, duration, or frame profile', () => {
  assert.throws(() => helpers.serializeFcp7Xml({ media: { type: 'video' } }), /media path/);
  assert.throws(() => helpers.serializeMappedSrt({ cues: { main: [] } }), /media path/);
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 }, segments: [],
  }, { mode: 'source' });
  assert.throws(() => helpers.serializeFcp7Xml({ ...plan, frameProfile: null }), /frame profile/);
});

test('rejects export plans whose overlay stickers fall outside the output duration', () => {
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 }, segments: [],
  }, { mode: 'source' });
  assert.throws(
    () => helpers.serializeMappedSrt({ ...plan, overlayStickers: [{ startMs: 0, endMs: 1200 }] }),
    /export sticker outside output duration/,
  );
  assert.doesNotThrow(() => helpers.serializeMappedSrt({
    ...plan, overlayStickers: [{ startMs: 0, endMs: 800 }],
  }, { subtitleTracks: 'main' }));
});

test('translates every project-export option, outcome, and warning key in both locales', () => {
  const keys = [
    '导出时间线模式', '去空隙时间线', '原始时间线', '导出帧率', '写入原生字幕文本对象',
    '自定义…', '宽度', '高度', '自定义合成尺寸需要 16–7680 之间的整数宽高',
    '导出副字幕轨', '主轨字幕', '主轨与副轨字幕', '导出文件名', '导出媒体路径缺失',
    '导出媒体时长缺失', '导出文件名无效', '导出警告',
    'FCP 7 XML，可用于 PR / VEGAS',
    'FCP 7 XML 可用于 PR / VEGAS 等剪辑软件；原生文字模式面向 Premiere。',
    '原生文本仅作为可选交接数据，不承诺样式或位置还原；SRT 可通过独立按钮导出。未写入原生文本时「导出字幕轨」不生效。',
    '导出 XML', 'FCP 7 XML 已保存', 'FCP 7 XML 下载已发起',
    'FCP 7 XML 保存已取消', 'FCP 7 XML 保存失败', 'FCP 7 XML 导出失败',
  ];
  assert.equal(JSON.stringify(i18n.validateTranslationKeys(keys)), JSON.stringify({ zh: [], en: [], 'zh-TW': [], ja: [] }));
  for (const key of keys) assert.equal(i18n.translateText(key, 'zh'), key);
  assert.equal(JSON.stringify(i18n.validateTranslationKeys([...keys, '不存在的 Todo 3 key'])), JSON.stringify({
    zh: ['不存在的 Todo 3 key'], en: ['不存在的 Todo 3 key'], 'zh-TW': ['不存在的 Todo 3 key'], ja: ['不存在的 Todo 3 key'],
  }));
});

test('builds XML and SRT artifacts from one shared export plan', async () => {
  // Given: two artifacts derived from one frozen export plan.
  const plan = helpers.buildProjectExportPlan({
    media: { path: 'fixture.mp4', type: 'video', durationMs: 1000 },
    segments: [{ start: 100, end: 400, text: 'shared plan' }],
  }, { mode: 'source' });
  const artifacts = helpers.buildFcp7ExportArtifacts(plan, {
    baseName: 'fixture', nativeTextObjects: false, subtitleTracks: 'main',
  });
  const order = [];

  // When: both browser saves complete.
  const result = await helpers.saveSequentialExportArtifacts(artifacts, async (artifact) => {
    order.push(artifact.kind);
    return { status: 'saved' };
  });

  // Then: XML is first, SRT is second, and both retain the same plan identity.
  assert.deepEqual(order, ['xml', 'srt']);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    xml: 'saved', srt: 'saved', complete: true,
  });
  assert.equal(artifacts[0].plan, plan);
  assert.equal(artifacts[1].plan, plan);
  assert.equal(Object.isFrozen(artifacts), true);
  assert.equal(Object.isFrozen(artifacts[0]), true);
});

test('stops artifact saving after XML cancellation', async () => {
  // Given: an XML-first export pair.
  const artifacts = Object.freeze([
    Object.freeze({ kind: 'xml' }), Object.freeze({ kind: 'srt' }),
  ]);
  let calls = 0;

  // When: the first save is cancelled.
  const result = await helpers.saveSequentialExportArtifacts(artifacts, async () => {
    calls += 1;
    return { status: 'cancelled' };
  });

  // Then: SRT is never requested and is reported as not attempted.
  assert.equal(calls, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    xml: 'cancelled', srt: 'not_attempted', complete: false,
  });
});

test('reports second artifact failure without false complete success', async () => {
  // Given: an XML-first export pair and distinct browser outcomes.
  const artifacts = Object.freeze([
    Object.freeze({ kind: 'xml' }), Object.freeze({ kind: 'srt' }),
  ]);
  const outcomes = [{ status: 'saved' }, { status: 'failed' }];

  // When: XML saves and SRT fails.
  const result = await helpers.saveSequentialExportArtifacts(
    artifacts,
    async () => outcomes.shift(),
  );

  // Then: the partial save remains explicit.
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    xml: 'saved', srt: 'failed', complete: false,
  });
});

test('keeps dispatched artifact downloads distinct from confirmed saves', async () => {
  // Given: a browser that can only dispatch anchor downloads.
  const artifacts = Object.freeze([
    Object.freeze({ kind: 'xml' }), Object.freeze({ kind: 'srt' }),
  ]);

  // When: both downloads are dispatched without save confirmation.
  const result = await helpers.saveSequentialExportArtifacts(
    artifacts,
    async () => ({ status: 'dispatched' }),
  );

  // Then: the pair completes, but neither artifact is called saved.
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    xml: 'dispatched', srt: 'dispatched', complete: true,
  });
});

test('builds an ffconcat plan from kept media intervals', () => {
  assert.equal(helpers.buildFfconcat("D:\\Media\\Alice's take.mp4", [
    { start: 0, end: 1000 },
    { start: 1600, end: 4500 },
  ]), [
    'ffconcat version 1.0',
    "file 'D:/Media/Alice'\\''s take.mp4'",
    'inpoint 0.000',
    'outpoint 1.000',
    "file 'D:/Media/Alice'\\''s take.mp4'",
    'inpoint 1.600',
    'outpoint 4.500',
    '',
  ].join('\n'));
});


test('maps a waveform click to the nearest timestamped word boundary', () => {
  const segment = {
    start: 0,
    end: 1200,
    text: '你好，世界！',
    items: [
      { text: '你好', start: 0, end: 400 },
      { text: '世界', start: 600, end: 1000 },
      { text: '！', start: 1000, end: 1200 },
    ],
  };
  assert.equal(helpers.splitCharOffsetAtTime(segment, 520), 3);
  assert.equal(helpers.splitCharOffsetAtTime(segment, 1080), 3);
  assert.equal(helpers.splitCharOffsetAtTime({
    start: 0,
    end: 100,
    text: '好！',
    items: [
      { text: '好', start: 0, end: 80 },
      { text: '！', start: 80, end: 100 },
    ],
  }, 90), null);
});


test('waveform split fallback keeps the caret on a Unicode character boundary', () => {
  const segment = { start: 0, end: 300, text: 'A😀B' };
  assert.equal(helpers.splitCharOffsetAtTime(segment, 200), 3);
  assert.equal(helpers.splitCharOffsetAtTime({ start: 0, end: 100, text: '猫' }, 50), null);
});


test('distinguishes usable word timestamps from missing or invalid timing data', () => {
  assert.equal(helpers.hasUsableSplitTimestamps({ start: 0, end: 1000, text: '没有时间码' }), false);
  assert.equal(helpers.hasUsableSplitTimestamps({
    start: 0,
    end: 1000,
    text: '有时间码',
    items: [
      { start: 0, end: 450, text: '有时' },
      { start: 550, end: 1000, text: '间码' },
    ],
  }), true);
  assert.equal(helpers.hasUsableSplitTimestamps({
    start: 0,
    end: 1000,
    text: '时间不完整',
    items: [
      { text: '时间' },
      { text: '不完整' },
    ],
  }), false);
});


test('shares configured Enter semantics between list editing and current cue editing', () => {
  assert.equal(helpers.configuredEnterAction({ key: 'Enter', ctrlKey: true }, 'ctrl-enter'), 'split');
  assert.equal(helpers.configuredEnterAction({ key: 'Enter' }, 'ctrl-enter'), 'save');
  assert.equal(helpers.configuredEnterAction({ key: 'Enter' }, 'enter'), 'split');
  assert.equal(helpers.configuredEnterAction({ key: 'Enter', ctrlKey: true }, 'enter'), 'save');
  assert.equal(helpers.configuredEnterAction({ key: 'Enter', shiftKey: true }, 'ctrl-enter'), 'newline');
  // macOS：⌘（metaKey）与 Ctrl 等价
  assert.equal(helpers.configuredEnterAction({ key: 'Enter', metaKey: true }, 'ctrl-enter'), 'split');
  assert.equal(helpers.configuredEnterAction({ key: 'Enter', metaKey: true }, 'enter'), 'save');
  assert.equal(helpers.configuredEnterAction({ key: 'Enter', shiftKey: true, metaKey: true }, 'ctrl-enter'), 'split');
  assert.equal(helpers.configuredEnterAction({ key: 'Enter', ctrlKey: true, metaKey: true }, 'enter'), 'save');
  assert.equal(
    helpers.configuredEnterAction({ key: 'Enter', shiftKey: true, ctrlKey: true }, 'enter'),
    'split',
  );
});


test('isMacPlatform detects macOS while other platforms do not', () => {
  assert.equal(helpers.isMacPlatform({ platform: 'MacIntel' }), true);
  assert.equal(helpers.isMacPlatform({ platform: 'iPhone' }), true);
  assert.equal(helpers.isMacPlatform({ platform: 'Win32' }), false);
  assert.equal(helpers.isMacPlatform({ platform: 'Linux x86_64' }), false);
  // 无 navigator 环境（如 node 测试）安全降级为 false
  assert.equal(helpers.isMacPlatform(null), false);
});


test('history stack: push clears redo and peek reports top without popping', () => {
  const h = helpers.createHistoryStack(100);
  assert.equal(h.canUndo(), false);
  assert.equal(h.canRedo(), false);
  assert.equal(h.peekUndo(), null);
  h.push({ kind: 'segments', label: 'A', segs: [1] });
  h.push({ kind: 'segments', label: 'B', segs: [2] });
  assert.equal(h.undoLength(), 2);
  assert.equal(h.canUndo(), true);
  assert.deepEqual(h.peekUndo(), { kind: 'segments', label: 'B', segs: [2] });
  assert.equal(h.undoLength(), 2); // peek 不消费
});


test('history stack: popUndo/popRedo round-trip restores records and mirrors current snapshots', () => {
  const h = helpers.createHistoryStack(100);
  h.push({ kind: 'segments', label: 'edit1', segs: ['after1'] });
  h.push({ kind: 'segments', label: 'edit2', segs: ['after2'] });

  // undo edit2: 当前状态 'after2' 进入 redo，返回 'edit2'（其 segs 是 edit2 之前的快照）
  const undoRecord = h.popUndo({ kind: 'segments', label: 'edit2', segs: ['after2'] });
  assert.deepEqual(undoRecord, { kind: 'segments', label: 'edit2', segs: ['after2'] });
  assert.equal(h.undoLength(), 1);
  assert.equal(h.redoLength(), 1);
  assert.equal(h.canRedo(), true);

  // redo edit2: 当前状态（刚还原的 'edit2' 之前状态）回到 undo，返回 redo 顶部 'after2'
  const redoRecord = h.popRedo({ kind: 'segments', label: 'edit2', segs: ['before2'] });
  assert.deepEqual(redoRecord, { kind: 'segments', label: 'edit2', segs: ['after2'] });
  assert.equal(h.undoLength(), 2);
  assert.equal(h.redoLength(), 0);
});


test('history stack: a new push after undo clears the redo stack', () => {
  const h = helpers.createHistoryStack(100);
  h.push({ kind: 'segments', label: 'A', segs: [1] });
  h.popUndo({ kind: 'segments', label: 'A', segs: [1] });
  assert.equal(h.redoLength(), 1);
  h.push({ kind: 'segments', label: 'B', segs: [2] });
  assert.equal(h.redoLength(), 0);
  assert.equal(h.canRedo(), false);
  assert.equal(h.undoLength(), 1);
});


test('history stack: limit trims oldest undo entries and clamps to at least 1', () => {
  const h = helpers.createHistoryStack(3);
  h.push({ label: 'a' });
  h.push({ label: 'b' });
  h.push({ label: 'c' });
  h.push({ label: 'd' });
  assert.equal(h.undoLength(), 3);
  assert.equal(h.peekUndo().label, 'd');
  // 最旧的 'a' 被裁掉
  const first = h.popUndo({ label: 'cur' });
  assert.equal(first.label, 'd');
  const second = h.popUndo({ label: 'cur' });
  assert.equal(second.label, 'c');
  const third = h.popUndo({ label: 'cur' });
  assert.equal(third.label, 'b');
  assert.equal(h.canUndo(), false);
  // undo 已空：popUndo 返回 null，不抛错；redo 仍持有 3 条镜像
  assert.equal(h.popUndo({ label: 'x' }), null);
  assert.equal(h.redoLength(), 3);
  // 清空 redo 后 popRedo 才返回 null
  h.clearRedo();
  assert.equal(h.popRedo({ label: 'x' }), null);
});


test('history stack: clear and clearRedo reset the right stacks', () => {
  const h = helpers.createHistoryStack(100);
  h.push({ label: 'a' });
  h.popUndo({ label: 'cur' });
  h.push({ label: 'b' });
  // undo=[b], redo=[] 已被 push 清空
  assert.equal(h.redoLength(), 0);
  h.popUndo({ label: 'cur' });
  // undo=[], redo=[cur]
  assert.equal(h.undoLength(), 0);
  assert.equal(h.redoLength(), 1);
  h.clearRedo();
  assert.equal(h.redoLength(), 0);
  h.push({ label: 'c' });
  h.push({ label: 'd' });
  h.clear();
  assert.equal(h.undoLength(), 0);
  assert.equal(h.redoLength(), 0);
});


// === preview.subtitle geometry helpers ===

test('normalizePreviewGeometry returns default geometry for invalid input', () => {
  const expected = { x: 0.1, y: 0.76, width: 0.8, height: 0.16 };
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.normalizePreviewGeometry(null))), expected);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.normalizePreviewGeometry('bad'))), expected);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.normalizePreviewGeometry({}))), expected);
});

test('normalizePreviewGeometry clamps out-of-range values to valid bounds', () => {
  const geo = JSON.parse(JSON.stringify(helpers.normalizePreviewGeometry({ x: -0.5, y: 2, width: 0.1, height: 2 })));
  assert.equal(geo.x, 0);
  assert.equal(geo.width, helpers.PREVIEW_MIN_WIDTH); // 0.20
  assert.equal(geo.height, 1);
  // y was 2, but y + height must be <= 1, so y = 1 - height = 0
  assert.equal(geo.y, 0);
});

test('clampPreviewGeometry enforces min-size and box-fits-inside-player', () => {
  const clamped = JSON.parse(JSON.stringify(
    helpers.clampPreviewGeometry({ x: 0.9, y: 0.9, width: 0.5, height: 0.5 }),
  ));
  assert.ok(clamped.x + clamped.width <= 1.0001, 'x + width <= 1');
  assert.ok(clamped.y + clamped.height <= 1.0001, 'y + height <= 1');
  assert.ok(clamped.width >= helpers.PREVIEW_MIN_WIDTH - 0.0001, 'width >= min');
  assert.ok(clamped.height >= helpers.PREVIEW_MIN_HEIGHT - 0.0001, 'height >= min');
  assert.ok(clamped.x >= 0 && clamped.y >= 0, 'x,y >= 0');
});

test('previewGeometryToCss converts normalized fractions to percentage strings', () => {
  const css = helpers.previewGeometryToCss({ x: 0.5, y: 0.25, width: 0.4, height: 0.1 });
  assert.equal(css.left, '50.0000%');
  assert.equal(css.top, '25.0000%');
  assert.equal(css.width, '40.0000%');
  assert.equal(css.height, '10.0000%');
});

test('applyPreviewGeometryDelta moves the box and clamps to player bounds', () => {
  const geo = { x: 0.4, y: 0.4, width: 0.3, height: 0.2 };
  const moved = helpers.applyPreviewGeometryDelta(geo, 'move', 0.5, 0.5);
  // 0.4 + 0.5 = 0.9, but x + width (0.3) must be <= 1 → x = 0.7
  assert.ok(moved.x + moved.width <= 1.0001);
  assert.ok(moved.y + moved.height <= 1.0001);
  assert.ok(Math.abs(moved.width - 0.3) < 1e-9);
  assert.ok(Math.abs(moved.height - 0.2) < 1e-9);
});

test('applyPreviewGeometryDelta resize-se grows width and height', () => {
  const geo = { x: 0.1, y: 0.1, width: 0.3, height: 0.2 };
  const resized = helpers.applyPreviewGeometryDelta(geo, 'se', 0.2, 0.1);
  assert.ok(Math.abs(resized.x - 0.1) < 1e-9);
  assert.ok(Math.abs(resized.y - 0.1) < 1e-9);
  assert.ok(Math.abs(resized.width - 0.5) < 1e-9, `width ~0.5, got ${resized.width}`);
  assert.ok(Math.abs(resized.height - 0.3) < 1e-9, `height ~0.3, got ${resized.height}`);
});

test('applyPreviewGeometryDelta resize-nw shrinks and enforces min-size', () => {
  const geo = { x: 0.1, y: 0.1, width: 0.3, height: 0.2 };
  // drag nw by (+0.4, +0.15) — tries to shrink width to -0.1, height to 0.05
  const resized = helpers.applyPreviewGeometryDelta(geo, 'nw', 0.4, 0.15);
  assert.ok(resized.width >= helpers.PREVIEW_MIN_WIDTH - 0.0001, 'width >= min');
  assert.ok(resized.height >= helpers.PREVIEW_MIN_HEIGHT - 0.0001, 'height >= min');
});

test('applyPreviewGeometryDelta resize-w keeps right edge fixed at min-size', () => {
  const geo = { x: 0.2, y: 0.2, width: 0.4, height: 0.2 };
  // drag west handle right by 0.3 → width would be 0.1 < min 0.20
  const resized = helpers.applyPreviewGeometryDelta(geo, 'w', 0.3, 0);
  assert.ok(resized.width >= helpers.PREVIEW_MIN_WIDTH - 0.0001);
  // right edge (x + width) should stay at original 0.2 + 0.4 = 0.6
  assert.ok(Math.abs((resized.x + resized.width) - 0.6) < 0.001);
});


test('builds a resource-free Lottie caption animation with cue and word timing', () => {
  const animation = helpers.buildLottieAnimation([
    {
      start: 0,
      end: 1000,
      text: '你好 world',
      items: [
        { start: 0, end: 400, text: '你' },
        { start: 400, end: 700, text: '好' },
        { start: 700, end: 1000, text: 'world' },
      ],
    },
    { start: 1000, end: 1500, text: '被禁用', disabled: true },
  ], {
    width: 1920,
    height: 1080,
    fps: '30000/1001',
    durationMs: 1500,
    subtitle: { x: 0.1, y: 0.7, width: 0.8, height: 0.2, font_size: 18, font_family: 'yahei' },
    highlightColor: '#00ff80',
  });
  assert.equal(animation.w, 1920);
  assert.equal(animation.h, 1080);
  assert.ok(Math.abs(animation.fr - 30000 / 1001) < 1e-9);
  assert.equal(animation.op, 45);
  assert.equal(animation.meta.renderMode, 'text');
  assert.equal(animation.meta.fontFamily, 'Microsoft YaHei');
  assert.deepEqual(JSON.parse(JSON.stringify(animation.assets)), []);
  assert.equal(animation.layers.length, 1);
  const layer = animation.layers[0];
  assert.equal(layer.t.d.k[0].s.t, '你好 world'.replace(/\n/gu, '\r'));
  assert.equal(layer.t.d.k[0].s.f, 'Microsoft YaHei');
  assert.deepEqual(JSON.parse(JSON.stringify(layer.t.m.a.k)), [0, 0]);
  assert.deepEqual(JSON.parse(JSON.stringify(layer.t.p)), {});
  assert.equal(layer.t.a[0].s.r, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(layer.t.a[0].a.fc.k)), [0, 1, 0.5019607843137255]);
  assert.deepEqual(JSON.parse(JSON.stringify(
    layer.t.a[0].s.s.k.slice(0, 2).map((keyframe) => keyframe.t),
  )), [0, 11]);
  assert.deepEqual(JSON.parse(JSON.stringify(
    layer.t.a[0].s.e.k.slice(0, 2).map((keyframe) => keyframe.t),
  )), [0, 11]);
});


test('marks Lottie vector mode for server-side glyph conversion', () => {
  const animation = helpers.buildLottieAnimation([
    { start: 0, end: 600, text: '你好 Hello' },
  ], {
    durationMs: 600,
    renderMode: 'glyph',
    subtitle: { font_family: 'yahei' },
  });
  assert.equal(animation.meta.renderMode, 'glyph');
  assert.equal(animation.meta.fontFamily, 'Microsoft YaHei');
  assert.equal(animation.layers[0].ty, 5);
  assert.equal(animation.layers[0].t.d.k[0].s.t, '你好 Hello');
});


test('falls back to evenly timed character highlights when cue items are unavailable', () => {
  const animation = helpers.buildLottieAnimation([
    { start: 1000, end: 2000, text: '字幕' },
  ], { durationMs: 2000 });
  const animator = animation.layers[0].t.a[0];
  assert.ok(animator);
  assert.equal(animator.s.r, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(
    animator.s.s.k.slice(0, 2).map((keyframe) => keyframe.t),
  )), [30, 45]);
  assert.deepEqual(JSON.parse(JSON.stringify(
    animator.s.e.k.slice(0, 2).map((keyframe) => keyframe.t),
  )), [30, 45]);
  assert.equal(animator.s.s.k.at(-1).t, 60);
  assert.equal(animator.s.e.k.at(-1).t, 60);
});


test('builds an OGraf package contract with a Chinese-capable Canvas Web Component', () => {
  const graphic = helpers.buildOgrafGraphic([
    {
      start: 0,
      end: 1000,
      text: '你好 world',
      items: [
        { start: 0, end: 400, text: '你' },
        { start: 400, end: 700, text: '好' },
        { start: 700, end: 1000, text: 'world' },
      ],
    },
    { start: 1000, end: 1500, text: '被禁用', disabled: true },
  ], {
    width: 1920,
    height: 1080,
    fps: '30000/1001',
    durationMs: 1500,
    subtitle: { x: 0.1, y: 0.7, width: 0.8, height: 0.2, font_size: 18, font_family: 'default' },
    highlightColor: '#00ff80',
  });
  assert.equal(graphic.manifestFilename, 'maw-dynamic-captions.ograf.json');
  assert.equal(graphic.mainFilename, 'maw-dynamic-captions.mjs');
  assert.equal(graphic.manifest.main, graphic.mainFilename);
  assert.equal(
    graphic.manifest.$schema,
    'https://ograf.ebu.io/v1/specification/json-schemas/graphics/schema.json',
  );
  assert.equal(graphic.manifest.supportsRealTime, true);
  assert.equal(graphic.manifest.supportsNonRealTime, true);
  assert.equal(graphic.manifest.schema.type, 'object');
  assert.equal(graphic.manifest.schema.properties.cues.type, 'array');
  assert.match(graphic.mainSource, /class MawDynamicCaptions extends HTMLElement/);
  const constructorSource = graphic.mainSource.slice(
    graphic.mainSource.indexOf('constructor()'),
    graphic.mainSource.indexOf('connectedCallback()'),
  );
  assert.doesNotMatch(
    constructorSource,
    /this\.style\./,
    'custom-element constructors must not mutate host attributes before upgrade completes',
  );
  assert.match(graphic.mainSource, /async goToTime/);
  assert.match(graphic.mainSource, /async setActionsSchedule/);
  assert.match(graphic.mainSource, /export default MawDynamicCaptions/);
  assert.match(graphic.mainSource, /你好 world/);
  assert.match(graphic.mainSource, /Microsoft YaHei/);
  const dataMatch = /const DEFAULT_DATA = ([\s\S]*?);\n\nfunction clamp/u.exec(graphic.mainSource);
  assert.ok(dataMatch, 'OGraf main script should embed the caption data');
  const data = JSON.parse(dataMatch[1]);
  assert.equal(data.cues.length, 1);
  assert.deepEqual(data.cues[0].ranges[0], { start: 0, end: 1, startMs: 0, endMs: 400 });
  assert.equal(data.cues[0].ranges[2].start, 3);
  assert.equal(data.subtitle.highlightColor, '#00ff80');
});


// === multi-subtitle helpers ===

test('imports legacy multi-subtitle data with stable IDs and preserves optional extension items', () => {
  const legacy = {
    segments: [{ start: 0, end: 1000, text: '主' }],
    multi_subtitle: {
      enabled: true,
      tracks: [{
        id: 'translation',
        segments: [{ start: 40, end: 960, text: 'extension', items: [{ start: 40, end: 960, text: 'extension' }] }],
      }],
      bindings: [],
    },
  };
  const before = JSON.stringify(legacy);
  const project = helpers.importProject(legacy).project;
  helpers.normalizeMultiSubtitleProject(project);
  assert.equal(helpers.getMainTrack(project).segments[0].id, 'main-cue-1');
  assert.equal(helpers.getExtensionTrack(project).segments[0].id, 'translation-cue-1');
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.getExtensionTrack(project).segments[0].items)), [
    { start: 40, end: 960, text: 'extension' },
  ]);
  assert.equal(project.bilingual.display_mode, 'both');
  assert.equal(helpers.detectSubtitleSplitMode(helpers.getMainTrack(project).segments[0].text), 'continuous');
  assert.equal(JSON.stringify(legacy), before);
});


test('imports an enabled overlay track with stable IDs without creating a bilingual track', () => {
  const legacy = {
    segments: [{ start: 0, end: 1000, text: '主字幕' }],
    overlay_track: {
      enabled: true,
      segments: [{ start: 400, end: 800, text: '叠加字幕' }],
    },
  };

  const project = helpers.importProject(legacy).project;

  assert.equal(helpers.getOverlayTrack(project).enabled, true);
  assert.equal(helpers.getOverlayTrack(project).segments[0].id, 'overlay-cue-1');
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.getTracksByRole(project, 'secondary'))), []);
});

test('invalid imported subtitle items fail without changing the source project', () => {
  const legacy = { segments: [{ start: 0, end: 1000, text: 'main' }], multi_subtitle: { tracks: [
    { id: 'translation', segments: [{ start: 0, end: 1000, text: 'translation', items: [{ start: 0, end: 1000 }] }] },
  ] } };
  const before = JSON.stringify(legacy);
  assert.throws(() => helpers.importProject(legacy), /items\[0\]\.text/);
  assert.equal(JSON.stringify(legacy), before);
});


test('merges main and overlay cues by start time with main track tie priority', () => {
  const merged = helpers.mergeMainAndOverlaySegments(
    [
      { start: 0, end: 1000, text: '主一' },
      { start: 2000, end: 3000, text: '主二' },
    ],
    [
      { start: 500, end: 1500, text: '叠一' },
      { start: 2000, end: 2500, text: '叠二' },
    ],
  );

  assert.deepEqual(JSON.parse(JSON.stringify(merged.map((segment) => segment.text))), [
    '主一', '叠一', '主二', '叠二',
  ]);
});


test('includes overlay track data in a segment history snapshot', () => {
  const project = helpers.importProject({ segments: [{ start: 0, end: 1000, text: '主字幕' }],
    overlay_track: { enabled: true, segments: [{ start: 0, end: 1000, text: '叠加字幕' }] } }).project;
  const snapshot = helpers.buildSegmentsHistorySnapshot(project);

  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.tracks.find(track => track.role === 'overlay'))),
    JSON.parse(JSON.stringify(helpers.getOverlayTrack(project))));
  assert.notEqual(snapshot.tracks[1].segments, helpers.getOverlayTrack(project).segments);
});


test('moves a segment between main and overlay tracks keeping target start order', () => {
  const main = [
    { id: 'a', start: 0, end: 1000 },
    { id: 'b', start: 2000, end: 3000 },
  ];
  const overlay = [{ id: 'o1', start: 500, end: 1200 }];

  // 主轨 index 0（start 0）应插到 overlay 的 start 500 之前。
  assert.equal(helpers.moveSegmentBetweenTracks(main, overlay, 0), 0);
  assert.equal(main.length, 1);
  assert.equal(main[0].id, 'b');
  assert.deepEqual(overlay.map((segment) => segment.id), ['a', 'o1']);

  // 越界与无效下标安全返回 -1，不改动两侧数组。
  assert.equal(helpers.moveSegmentBetweenTracks(main, overlay, 5), -1);
  assert.equal(helpers.moveSegmentBetweenTracks(main, overlay, -1), -1);
  assert.equal(main.length, 1);
  assert.equal(overlay.length, 2);

  // 反向：把 overlay 的 'a' 移回主轨，应按 start 升序插到 'b' 之前。
  assert.equal(helpers.moveSegmentBetweenTracks(overlay, main, 0), 0);
  assert.deepEqual(main.map((segment) => segment.id), ['a', 'b']);
  assert.deepEqual(overlay.map((segment) => segment.id), ['o1']);

  // 同 start 时插到既有段之后，保持目标轨稳定排序。
  const target = [{ id: 't1', start: 1000, end: 1500 }];
  assert.equal(helpers.moveSegmentBetweenTracks([main[1]], target, 0), 1);
  assert.deepEqual(target.map((segment) => segment.id), ['t1', 'b']);
});


test('shifts selection sets and the range anchor after a cue is removed', () => {
  // 被移除的下标本身被选中：移出选中集，其后选中项前移一位（5 前移为 4），
  // 锚点在被移除下标之后时同样前移（5 前移为 4）。
  const selection = new Set([1, 3, 5]);
  const result = helpers.shiftSelectionAfterRemoval(selection, 5, 3);
  assert.equal(result.wasSelected, true);
  assert.deepEqual([...selection].sort(), [1, 4]);
  assert.equal(result.nextAnchor, 4);

  // 锚点正好是被移除的下标：锚点清空为 -1，避免 Shift 范围选悬空。
  const anchorSelection = new Set([2, 7]);
  const anchorReset = helpers.shiftSelectionAfterRemoval(anchorSelection, 2, 2);
  assert.equal(anchorReset.wasSelected, true);
  assert.deepEqual([...anchorSelection].sort(), [6]);
  assert.equal(anchorReset.nextAnchor, -1);

  // 被移除的下标未被选中：选中集仅做前移（4 前移为 3），锚点不变。
  const untouched = new Set([0, 4]);
  const notSelected = helpers.shiftSelectionAfterRemoval(untouched, 1, 2);
  assert.equal(notSelected.wasSelected, false);
  assert.deepEqual([...untouched].sort(), [0, 3]);
  assert.equal(notSelected.nextAnchor, 1);

  // 锚点与选中项都在被移除下标之前：完全不受影响。
  const before = new Set([0, 1]);
  const unchanged = helpers.shiftSelectionAfterRemoval(before, 1, 4);
  assert.equal(unchanged.wasSelected, false);
  assert.deepEqual([...before].sort(), [0, 1]);
  assert.equal(unchanged.nextAnchor, 1);

  // 非法输入不抛错：返回未选中与原锚点。
  const invalid = helpers.shiftSelectionAfterRemoval(null, 3, Number.NaN);
  assert.equal(invalid.wasSelected, false);
  assert.equal(invalid.nextAnchor, 3);
});


test('browser ID repair reserves later explicit IDs like the server contract', () => {
  const project = {
    segments: [
      { start: 0, end: 1000, text: 'generated' },
      { id: 'main-cue-1', start: 1000, end: 2000, text: 'explicit' },
      { start: 2000, end: 3000, text: 'next' },
    ],
  };

  const canonical = helpers.importProject(project).project;

  assert.deepEqual([...helpers.getMainTrack(canonical).segments].map((segment) => segment.id), [
    'main-cue-1-2', 'main-cue-1', 'main-cue-3',
  ]);
});


test('swaps main and extension subtitle tracks and rewrites binding offsets', () => {
  const legacy = {
    segments: [{
      id: 'main-001', start: 0, end: 1000, text: 'English',
      items: [{ start: 0, end: 1000, text: 'English' }],
      color: { name: 'yellow', value: '#c4a019', start: 0, end: 2200 },
    }, {
      id: 'main-002', start: 1200, end: 2200, text: 'English two',
      items: [{ start: 1200, end: 2200, text: 'English two' }],
      color: null, color_ref: { name: 'yellow', headIdx: 0 },
    }],
    multi_subtitle: {
      enabled: true,
      main_split_mode: 'word',
      tracks: [{
        id: 'translation',
        split_mode: 'continuous',
        segments: [{
          id: 'translation-001', start: 40, end: 960, text: '中文',
          items: [{ start: 40, end: 960, text: '中文' }],
        }, {
          id: 'translation-002', start: 1240, end: 2160, text: '中文二',
          items: [{ start: 1240, end: 2160, text: '中文二' }],
        }],
      }],
      bindings: [{
        id: 'binding-001', track_id: 'translation',
        main_segment_ids: ['main-001'], extension_segment_ids: ['translation-001'],
        start_offset_ms: 40, end_offset_ms: -40,
      }, {
        id: 'binding-002', track_id: 'translation',
        main_segment_ids: ['main-002'], extension_segment_ids: ['translation-002'],
        start_offset_ms: 40, end_offset_ms: -40,
      }],
    },
  };

  const project = helpers.importProject(legacy).project;
  const before = JSON.parse(JSON.stringify(project));
  const originalMain = helpers.getMainTrack(project);
  const originalExtension = helpers.getExtensionTrack(project);
  const originalMainCues = originalMain.segments;
  const originalExtensionCues = originalExtension.segments;
  const result = helpers.swapMainAndExtensionSubtitle(project, 'translation');
  assert.equal(result.swapped, true);
  assert.equal(result.mappedColorCount, 0);
  assert.equal(helpers.getMainTrack(project), originalExtension);
  assert.equal(helpers.getExtensionTrack(project), originalMain);
  assert.equal(originalMain.segments, originalMainCues);
  assert.equal(originalExtension.segments, originalExtensionCues);
  assert.equal(helpers.getMainTrack(project).segments[0].text, '中文');
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.getMainTrack(project).segments[0].items)), [
    { start: 40, end: 960, text: '中文' },
  ]);
  assert.equal(helpers.getExtensionTrack(project).segments[0].text, 'English');
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.getExtensionTrack(project).segments[0].items)), [
    { start: 0, end: 1000, text: 'English' },
  ]);
  // Each cue retains its own attributes when its track changes roles. An
  // uncoloured translation is not overwritten with the other track's colour.
  assert.equal(originalMain.segments[0].color_group_id, 'color-main-1');
  assert.equal(originalMain.segments[1].color_group_id, 'color-main-1');
  assert.equal(Object.hasOwn(originalExtension.segments[0], 'color_group_id'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(project.subtitle_groups)), before.subtitle_groups);
  assert.equal(helpers.getMainTrack(project).split_mode, 'continuous');
  assert.equal(helpers.getExtensionTrack(project).split_mode_override, 'word');
  assert.deepEqual(JSON.parse(JSON.stringify(project.bindings[0].source)), { track_id: 'translation', segment_id: 'translation-001' });
  assert.deepEqual(JSON.parse(JSON.stringify(project.bindings[0].target)), { track_id: 'main', segment_id: 'main-001' });
  assert.equal(project.bindings[0].start_offset_ms, -40);
  assert.equal(project.bindings[0].end_offset_ms, 40);

  const secondResult = helpers.swapMainAndExtensionSubtitle(project);
  assert.equal(secondResult.swapped, true);
  assert.equal(helpers.getMainTrack(project), originalMain);
  assert.deepEqual(JSON.parse(JSON.stringify(project)), before);
});


test('matches extension cues within the 300ms tolerance and reports unmatched cues', () => {
  const result = helpers.matchSubtitleSegments(
    [
      { start: 0, end: 1000 },
      { start: 1100, end: 2100 },
    ],
    [
      { start: 250, end: 900 },
      { start: 1120, end: 2080 },
      { start: 2500, end: 3000 },
    ],
    300,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(result.matches)), [
    { mainIndex: 1, extensionIndex: 1, startDiff: 20, endDiff: 20, cost: 40 },
    { mainIndex: 0, extensionIndex: 0, startDiff: 250, endDiff: 100, cost: 350 },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(result.unmatchedExtension)), [2]);
  assert.deepEqual(JSON.parse(JSON.stringify(result.unmatchedMain)), []);
  assert.equal(result.tolerance_ms, 300);
});


test('uses character boundaries for continuous text and protects words for word text', () => {
  helpers.setSplitTrimSymbols([]);
  try {
  assert.ok(helpers.splitSubtitleText('这是一句字幕', 3, 'continuous'));
  assert.equal(helpers.splitSubtitleText('split a word', 9, 'word'), null);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.subtitleSplitOffsets('A B', 'continuous'))), [2]);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.subtitleSplitOffsets('A  B', 'continuous'))), [3]);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.subtitleSplitOffsets('你好，世界。', 'continuous'))), [1, 2, 3, 4, 5]);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.splitSubtitleText('你好，世界。', 5, 'continuous'))), { left: '你好，世界', right: '。', offset: 5 });
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.subtitleSplitOffsets('A B', 'word'))), [2]);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.subtitleSplitOffsets('split a, sentence', 'word'))), [6, 9]);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.subtitleSplitOffsets('the story—you', 'word'))), [4, 9, 10]);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.splitSubtitleText('the story—you', 9, 'word'))), {
    left: 'the story', right: '—you', offset: 9,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.splitSubtitleText('the story—you', 10, 'word'))), {
    left: 'the story—', right: 'you', offset: 10,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.subtitleSplitOffsets('quickly.And', 'word'))), [8]);
  assert.equal(helpers.splitSubtitleText('quickly.And', 7, 'word'), null);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.splitSubtitleText('quickly.And', 8, 'word'))), {
    left: 'quickly.', right: 'And', offset: 8,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.subtitleSplitOffsets('3.14', 'word'))), []);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.subtitleSplitOffsets('U.S.', 'word'))), []);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.subtitleSplitOffsets("don't", 'word'))), []);
  const parts = helpers.splitSubtitleText('split a, sentence', 6, 'word');
  assert.deepEqual(JSON.parse(JSON.stringify(parts)), {
    left: 'split', right: 'a, sentence', offset: 6,
  });
  } finally {
    helpers.setSplitTrimSymbols([...helpers.DEFAULT_SPLIT_TRIM_SYMBOLS]);
  }
});


test('trims configured punctuation at a linked split point by default', () => {
  const parts = helpers.cleanSplitTextParts('这是一句。它是这样', 4);
  assert.deepEqual(JSON.parse(JSON.stringify(parts)), {
    left: '这是一句', right: '它是这样', offset: 4,
  });
});

test('word connector boundary retains configured punctuation under the existing split contract', () => {
  try {
    helpers.setSplitTrimSymbols([...helpers.DEFAULT_SPLIT_TRIM_SYMBOLS]);
    assert.deepEqual(JSON.parse(JSON.stringify(helpers.splitSubtitleText('hello,world', 5, 'word'))),
      { left: 'hello', right: ',world', offset: 5 });
    assert.deepEqual(JSON.parse(JSON.stringify(helpers.splitSubtitleText('hello,world', 6, 'word'))),
      { left: 'hello,', right: 'world', offset: 6 });
    assert.deepEqual(JSON.parse(JSON.stringify(helpers.splitSubtitleText('hello?world', 6, 'word'))),
      { left: 'hello?', right: 'world', offset: 6 });
    helpers.setSplitTrimSymbols(['-']);
    assert.deepEqual(JSON.parse(JSON.stringify(helpers.splitSubtitleText('hello-world', 6, 'word'))),
      { left: 'hello-', right: 'world', offset: 6 });
    helpers.setSplitTrimSymbols([]);
    assert.deepEqual(JSON.parse(JSON.stringify(helpers.splitSubtitleText('hello,world', 6, 'word'))),
      { left: 'hello,', right: 'world', offset: 6 });
  } finally {
    helpers.setSplitTrimSymbols([...helpers.DEFAULT_SPLIT_TRIM_SYMBOLS]);
  }
});


test('builds bindings with offsets and aligns bound/unbound dual display rows', () => {
  const main = [
    { id: 'm1', start: 0, end: 1000 },
    { id: 'm2', start: 2000, end: 3000 },
  ];
  const extension = [
    { id: 'e1', start: 50, end: 950 },
    { id: 'e2', start: 1300, end: 1800 },
  ];
  const binding = helpers.buildSubtitleBinding(main[0], extension[0], 'translation', null, 'main');
  assert.equal(binding.start_offset_ms, 50);
  assert.equal(binding.end_offset_ms, -50);
  assert.deepEqual(JSON.parse(JSON.stringify(
    helpers.buildMultiDisplayRows(main, extension, [binding]),
  )), [
    { mainIndex: 0, extensionIndex: 0 },
    { mainIndex: 1, extensionIndex: null },
    { mainIndex: null, extensionIndex: 1 },
  ]);
});

test('alignItemsToText keeps order-preserving optimal alignment for rewritten words', () => {
  // 真实案例 A（main-182-b-b）：「傲」被人工改写成「Alt(noir)」后，
  // 贪心 indexOf 会让重复词互相抢位；最优对齐应让傲(1)让位、其余归位。
  const text = '这Alt(noir)骨燕的傲骨要被践踏到什么程度';
  const items = ['这', '傲', '骨', '燕', '的', '傲', '骨', '要被', '践踏', '到什么', '程', '度']
    .map((t) => ({ text: t }));
  assert.deepEqual(JSON.parse(JSON.stringify(
    helpers.alignItemsToText(text, items).map((record) => (record ? record.textStart : null)),
  )), [0, null, 10, 11, 12, 13, 14, 15, 17, 19, 22, 23]);
});

test('alignItemsToText aligns fully matchable items leftmost like the old greedy path', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(
    helpers.alignItemsToText('模型训练完成', [{ text: '模型' }, { text: '训练' }, { text: '完成' }])
      .map((record) => record.textStart),
  )), [0, 2, 4]);
  // item 不含词间空格、原文带空格的常见工程格式
  assert.deepEqual(JSON.parse(JSON.stringify(
    helpers.alignItemsToText('模型 训练 完成', [{ text: '模型' }, { text: '训练' }, { text: '完成' }])
      .map((record) => record.textStart),
  )), [0, 3, 6]);
});

test('alignItemsToText can anchor an ordered timed suffix from the end', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(
    helpers.alignItemsToText('甲乙甲乙', [{ text: '甲' }, { text: '乙' }], { fromEnd: true })
      .map((record) => [record.textStart, record.textEnd]),
  )), [[2, 3], [3, 4]]);
  assert.deepEqual(JSON.parse(JSON.stringify(
    helpers.alignItemsToText('ABCDEF', [{ text: 'D' }, { text: 'E' }, { text: 'F' }], { fromEnd: true })
      .map((record) => [record.textStart, record.textEnd]),
  )), [[3, 4], [4, 5], [5, 6]]);
});

test('right-aligned multi-character words preserve original items and Unicode offsets', () => {
  for (const [text, items, expected] of [
    ['上海上海前进', [{ text: '上海', start: 2000 }, { text: '前进', start: 3000 }], [[2, 4], [4, 6]]],
    ['前🙂A前🙂A', [{ text: '🙂A', start: 2000 }], [[5, 8]]],
  ]) {
    const original = JSON.stringify(items);
    const records = helpers.alignItemsToText(text, items, { fromEnd: true });
    assert.deepEqual(JSON.parse(JSON.stringify(records.map(record => [record.textStart, record.textEnd]))), expected);
    records.forEach((record, index) => {
      assert.equal(record.item, items[index]);
      assert.equal(record.itemText, items[index].text);
      assert.equal(text.slice(record.textStart, record.textEnd), items[index].text);
    });
    assert.equal(JSON.stringify(items), original);
  }
});

test('alignItemsToText drops the extra item when occurrences run out', () => {
  // 只有 2 处「A」：前两个对齐 1、3，最后一个为 null（丢尾不丢首）。
  assert.deepEqual(JSON.parse(JSON.stringify(
    helpers.alignItemsToText('xAyA', [{ text: 'A' }, { text: 'A' }, { text: 'A' }])
      .map((record) => (record ? record.textStart : null)),
  )), [1, 3, null]);
});

test('alignItemsToText skips empty-text items without consuming positions', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(
    helpers.alignItemsToText('甲乙', [{ text: '甲' }, { text: '' }, { text: '乙' }])
      .map((record) => (record ? record.textStart : null)),
  )), [0, null, 1]);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.alignItemsToText('', []))), []);
});

test('placeUnalignedSplitItems assigns by time and keeps items in start order', () => {
  const left = [{ text: '甲', start: 100, end: 200 }];
  const right = [{ text: '戊', start: 800, end: 900 }];
  const unaligned = [
    { text: '丁', start: 700, end: 800 }, // 完全在切点右侧，且要插到「戊」之前
    { text: '乙', start: 200, end: 300 }, // 完全在切点左侧
    { text: '丙', start: 450, end: 550 }, // 跨切点：两侧等距，归右
    { text: '坏', start: 900, end: 900 }, // 零长区间：忽略
  ];
  const placed = helpers.placeUnalignedSplitItems(left, right, unaligned, 500);
  assert.deepEqual(JSON.parse(JSON.stringify(placed.leftItems.map((item) => item.text))), ['甲', '乙']);
  assert.deepEqual(JSON.parse(JSON.stringify(placed.rightItems.map((item) => item.text))), ['丙', '丁', '戊']);
});

test('splitAlignmentDriftMs treats bracketed cuts as zero and measures nearest edge', () => {
  // 下刀落在左右词边界的静音空隙内：空隙再宽也算贴合
  assert.equal(helpers.splitAlignmentDriftMs(100, 900, 500), 0);
  assert.equal(helpers.splitAlignmentDriftMs(100, 200, 100), 0);
  // 切分边界整体偏离下刀：取到最近边界的距离
  assert.equal(helpers.splitAlignmentDriftMs(300, 300, 100), 200);
  assert.equal(helpers.splitAlignmentDriftMs(100, 100, 400), 300);
  // 缺下刀时间或缺边界时无从衡量
  assert.equal(helpers.splitAlignmentDriftMs(100, 200, null), null);
  assert.equal(helpers.splitAlignmentDriftMs(null, null, 400), null);
});

test('placeUnalignedSplitItems extends side bounds to wrap unaligned words', () => {
  // A2 复现：右段文本 Alt(noir) 的发音是失配词「傲」（846000–846200），
  // 右段起点必须前移到它的 start，而不是让词先于段起点、保存时被时间码
  // 兜底二次改写。
  const left = [{ text: '你了', start: 845360, end: 845720 }];
  const right = [
    { text: '骨', start: 846200, end: 846400 },
    { text: '燕', start: 846400, end: 846720 },
  ];
  const placed = helpers.placeUnalignedSplitItems(
    left,
    right,
    [{ text: '傲', start: 846000, end: 846200 }],
    845720,
    { leftEndMs: 845720, rightStartMs: 846200 },
  );
  assert.deepEqual(JSON.parse(JSON.stringify(placed.bounds)), { leftEndMs: 845720, rightStartMs: 846000 });
  assert.deepEqual(JSON.parse(JSON.stringify(placed.leftItems.map((item) => item.text))), ['你了']);
  assert.deepEqual(JSON.parse(JSON.stringify(placed.rightItems.map((item) => [item.text, item.start, item.end]))), [
    ['傲', 846000, 846200],
    ['骨', 846200, 846400],
    ['燕', 846400, 846720],
  ]);
});

test('placeUnalignedSplitItems resets bounds and clips pathological unaligned words', () => {
  // 病态失配词把扩展后的两侧拉爆时：回退原边界，词按原边界钳制。
  const pathological = helpers.placeUnalignedSplitItems(
    [{ text: '甲', start: 100, end: 400 }],
    [{ text: '乙', start: 500, end: 600 }],
    [{ text: '坏', start: 50, end: 600 }],
    450,
    { leftEndMs: 400, rightStartMs: 500 },
  );
  assert.deepEqual(JSON.parse(JSON.stringify(pathological.bounds)), { leftEndMs: 400, rightStartMs: 500 });
  assert.deepEqual(JSON.parse(JSON.stringify(pathological.leftItems.map((item) => item.text))), ['甲']);
  assert.deepEqual(JSON.parse(JSON.stringify(pathological.rightItems.map((item) => item.text))), ['乙', '坏']);
  assert.deepEqual(JSON.parse(JSON.stringify(
    pathological.rightItems.find((item) => item.text === '坏'),
  )), { text: '坏', start: 500, end: 600 });
});

test('placeUnalignedSplitItems honors explicit side and strips the helper field', () => {
  // 刀点左侧替换词（问题1）：显式 side 压过时间比较（否则傲会被分到右段）。
  const placed = helpers.placeUnalignedSplitItems(
    [{ text: '甲', start: 0, end: 1000 }],
    [{ text: '乙', start: 2200, end: 3000 }],
    [{ text: '傲', start: 1000, end: 2000, side: 'left' }],
    1000,
    { leftEndMs: 1000, rightStartMs: 2200 },
  );
  assert.deepEqual(JSON.parse(JSON.stringify(placed.bounds)), { leftEndMs: 2000, rightStartMs: 2200 });
  assert.deepEqual(JSON.parse(JSON.stringify(placed.leftItems.map((item) => [item.text, item.start, item.end]))), [
    ['甲', 0, 1000],
    ['傲', 1000, 2000],
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(placed.rightItems.map((item) => item.text))), ['乙']);
  // side 只参与决策，不残留在结果 item 上。
  for (const item of [...placed.leftItems, ...placed.rightItems]) {
    assert.equal(item.side, undefined);
  }
});

test('alignItemsToText handles pathological repeated tokens with bounded work', () => {
  // 重复单字 × 高频出现曾是近似立方的最坏情况；单调 + 二分后应瞬时完成
  // 且保持完整的左most对齐。
  const length = 400;
  const text = '甲'.repeat(length);
  const items = Array.from({ length }, () => ({ text: '甲' }));
  const aligned = helpers.alignItemsToText(text, items).map((record) => record?.textStart);
  assert.deepEqual(JSON.parse(JSON.stringify(aligned)), Array.from({ length }, (_, index) => index));
});

test('alignItemsToText bails out to no alignment on absurd inputs', () => {
  // 2600 词 × 2602 坐标超过 2_000_000 守卫：放弃对齐返回全 null（等长），
  // 拆分随后走失配词的时间/词序回退，而不是冻结编辑器。
  const length = 2600;
  const text = '甲'.repeat(length);
  const items = Array.from({ length }, () => ({ text: '甲' }));
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.alignItemsToText(text, items))),
    JSON.parse(JSON.stringify(new Array(length).fill(null))),
  );
});


test('combines bilingual SRT at actual boundaries without losing unmatched or multiline text', () => {
  const main = [{ start: 100, end: 500, text: '主一' }, { start: 500, end: 900, text: '主二' }];
  const secondary = [{ start: 200, end: 700, text: 'Secondary\r\nline' },
    { start: 1000, end: 1100, text: 'unmatched' },
    { start: 0, end: 1200, text: 'disabled', disabled: true },
    { start: 'bad', end: 1200, text: 'invalid' }, { start: 900, end: 900, text: 'empty duration' }];
  const snapshot = JSON.stringify([main, secondary]);
  assert.equal(helpers.buildBilingualSrtPayload(main, secondary), [
    '1', '100 --> 200', '主一', '',
    '2', '200 --> 500', '主一\nSecondary\nline', '',
    '3', '500 --> 700', '主二\nSecondary\nline', '',
    '4', '700 --> 900', '主二', '',
    '5', '1000 --> 1100', 'unmatched', '',
  ].join('\n'));
  assert.equal(JSON.stringify([main, secondary]), snapshot);
});

test('bilingual SRT preserves speaker color contexts and only extends the first main cue to zero', () => {
  const main = [{ start: 500, end: 1000, text: 'Main', color: { name: 'red' } },
    { start: 1500, end: 2000, text: 'Later', color_ref: { headIdx: 0, name: 'red' } }];
  const secondary = [{ start: 500, end: 1000, text: 'Translation', color: { name: 'blue' } },
    { start: 1500, end: 2000, text: 'Second', color_ref: { headIdx: 0, name: 'blue' } }];
  const result = helpers.buildBilingualSrtPayload(main, secondary, {
    alignFirstStart: true, speakerLabelsEnabled: true,
    speakerLabels: { red: 'A', blue: 'B' }, speakerLabelSeparator: '：',
  });
  assert.equal(result, [
    '1', '0 --> 500', 'A：Main', '',
    '2', '500 --> 1000', 'A：Main\nB：Translation', '',
    '3', '1500 --> 2000', 'A：Later\nB：Second', '',
  ].join('\n'));
  assert.equal(helpers.buildBilingualSrtPayload([], []), '');
});

test('wrap chars presets insert at both ends and skip already wrapped text', () => {
  assert.deepEqual(
    Array.from(helpers.WRAP_CHAR_PRESETS, (preset) => ({ ...preset })),
    [
      { id: 'emphasis', label: '强调', left: '**', right: '**', ass: true },
      { id: 'large', label: '放大', left: '++', right: '++', ass: true },
      { id: 'comment', label: '弱化', left: '%%', right: '%%', ass: true },
      { id: 'small', label: '缩小', left: '--', right: '--', ass: true },
      { id: 'italic', label: '斜体', left: '//', right: '//', ass: true },
      { id: 'strike', label: '删除线', left: '~~', right: '~~', ass: true },
      { id: 'underline', label: '下划线', left: '__', right: '__', ass: true },
      { id: 'fade', label: '淡出淡入', left: '>>', right: '<<', ass: true, sentenceLevel: true },
      { id: 'shake', label: '原地震动', left: '!!', right: '!!', ass: true, sentenceLevel: true },
      { id: 'pop', label: '放大出现', left: '{{', right: '}}', ass: true, sentenceLevel: true },
      { id: 'note', label: '音符', left: '♪', right: '♪' },
      { id: 'music', label: '双音符', left: '♬', right: '♬' },
      { id: 'bracket', label: '中括号', left: '[', right: ']' },
    ],
  );
  assert.deepEqual({ ...helpers.wrapCharsAroundText('你好', '**', '**') },
    { changed: true, skipped: false, text: '**你好**' });
  // 同一对双符号不重复包裹。
  assert.deepEqual({ ...helpers.wrapCharsAroundText('**你好**', '**', '**') },
    { changed: false, skipped: true, text: '**你好**' });
  assert.deepEqual({ ...helpers.wrapCharsAroundText('你好', '>>', '<<') },
    { changed: true, skipped: false, text: '>>你好<<' });
  // 音符是纯装饰字符，也不重复堆叠。
  assert.deepEqual({ ...helpers.wrapCharsAroundText('♪你好♪', '♪', '♪') },
    { changed: false, skipped: true, text: '♪你好♪' });
  assert.deepEqual({ ...helpers.wrapCharsAroundText('', '**', '**') },
    { changed: false, skipped: false, text: '' });
  assert.deepEqual({ ...helpers.wrapCharsAroundText('文', '', '') },
    { changed: false, skipped: false, text: '文' });
  assert.equal(helpers.isTextWrappedBy('**文**', '**', '**'), true);
  assert.equal(helpers.isTextWrappedBy('**文**', '>>', '<<'), false);
});

test('wrapping honors single-symbol rules and completes existing fade ends without duplication', () => {
  const cases = [
    ['>文字<', '++', '++', 'both', '>++文字++<'],
    ['>文字', '//', '//', 'both', '>//文字//'],
    ['文字<', '[', ']', 'both', '[文字]<'],
    ['>文字<', '++', '++', 'double', '++>文字<++'],
    ['>文字<', '++', '++', 'none', '++>文字<++'],
    ['>>文字', '>>', '<<', 'both', '>>文字<<'],
    ['文字<<', '>>', '<<', 'double', '>>文字<<'],
    ['>文字', '>>', '<<', 'both', '>文字<<'],
    ['文字<', '>>', '<<', 'both', '>>文字<'],
    ['!!>文字<!!', '++', '++', 'both', '!!>++文字++<!!'],
    ['>> hello <<', '++', '++', 'both', '>>++ hello ++<<'],
  ];
  for (const [before, left, right, rule, after] of cases) {
    assert.equal(helpers.wrapCharsAroundText(before, left, right, rule).text, after);
    const options = { addWrapChars: true, wrapLeft: left, wrapRight: right,
      assSpecialSymbolRule: rule, skipWrapped: true };
    assert.equal(helpers.applyTextProcessing(before, options), after);
    assert.equal(helpers.applyTextProcessing(before, { ...options, wrapPairs: [{ left, right }] }), after);
    assert.equal(helpers.buildTextProcessingPreview([{ text: before }], [0], options).rows[0].after, after);
  }
  assert.deepEqual({ ...helpers.wrapCharsAroundText('>文字<', '>>', '<<', 'both') },
    { changed: false, skipped: true, text: '>文字<' });
  assert.equal(helpers.wrapCharsAroundText('>文字<', '++', '').text, '>++文字<');
});

test('sentence-level wrap pairs stay outermost while inline presets nest inside', () => {
  const wrap = (text, left, right) => helpers.wrapCharsAroundText(text, left, right).text;
  // 句级预设（淡出淡入 / 原地震动）恒包裹在现有全部符号最外层，否则整句样式失效。
  assert.equal(wrap('**你好**', '>>', '<<'), '>>**你好**<<');
  assert.equal(wrap('++--你好--++', '!!', '!!'), '!!++--你好--++!!');
  assert.equal(wrap('!!你好!!', '>>', '<<'), '>>!!你好!!<<');
  // 行内预设插在句级符号之内；多层句级时插在最内层句级符号之内。
  assert.equal(wrap('>>你好<<', '**', '**'), '>>**你好**<<');
  assert.equal(wrap('>>!!你好!!<<', '**', '**'), '>>!!**你好**!!<<');
  // 无句级时行内维持现行行为：包在已有行内符号之内。
  assert.equal(wrap('++你好++', '**', '**'), '++**你好**++');
  // 后应用的句级包在已有句级之外（最新最外）；同一句级对不重复包裹。
  assert.equal(wrap('>>你好<<', '!!', '!!'), '!!>>你好<<!!');
  assert.deepEqual({ ...helpers.wrapCharsAroundText('>>你好<<', '>>', '<<') },
    { changed: false, skipped: true, text: '>>你好<<' });
  assert.deepEqual({ ...helpers.wrapCharsAroundText('>>!!你好!!<<', '!!', '!!') },
    { changed: false, skipped: true, text: '>>!!你好!!<<' });
  // 孤儿符号不成对、不算句级壳：字面原样保留，新句级对照常包在外层。
  assert.equal(wrap('你好!!', '!!', '!!'), '!!你好!!!!');
});

test('applying every wrap preset in click order keeps text intact and sentence pairs outermost', () => {
  // 维护者截图场景：多选逐个叠加全部预设（旧实现按点击顺序向内包裹，句级
  // 符号埋在中间失效）。新规则下句级对必须始终位于最外层。
  const clickOrder = ['bracket', 'strike', 'underline', 'small', 'large', 'emphasis', 'fade', 'shake'];
  const allPairs = Array.from(helpers.WRAP_CHAR_PRESETS, (preset) => [preset.left, preset.right]);
  const stripAll = (text) => {
    let current = text;
    for (let changed = true; changed;) {
      changed = false;
      for (const [left, right] of allPairs) {
        while (current.length > left.length + right.length && helpers.isTextWrappedBy(current, left, right)) {
          current = current.slice(left.length, current.length - right.length);
          changed = true;
        }
      }
    }
    return current;
  };
  let text = '文';
  for (const id of clickOrder) {
    const preset = helpers.WRAP_CHAR_PRESETS.find((item) => item.id === id);
    const result = helpers.wrapCharsAroundText(text, preset.left, preset.right);
    assert.equal(result.skipped, false, id);
    text = result.text;
    // 守恒：除新增符号对外，原文不变。
    assert.equal(stripAll(text), '文', id);
  }
  assert.equal(text, '!!>>~~__--++**[文]**++--__~~<<!!');
});

test('wrap chars menu copy has English translations', () => {
  for (const preset of helpers.WRAP_CHAR_PRESETS) {
    assert.notEqual(i18n.translateText(preset.label, 'en'), preset.label, preset.label);
  }
  const keys = [
    '左右添加字符', '左右添加字符预设', '自定义左右字符', '左侧字符', '右侧字符', '插入',
    '左右添加字符（插入到字幕两端）',
    'ASS 特殊文本样式', '普通字符', '整句', '♪音符♪', '♬双音符♬', '[中括号]',
    '左侧添加', '右侧添加', '输入左侧字符', '输入右侧字符', '自定义左右添加字符',
    '数字转换', '将明确的中文数字转写为数字，前后留空格',
    '在选中字幕文本两端原样插入字符；不做样式转换，也不受「单双符号」规则影响。',
    '选中字幕已包裹相同符号，未重复添加', '没有可添加字符的字幕',
    '请至少输入一侧字符', '请先选择要处理的字幕',
  ];
  for (const key of keys) assert.notEqual(i18n.translateText(key, 'en'), key, key);
  assert.equal(i18n.translateText('已为 3 条字幕添加字符', 'en'), 'Added characters to 3 subtitles');
  assert.equal(
    i18n.translateText('已为 3 条字幕添加字符；1 条已包裹相同符号，已跳过', 'en'),
    'Added characters to 3 subtitles; skipped 1 already wrapped with the same characters',
  );
});

test('ASS special symbol rules apply to all five formats across preview runs and exports', () => {
  assert.equal(helpers.normalizeEditorSettings().assSpecialSymbolRule, 'both');
  assert.equal(helpers.normalizeEditorSettings({ assSpecialSymbolRule: 'invalid' }).assSpecialSymbolRule, 'both');
  // 旧工程里的 'single' 迁移为 'both'（单双符号规则已收敛为三值）。
  assert.equal(helpers.normalizeEditorSettings({ assSpecialSymbolRule: 'single' }).assSpecialSymbolRule, 'both');
  const single = '*强调* _下划线_ ~删除~ -缩小- +放大+';
  const double = '**强调** __下划线__ ~~删除~~ --缩小-- ++放大++';
  const text = `${single} / ${double}`;
  for (const rule of ['none', 'double', 'both']) {
    const settings = helpers.normalizeEditorSettings({ assSpecialSymbolRule: rule });
    assert.equal(helpers.normalizeEditorSettings(settings).assSpecialSymbolRule, rule);
    const runs = Array.from(helpers.assInlineStyleRuns(text, settings.assEmphasisSyntax, settings));
    const result = runs.map(run => run.text).join('');
    const clean = '强调 下划线 删除 缩小 放大';
    assert.equal(result, `${rule === 'both' ? clean : single} / ${['double', 'both'].includes(rule) ? clean : double}`);
    const cues = [{ start: 0, end: 1000, text }];
    const ass = helpers.buildAssPayload(cues, { ...settings,
      assProfile: { id: 'ass', styleId: 'ass', animations: {} }, assStyle: { id: 'ass' },
      assExtensionStyle: { id: 'ass-extension' }, extensionSegments: cues, overlaySegments: cues });
    const events = ass.split('\n').filter(line => line.startsWith('Dialogue:'));
    assert.equal(events.length, 3);
    events.forEach(line => {
      if (rule === 'none') assert.ok(line.replace(/\\N/g, '').includes(text));
      else {
        assert.match(line, /\\s1/);
        assert.match(line, /\\u1/);
        if (rule === 'double') assert.ok(line.replace(/\\N/g, '').includes(single));
      }
    });
  }
  const off = helpers.normalizeEditorSettings({ assSpecialSymbolRule: 'both', assStrikeEnabled: false });
  assert.ok(helpers.assInlineStyleRuns(text, 'both', off).map(run => run.text).join('').includes('~~删除~~'));
});


test('parseLrcSegments derives gapless timings from successive timestamps', () => {
  const segments = JSON.parse(JSON.stringify(helpers.parseLrcSegments([
    '[ti:Demo]',
    '[00:10.00]First line',
    '[00:15.500]Second line',
    '[01:02]Third line',
  ].join('\n'))));
  // 每句持续到下一时间戳；最后一句没有后续时间戳时兜底 5s。
  assert.deepEqual(segments, [
    { start: 10000, end: 15500, text: 'First line' },
    { start: 15500, end: 62000, text: 'Second line' },
    { start: 62000, end: 67000, text: 'Third line' },
  ]);
});

test('parseLrcSegments expands multi-timestamp lines and sorts out-of-order cues', () => {
  const segments = JSON.parse(JSON.stringify(helpers.parseLrcSegments([
    '[00:20.00]Chorus',
    '[00:10.00][00:40.00]Verse',
  ].join('\n'))));
  assert.deepEqual(segments.map((segment) => [segment.start, segment.end]), [
    [10000, 20000],
    [20000, 40000],
    [40000, 45000],
  ]);
  assert.deepEqual(segments.map((segment) => segment.text), ['Verse', 'Chorus', 'Verse']);
});

test('parseLrcSegments applies the offset tag, strips enhanced word tags and keeps boundaries', () => {
  const segments = JSON.parse(JSON.stringify(helpers.parseLrcSegments([
    '[offset:+2500]',
    '[ar:Artist][al:Album]',
    '[00:10.00]<00:10.00>Enhanced <00:12.00>words',
    '[00:12.00]',
    '[00:15.00]After the gap marker',
  ].join('\n'))));
  // 空文本时间戳只作为上一句的结束边界，不生成字幕；
  // offset 正值按主流播放器约定让歌词提前 2500ms。
  assert.deepEqual(segments, [
    { start: 7500, end: 9500, text: 'Enhanced words' },
    // 最后一句没有后续时间戳，按 5s 兜底。
    { start: 12500, end: 17500, text: 'After the gap marker' },
  ]);
});

test('parseLrcSegments merges duplicate timestamps and preserves bracketed lyric text', () => {
  const segments = JSON.parse(JSON.stringify(helpers.parseLrcSegments([
    '[00:10.00]Left [Chorus] part',
    '[00:10.00]Right part',
    '[01:00.000][01:00.0]Same stamp twice',
  ].join('\n'))));
  assert.deepEqual(segments, [
    { start: 10000, end: 60000, text: 'Left [Chorus] part\nRight part' },
    { start: 60000, end: 65000, text: 'Same stamp twice' },
  ]);
});

test('parseLrcSegments rejects files without any lyric cues', () => {
  assert.throws(() => helpers.parseLrcSegments('[ti:Only metadata]\n[ar:Someone]\n'), /没有可导入的歌词时间轴/);
  assert.throws(() => helpers.parseLrcSegments(''), /没有可导入的歌词时间轴/);
});

test('parseLrcSegments applies the offset tag globally regardless of its position', () => {
  // offset 是整文件级标签；写在部分歌词行之后也要作用到之前的所有时间戳。
  const segments = JSON.parse(JSON.stringify(helpers.parseLrcSegments([
    '[00:10.00]Early line',
    '[offset:+1000]',
    '[00:20.00]Late line',
  ].join('\n'))));
  assert.deepEqual(segments, [
    { start: 9000, end: 19000, text: 'Early line' },
    { start: 19000, end: 24000, text: 'Late line' },
  ]);
});

test('sentence fade markers respect disabled and migrated symbol rules', () => {
  assert.deepEqual({ ...helpers.parseSentenceFadeMarkers('>>原文<<', 'none') },
    { text: '>>原文<<', fadeIn: false, fadeOut: false });
  assert.equal(helpers.parseSentenceFadeMarkers('>原文<', 'single').text, '原文');
});

test('explicit zero-duration sentence fade suppresses global fades', () => {
  const profile = { animations: { fad: { enabled: true, inMs: 0, outMs: 500 } } };
  const sentence = helpers.assSentenceAnimationTags('>>原文', profile, 'both');
  assert.equal(helpers.assAnimationOverrideTags(profile, { fad: sentence.fad }), '\\fad(0,0)');
  assert.equal(helpers.assPreviewAnimationState(profile, 950, 1000, { fad: sentence.fad }).opacity, 1);
});

test('SRT and bilingual SRT strip the active single-symbol fade syntax', () => {
  for (const build of [
    () => helpers.buildSrtPayload([{ start: 0, end: 1000, text: '>原文<' }], { assSpecialSymbolRule: 'both' }),
    () => helpers.buildBilingualSrtPayload([{ start: 0, end: 1000, text: '>原文<' }], [], { assSpecialSymbolRule: 'both' }),
  ]) assert.ok(build().includes('\n原文\n'));
  assert.ok(helpers.buildSrtPayload([{ start: 0, end: 1000, text: '>>原文<<' }],
    { assSpecialSymbolRule: 'none' }).includes('>>原文<<'));
});


test('bilingual SRT parses fade syntax once and preserves disabled literal markers', () => {
  const cues = [{ start: 0, end: 1000, text: '>>原文<<' }];
  assert.ok(helpers.buildBilingualSrtPayload(cues, [], { assSpecialSymbolRule: 'none' }).includes('>>原文<<'));
  assert.ok(helpers.buildBilingualSrtPayload([{ ...cues[0], text: '>>>>原文<<<<' }], [],
    { assSpecialSymbolRule: 'double' }).includes('>>原文<<'));
});

test('wrap preset tooltips translate their literal characters', () => {
  for (const preset of helpers.WRAP_CHAR_PRESETS) {
    assert.equal(i18n.translateText(`在字幕两端插入 ${preset.left} 和 ${preset.right}`, 'en'),
      `Insert ${preset.left} and ${preset.right} at the subtitle ends`);
  }
});


test('AI cleanup export projection respects active ownership, restoration and punctuation', () => {
  const source = [{ id: 's1', start: 0, end: 600, text: '介绍，方法。', items: [{ text: '介绍', start: 0, end: 200 }, { text: '方法', start: 200, end: 600 }] }];
  const original = JSON.stringify(source);
  const range = { start: 0, end: 200, cleanup_scope: { segment_id: 's1', item_start: 0, item_end: 1, text: '介绍' } };
  const gapRemove = { gaps: [{ ...range, removed: true }], provenance: { sources: { ai_cleanup: [range] } } };
  const cleaned = helpers.buildAiCleanupSegments(source, gapRemove);
  assert.equal(cleaned[0].text, '，方法。');
  assert.equal(cleaned[0].items.length, 1);
  assert.equal(JSON.stringify(source), original);
  gapRemove.gaps[0].removed = false;
  assert.equal(helpers.buildAiCleanupSegments(source, gapRemove)[0].text, '介绍，方法。');
  gapRemove.gaps[0].removed = true;
  gapRemove.provenance.sources = { audio_gate: [range] };
  assert.equal(helpers.buildAiCleanupSegments(source, gapRemove)[0].text, '介绍，方法。');
  gapRemove.provenance.sources = { ai_cleanup: [{ start: 0, end: 200 }] };
  assert.equal(helpers.buildAiCleanupSegments(source, gapRemove)[0].text, '介绍，方法。');
});

test('Canvas emoji hint replaces VS16 only on simple clusters without rewriting complex emoji', () => {
  assert.equal(helpers.assCanvasPreviewText('❤️ ☀ 😀 🤔'), '❤︎ ☀︎ 😀︎ 🤔︎');
  for (const text of ['123 #* 中文，。', '❤︎', '👩‍👩‍👧‍👧', '👍🏽', '🇨🇳', '1️⃣', '🏳️‍🌈']) {
    assert.equal(helpers.assCanvasPreviewText(text), text);
  }
  assert.ok(helpers.assManagedFontText('( •̀ ω •́ )y 中文╬'));
  for (const text of ['مرحبا', 'कर्म', '𞤀𞤢', '𑀓𑀭', 'a\u200db']) assert.equal(helpers.assManagedFontText(text), false);
});

test('only removes the exact inserted merge separator and preserves authored whitespace and word times', () => {
  const parts = [
    { text: 'City lights ', items: [{ text: 'City lights ', start: 650, end: 1150, speaker: 1 }] },
    { text: ' after rain', items: [{ text: ' after rain', start: 1900, end: 2600, speaker: 1 }] },
  ];
  for (const separator of [' ', ' / ', '🌙']) {
    const joined = helpers.joinSegmentTextsMassFold(parts, separator, 'double');
    const correction = helpers.planInsertedMergeSeparator(parts, separator, 'double', joined);
    assert.equal(correction.separator, separator);
    assert.equal(correction.originalText, 'City lights ' + separator + ' after rain');
    assert.equal(correction.text, 'City lights  after rain');
    assert.deepEqual(JSON.parse(JSON.stringify(correction.items)), parts.flatMap(part => part.items));
  }
});

test('merge separator correction follows empty-join style folding and excludes ambiguous and non-pair joins', () => {
  const rule = 'double';
  const parts = [
    { text: '**City**', items: [{ text: '**City**', start: 650, end: 1150 }] },
    { text: '**lights**', items: [{ text: '**lights**', start: 1900, end: 2600 }] },
  ];
  const joined = helpers.joinSegmentTextsMassFold(parts, ' ', rule);
  const empty = helpers.joinSegmentTextsMassFold(parts, '', rule);
  const correction = helpers.planInsertedMergeSeparator(parts, ' ', rule, joined);
  assert.equal(joined.text, '**City lights**');
  assert.equal(correction.text, empty.text);
  assert.equal(correction.text, '**Citylights**');
  assert.deepEqual(correction.items, empty.items);
  assert.equal(helpers.planInsertedMergeSeparator(parts, '', rule, empty), null);
  const three = parts.concat({ text: 'later' });
  assert.equal(helpers.planInsertedMergeSeparator(three, ' ', rule, helpers.joinSegmentTextsMassFold(three, ' ', rule)), null);
  const inexact = { ...joined, text: joined.text.replace('City', 'Night') };
  assert.equal(helpers.planInsertedMergeSeparator(parts, ' ', rule, inexact), null);
  const edge = [parts[0], { text: '' }];
  assert.equal(helpers.planInsertedMergeSeparator(edge, ' ', rule, helpers.joinSegmentTextsMassFold(edge, ' ', rule)), null);
});

test('literal merge seams cannot turn into real ASS styles when a separator is removed', () => {
  const bold = text => helpers.assInlineStyleRuns(text, 'double', {assSpecialSymbolRule:'double'}).some(run=>run.emphasized);
  const underline = text => helpers.assInlineStyleRuns(text, 'both', {assSpecialSymbolRule:'both'}).some(run=>run.underlined);
  const cases = [
    ['Intro*', '*worth**', bold, false, true],
    ['>', '>Intro', text=>helpers.parseSentenceFadeMarkers(text,'double').fadeIn, false, true],
    ['{', '{Intro}}', text=>helpers.parseSentencePopMarkers(text,'double').pop, false, true],
    ['!', '!Intro!!', text=>helpers.parseSentenceShakeMarkers(text).shake, false, true],
    ['word', '_fancy_', underline, true, false],
  ];
  for (const [left,right,styled,oldStyle,newStyle] of cases) {
    const sources=[{text:left},{text:right}];
    for (const rule of ['none','double','both']) {
      const withSpace=helpers.joinSegmentTextsMassFold(sources,' ',rule);
      const withoutSpace=helpers.joinSegmentTextsMassFold(sources,'',rule);
      assert.equal(styled(withSpace.text),oldStyle,'Style with the actual system separator');
      assert.equal(styled(withoutSpace.text),newStyle,'Style if the raw separator were removed');
      assert.equal(helpers.planInsertedMergeSeparator(sources,' ',rule,withSpace),null);
    }
  }
});
