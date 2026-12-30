// 模块级 i18n 门面：消费方 import { MAWE_I18N }；initEditorI18n() 填充一次。
import './maw-ui-locale.js';
import zhCatalog from './locales/editor/zh.json' with { type: 'json' };
import enCatalog from './locales/editor/en.json' with { type: 'json' };
import hantCatalog from './locales/editor/zh-TW.json' with { type: 'json' };
import jaCatalog from './locales/editor/ja.json' with { type: 'json' };
import { AsrEditorUtils } from './editor-utils.js';

const catalogs = { zh: zhCatalog, en: enCatalog, 'zh-TW': hantCatalog, ja: jaCatalog };

export const editorMessage = (locale, id, ...slots) => {
  if (!Object.hasOwn(zhCatalog, id)) return id;
  const template = catalogs[locale]?.[id] ?? zhCatalog[id];
  return template.replace(/\{(\d+|mod|alt)\}/g, (token, key) => {
    if (key === 'mod') return AsrEditorUtils.modKeyLabel();
    if (key === 'alt') return AsrEditorUtils.altKeyLabel();
    return key < slots.length ? String(slots[key]) : token;
  });
};

export let MAWE_I18N;

export function initEditorI18n(startupStatus = 'ready') {
  const global = window;
  const STORAGE_KEY = 'mawe.language';
  const ZH = 'zh';
  const EN = 'en';
  const GENERATED_LANGUAGE = typeof __UI_LANGUAGE_JSON__ === 'undefined' ? null : __UI_LANGUAGE_JSON__;

  // New UI uses t(id, ...slots) or data-i18n. Only legacy messages need
  // source lookup. Never index project data.
  const sourceIds = new Map();
  // A redraw may provide the previous locale's already-localized text rather
  // than the source text. Reverse only unambiguous static UI, never captions.
  const renderedIds = new Map();
  for (const [id, source] of Object.entries(zhCatalog)) {
    if (!id.startsWith('ui.')) continue;
    sourceIds.set(source, id);
    for (const locale of [enCatalog, hantCatalog, jaCatalog]) {
      const value = locale[id];
      if (renderedIds.has(value) && renderedIds.get(value) !== id) renderedIds.set(value, null);
      else if (!renderedIds.has(value)) renderedIds.set(value, id);
    }
  }
  const localeApi = globalThis.MawUiLocale;
  const textOriginals = new WeakMap();
  const attributeOriginals = new WeakMap();
  // Project text must remain literal, including newly inserted editable nodes
  // and read-only previews. Translate their surrounding controls and labels.
  const PROJECT_TEXT_SELECTOR = [
    '.recent-project-name', '[data-ass-custom-name]',
    '.cue .text', '.multi-cue-column .text', '.waveform-cue-label',
    '.timed-text-edit-diff-part', '#timed-text-edit-search-mirror', '[data-word-project-content]', '[data-speaker-project-content]',
    '.multi-subtitle-split-char',
    '.multi-subtitle-split-preview-left', '.multi-subtitle-split-preview-right', '.waveform-drag-feedback-text',
    '.cue .sticker-slot .sname', '.cue .sticker-slot img', '#sticker-preview-name',
    '#text-timing-pointer', '#text-timing-history', '#text-timing-next-text',
  ].join(',');
  const SKIP_SELECTOR = [
    // Reference text includes the project name, but its title is a UI hint.
    '.cue .sticker-slot .sref', '#cue-panel-sticker .ref',
    // The tooltip copies data-title, which already distinguishes UI and project text.
    '.mawe-tooltip-text', '#language-toggle option',
    // Saved workspace names are user text; the built-in preset labels are UI.
    '#workspace-preset optgroup[data-saved-workspaces] option',
    PROJECT_TEXT_SELECTOR, '#cue-panel-text', '#overlay', '#sticker-overlay-layer',
    '#media-name', '#json-name', '#sticker-grid', '.hint-project-preview-value', '[data-marker-project-content]', '[data-ai-preview-content]', 'script', 'style'
  ].join(',');
  const ATTRIBUTE_SKIP_SELECTOR = [
    // .waveform-cue-block 的 title 是用户字幕原文，不能参与翻译
    PROJECT_TEXT_SELECTOR, '#overlay', '#sticker-overlay-layer', '.waveform-cue-block', '.waveform-word-block', '[data-marker-project-content]',
    '#media-name', '#json-name', '#sticker-grid', '[data-ai-preview-content]', 'script', 'style'
  ].join(',');


  function persistLanguage(nextLanguage) {
    try { global.localStorage?.setItem(STORAGE_KEY, nextLanguage); } catch (_) {}
  }

  function languageFromLaunchUrl() {
    try {
      const location = global.location;
      if (!location?.href) return null;
      const url = new URL(location.href);
      const requested = localeApi.normalizePreference(url.searchParams.get('lang'));
      if (!requested) return null;
      // The loading page reloads the original URL once its project is ready.
      // Consume the launch override only in that final document.
      if (startupStatus === 'loading') return requested;
      url.searchParams.delete('lang');
      if (global.history?.replaceState && /^https?:$/.test(url.protocol)) {
        global.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      }
      return requested;
    } catch (_) {
      return null;
    }
  }

  function readPreference() {
    const launched = languageFromLaunchUrl();
    let saved = null;
    try { saved = localeApi.normalizePreference(global.localStorage?.getItem(STORAGE_KEY)); } catch (_) {}
    // URL preference applies only to this launch. It does not replace a
    // browser user's explicit choice. Older generated files may carry a hint.
    if (saved && new URLSearchParams(global.location?.search || '').get('maw-webview') === '1') return saved;
    return launched || saved || localeApi.normalizePreference(GENERATED_LANGUAGE) || 'system';
  }
  let preference = readPreference();
  let language = localeApi.resolvePreference(preference, (global.navigator?.languages?.length ? global.navigator.languages : [global.navigator?.language]));
  // 导出文件名中的技术段（按当前语言映射；中文界面译出，英文界面原样）。
  // 颜色名也在此映射：中文界面导出的分色 SRT 用「_红色」而非「_red」；
  // 未标记颜色的默认组用「_默认」而非「_default」。
  const EXPORT_NAME_SEGMENTS = {
    'gap-removed': '去空隙', 'stickers': '表情包', 'default': '默认', 'subtitled': '烧录字幕', 'green-screen': '绿幕',
    'yellow': '黄色', 'green': '绿色', 'red': '红色', 'purple': '紫色', 'blue': '蓝色',
  };

  function exportTag(segment) {
    if (language !== ZH) return segment;
    return EXPORT_NAME_SEGMENTS[segment] || segment;
  }

  // 拆解 AI 提示的「主体（备注1；备注2）」结构：主体按 ；、 分段、备注按 ； 分段，
  // 每段各自走 translateText（数字段命中下方 presetRule）后用英文标点重组。
  function translateAiNoteGroup(body, lang) {
    const trimmed = String(body || '').trim();
    const paren = /^(.*?)(?:（([^（）]+)）)?$/.exec(trimmed);
    // paren[1] 可能是空串（body 只有一段备注、无主体），不能用 || 回退到整串。
    const core = (paren && paren[1] !== undefined ? paren[1] : trimmed).trim();
    const notes = paren && paren[2]
      ? ` (${paren[2].split('；').map((segment) => translateText(segment.trim(), lang)).filter(Boolean).join('; ')})`
      : '';
    const parts = core.split(/[；、]/)
      .map((segment) => translateText(segment.trim(), lang))
      .filter(Boolean);
    const joined = parts.join('; ');
    return joined ? `${joined}${notes}` : notes.trim();
  }

  // Only UI messages that explicitly use these placeholders get platform labels.
  function formatModifierLabels(text) {
    return text.replace(/\{(mod|alt)\}/g, (_, key) => key === 'mod'
      ? AsrEditorUtils.modKeyLabel()
      : AsrEditorUtils.altKeyLabel());
  }

  // Substitute only tokens in the template. Never reinterpret user-provided slots.
  function t(id, ...slots) {
    return editorMessage(language, id, ...slots);
  }

  // Legacy callers hand the UI a completed sentence. Match only known authored
  // sentence frames, using ordered literal spans (not backtracking wildcards).
  const frames = [...sourceIds].filter(([source]) => /\{0\}/.test(source) && !/\}\{/.test(source))
    .map(([source, id]) => ({ id, source, parts: source.split(/\{\d+\}/), order: [...source.matchAll(/\{(\d+)\}/g)].map(m => Number(m[1])) }))
    .sort((a, b) => b.source.length - a.source.length);
  function legacyFormatted(text, lang) {
    for (const {id, parts, order} of frames) {
      if (!text.startsWith(parts[0]) || !text.endsWith(parts.at(-1))) continue;
      let start = parts[0].length;
      const slots = [];
      let matches = true;
      for (let i=1; i<parts.length; i++) {
        const end = i === parts.length - 1 ? text.length - parts[i].length : text.indexOf(parts[i], start);
        if (end < start) { matches=false; break; }
        slots[order[i-1]] = text.slice(start, end);
        start = end + parts[i].length;
      }
      if (matches) return editorMessage(lang, id, ...slots);
    }
    return text;
  }

  function translateText(value, lang = language) {
    if (!Object.hasOwn(catalogs, lang)) lang = localeApi.resolvePreference(lang);
    const msg = (id, ...slots) => (catalogs[lang]?.[id] ?? enCatalog[id]).replace(/\{(\d+)\}/g, (all, n) => n < slots.length ? String(slots[n]) : all);
    const text = String(value ?? '');
    if (text === '旧工程需要另存为 v2，原文件将保留（{mod}+S）') {
      return formatModifierLabels(lang !== ZH ? msg('feedback.save.the.legacy.project.as.v2.to.preserve.the') : text);
    }
    const staticId = sourceIds.get(text) || renderedIds.get(text);
    if (staticId) return formatModifierLabels(catalogs[lang]?.[staticId] ?? zhCatalog[staticId]);
    const boundaryStatus = /^共享边界 ([^·]+) · (.+)$/.exec(text);
    if (boundaryStatus) {
      return `${lang !== ZH ? msg('feedback.shared.boundary') : '共享边界'} ${boundaryStatus[1]} · ${translateText(boundaryStatus[2], lang)}`;
    }
    // 空隙摘要（工具窗完整版）
    const gapSummary = /^已移除\s+(\d+)\/(\d+)\s+段，共\s+(.+)；左键定位，\{alt\}\+点击切换，空白处 \{alt\}\+左键拖动增加，已移除空隙内 \{alt\}\+左键拖动恢复拖过的范围，空隙块左键拖动偏移，\{mod\}\+拖动复制。$/.exec(text);
    if (gapSummary) {
      const [, removed, total, duration] = gapSummary;
      return formatModifierLabels(lang !== ZH
        ? msg('feedback.0.1.gaps.removed.2.total', removed, total, translateText(duration, lang))
          + msg('feedback.left.click.to.seek.alt.click.toggles.a.gap')
          + msg('feedback.left.drag.to.move.a.gap.mod.drag.to')
        : text);
    }
    if (lang === ZH) return text;
    const trackWarning = /^不支持的叠加轨类型：([\s\S]*)。数据已保留。$/.exec(text);
    if (trackWarning) return msg('feedback.unsupported.overlay.track.type.0.data.has.been.preserved', trackWarning[1]);
    const trackExportError = /^不支持导出叠加轨“([\s\S]*)”的类型“([\s\S]*)”；请关闭该轨或其导出开关$/.exec(text);
    if (trackExportError) return msg('feedback.cannot.export.overlay.track.0.with.type.1.disable', trackExportError[1], trackExportError[2]);
    const trackExportWrapper = /^(ASS 导出失败|无法生成匹配字幕)：(不支持导出叠加轨[\s\S]*)$/.exec(text);
    if (trackExportWrapper) return `${trackExportWrapper[1] === 'ASS 导出失败' ? msg('feedback.ass.export.failed') : msg('feedback.unable.to.generate.matching.subtitles')}: ${translateText(trackExportWrapper[2], lang)}`;

    let presetRule = /^规则 (\d+) (查找|替换为)$/.exec(text);
    if (presetRule) return msg('feedback.rule.0.1', presetRule[1], presetRule[2] === '查找' ? msg('feedback.find') : msg('feedback.replace.with'));
    presetRule = /^第 (\d+) 条规则的查找内容为空$/.exec(text);
    if (presetRule) return msg('feedback.rule.0.enter.text.to.find', presetRule[1]);
    presetRule = /^第 (\d+) 条规则：(.+)$/.exec(text);
    if (presetRule) return msg('feedback.rule.0.1.2', presetRule[1], translateText(presetRule[2], lang));
    presetRule = /^(替换规则错误|加载失败，无法保存|导入失败)：(.+)$/.exec(text);
    if (presetRule) {
      const prefix = { '替换规则错误': msg('feedback.replacement.rule.error'), '加载失败，无法保存': msg('feedback.could.not.load.the.preset.library.saving.is.unavailable'), '导入失败': msg('feedback.import.failed') }[presetRule[1]];
      return `${prefix}: ${translateText(presetRule[2], lang)}`;
    }
    presetRule = /^保存失败：(预设库格式无效|预设格式无效|预设操作格式无效|替换规则格式无效|预设库已被其他页面修改，请重新打开)$/.exec(text);
    if (presetRule) return msg('feedback.save.failed.0', translateText(presetRule[1], lang));
    presetRule = /^(主字幕|副字幕)第 (\d+) 条$/.exec(text);
    if (presetRule) return `${presetRule[1] === '主字幕' ? msg('feedback.main.subtitle') : msg('feedback.secondary.subtitle')} ${presetRule[2]}`;
    presetRule = /^(左侧步骤不完整|左侧步骤无法执行)： \[(\d+)\. (.+?)\] （([\s\S]+)）$/.exec(text);
    if (presetRule) {
      const [, prefix, index, step, reason] = presetRule;
      return `${translateText(prefix, lang)}: [${index}. ${translateText(step, lang)}] (${translateText(reason, lang)})`;
    }
    presetRule = /^正则表达式无效 ([\s\S]+)$/.exec(text);
    if (presetRule) {
      const label = translateText('正则表达式无效', lang);
      const reason = presetRule[1];
      return reason.startsWith(label) ? reason : `${label}: ${reason}`;
    }
    presetRule = /^将处理 (\d+) 条字幕，预计修改 (\d+) 条$/.exec(text);
    if (presetRule) {
      const [, total, changed] = presetRule;
      return msg('feedback.processing.0.subtitle.1.2.will.change', total, total === '1' ? '' : (lang === EN ? 's' : ''), changed);
    }
    presetRule = /^选定的 (\d+) 条字幕不会发生变化$/.exec(text);
    if (presetRule) return msg('feedback.none.of.the.0.selected.subtitles.will.change', presetRule[1]);
    presetRule = /^已应用文本处理：(\d+) 条字幕，(\d+) 条字词时间码未能完整保留$/.exec(text);
    if (presetRule) {
      const [, changed, affected] = presetRule;
      return msg('feedback.text.processing.applied.to.0.subtitle.1.word.timings', changed, changed === '1' ? '' : (lang === EN ? 's' : ''), affected, affected === '1' ? '' : (lang === EN ? 's' : ''));
    }
    presetRule = /^已应用文本处理：(\d+) 条字幕$/.exec(text);
    if (presetRule) return msg('feedback.text.processing.applied.to.0.subtitles', presetRule[1]);
    presetRule = /^(\d+) 条字幕的字词时间码已清除，请按需检查$/.exec(text);
    if (presetRule) return msg('feedback.word.timings.were.cleared.from.0.subtitles.check.them', presetRule[1]);
    const pngProgress = /^正在生成字幕图片：(\d+)%$/.exec(text);
    if (pngProgress) return msg('feedback.rendering.subtitle.images.0', pngProgress[1]);
    const pngSaved = /^已保存 (\d+) 张图片与 XML：(.+)$/.exec(text);
    if (pngSaved) return msg('feedback.saved.0.images.and.xml.1', pngSaved[1], pngSaved[2]);
    const pngFailure = /^图片字幕导出失败：(.+)$/.exec(text);
    if (pngFailure) return msg('feedback.image.subtitle.export.failed.0', translateText(pngFailure[1], lang));
    const pngCleanup = /^无法确认图片字幕任务已清理，请稍后重试：(.+)$/.exec(text);
    if (pngCleanup) return msg('feedback.unable.to.confirm.image.subtitle.cleanup.retry.shortly.0', translateText(pngCleanup[1], lang));
    let scope = /^当前范围：全部 (\d+) 条字幕$/.exec(text);
    if (scope) return msg('feedback.current.scope.all.0.subtitles', scope[1]);
    scope = /^当前范围：仅选中的 (\d+) 条字幕$/.exec(text);
    if (scope) return msg('feedback.current.scope.selected.0.subtitles', scope[1]);
    // Platform labels are applied before translation. Reuse the Ctrl wording
    // on macOS while keeping the key label users actually press.
    if (text.startsWith('Cmd+')) {
      return translateText('Ctrl' + text.slice(3), lang).replace(/^Ctrl/, 'Cmd');
    }
    let directory = /^目录已应用，读取 (\d+) 张图片。$/.exec(text);
    if (directory) return msg('feedback.directory.applied.loaded.0.images', directory[1]);
    let mediaLoaded = /^已加载媒体：(.+)$/.exec(text);
    if (mediaLoaded) return msg('feedback.loaded.media.0', mediaLoaded[1]);
    directory = /^读取失败：(.+)。当前有效目录和表情包保持不变。$/.exec(text);
    if (directory) return msg('feedback.read.failed.0.the.active.directory.and.stickers.are', directory[1]);
    directory = /^目录读取失败：(.+)$/.exec(text);
    if (directory) return msg('feedback.directory.read.failed.0', directory[1]);
    let match = /^(共|过滤) (\d+) 项：标记 (\d+) · 区段 (\d+)(?:；待复核 (\d+))?$/.exec(text);
    const textChanges = /^已修改 (\d+) 行(?:，其中 (\d+) 行的字词时间码文字已同步)?$/.exec(text);
    if (textChanges) return msg('feedback.modified.0.row.s.1', textChanges[1], textChanges[2] ? msg('feedback.word.timing.text.synced.in.0.row.s', textChanges[2]) : '');
    const historyChange = /^已(撤销|重做)：(.+)（剩 (\d+) 步）$/.exec(text);
    if (historyChange) return msg('feedback.0.1.2.step.s.remaining', historyChange[1] === '撤销' ? msg('feedback.undone') : msg('feedback.redone'), translateText(historyChange[2], lang), historyChange[3]);
    const resetBuiltin = /^确定将「(.+)」恢复为默认值吗？$/.exec(text);
    if (resetBuiltin) return msg('feedback.reset.0.to.its.defaults', translateText(resetBuiltin[1], lang));
    if (match) return msg('feedback.0.1.markers.2.regions.3.4', match[1] === '过滤' ? msg('feedback.filtered') : msg('feedback.total'), match[2], match[3], match[4], match[5] ? msg('feedback.pending.review.0', match[5]) : '');
    match = /^(标记|区段) (\d.*)$/.exec(text);
    if (match) return `${translateText(match[1], lang)} ${match[2]}`;
    match = /^(编辑|使用颜色) (.+)$/.exec(text);
    if (match) return match[1] === '编辑' ? msg('feedback.edit.0', match[2]) : msg('feedback.use.color.0', translateText(match[2], lang));
    match = /^已在 (.+) 添加标记$/.exec(text);
    if (match) return msg('feedback.added.marker.at.0', match[1]);
    match = /^已添加区段 (.+)$/.exec(text);
    if (match) return msg('feedback.added.region.0', match[1]);
    match = /^已删除(标记|区段)「(.+)」$/.exec(text);
    if (match) return msg('feedback.deleted.0.1', translateText(match[1], lang).toLowerCase(), match[2]);
    match = /^已选 (\d+) 项$/.exec(text);
    if (match) return msg('feedback.selected.0.item.s', match[1]);
    match = /^已删除 (\d+) 项标记与区段$/.exec(text);
    if (match) return msg('feedback.deleted.0.marker.s.and.region.s', match[1]);
    match = /^(主字幕|副字幕)\s+(\d+)$/.exec(text);
    if (match) return `${translateText(match[1], lang)} ${match[2]}`;
    match = /^已读取\s+(\d+)\s+种本机字体$/.exec(text);
    if (match) return msg('feedback.read.0.local.font.families', match[1]);
    // 叠加轨字幕行的紧凑序号徽标（叠N），英文用 OVL（overlay 缩写）
    match = /^叠\s*(\d+)$/.exec(text);
    if (match) return msg('feedback.ovl.0', match[1]);
    // 特殊文本格式的符号示例（*强调*、**强调**、*强调*/**强调** 等），
    // 标记符号原样保留，仅翻译中间的标签词。
    match = /^([*_~+-]{1,2})(强调|下划线|删除线|缩小|放大)\1(?:\/([*_~+-]{1,2})(强调|下划线|删除线|缩小|放大)\3)?$/.exec(text);
    if (match) {
      const first = `${match[1]}${translateText(match[2], lang).toLowerCase()}${match[1]}`;
      if (!match[3]) return first;
      return `${first}/${match[3]}${translateText(match[4], lang).toLowerCase()}${match[3]}`;
    }
    match = /^(主字幕|副字幕)(?:（(.+)）)?\s*·\s*(\d+)\s*条$/.exec(text);
    if (match) {
      const label = translateText(match[1], lang);
      return `${label}${match[2] ? ` (${match[2]})` : ''} · ${match[3]}`;
    }
    match = /^(\d+)\s*条（未修改\s*(\d+)\s*条）$/.exec(text);
    if (match) return msg('feedback.0.changed.1.unchanged', match[1], match[2]);
    match = /^(\d+)\s*个样式\s*·\s*(\d+)\s*个 ASS 方案$/.exec(text);
    if (match) return msg('feedback.0.styles.1.ass.profiles', match[1], match[2]);
    match = /^(.+?)\s+·\s*无逐句动画$/.exec(text);
    if (match) return msg('feedback.0.no.per.cue.animations', match[1]);
    match = /^第\s*(\d+)\s*条\s*字幕文本$/.exec(text);
    if (match) return msg('feedback.subtitle.0.text', match[1]);
    match = /^第\s*(\d+)\s*条\s*·\s*(.+)$/.exec(text);
    if (match) return msg('feedback.subtitle.0.1', match[1], translateText(match[2], lang));
    match = /^有效字词时间码覆盖率：\s*(\d+)%$/.exec(text);
    if (match) return msg('feedback.word.timing.coverage.0', match[1]);
    match = /^原始时间码复用率：\s*(\d+)%$/.exec(text);
    if (match) return msg('feedback.original.timing.reuse.0', match[1]);
    match = /^有效字词时间码：\s*(\d+)\/(\d+)$/.exec(text);
    if (match) return msg('feedback.valid.word.timings.0.1', match[1], match[2]);
    match = /^有效字词时间码覆盖率：\s*(\d+)\/(\d+)$/.exec(text);
    if (match) return msg('feedback.word.timing.coverage.0.1', match[1], match[2]);
    match = /^原始时间码复用率：\s*(\d+)\/(\d+)$/.exec(text);
    if (match) return msg('feedback.original.timing.reuse.0.1', match[1], match[2]);
    match = /^版本号\s+(.+)$/.exec(text);
    if (match) return msg('feedback.version.0', match[1]);
    // 动态 title / 徽标：带变量的属性文案
    match = /^颜色：(.+)$/.exec(text);
    if (match) {
      const name = translateText(match[1], lang);
      return msg('feedback.color.0.1', name.charAt(0).toUpperCase(), name.slice(1));
    }
    match = /^↑\s*属于第\s*(\d+)\s*条的颜色（(.+)）$/.exec(text);
    if (match) return msg('feedback.inherits.the.color.of.subtitle.0.1', match[1], translateText(match[2], lang));
    match = /^属于上方第\s*(\d+)\s*条的表情包$/.exec(text);
    if (match) return msg('feedback.inherits.the.sticker.of.subtitle.0', match[1]);
    match = /^工程路径失效：(.+)$/.exec(text);
    if (match) return msg('feedback.project.path.is.no.longer.valid.0', match[1]);
    match = /^点击复制工程文件名：(.+)$/.exec(text);
    if (match) return msg('feedback.click.to.copy.the.project.file.name.0', match[1]);
    match = /^有未保存的修改；点击复制工程文件名：(.+)$/.exec(text);
    if (match) return msg('feedback.unsaved.changes.click.to.copy.the.project.file.name', match[1]);
    match = /^点击复制媒体名：(.+)$/.exec(text);
    if (match) return msg('feedback.click.to.copy.the.media.name.0', match[1]);
    match = /^工程关联媒体：(.+)$/.exec(text);
    if (match) return msg('feedback.media.linked.to.this.project.0', match[1]);
    match = /^(.+)（按\s*(\d+)）$/.exec(text);
    if (match) return msg('feedback.0.press.1', translateText(match[1], lang), match[2]);
    // 时长片段（供下面各摘要规则递归调用，必须排在它们之前，且只匹配纯时长，
    //  不能吞掉前缀文字，否则会抢先匹配整句）：6秒 / 6秒（占比 2.1%） / 1分 6秒
    match = /^(\d+(?:\.\d+)?)\s*秒（占比\s+(.+?)）$/.exec(text);
    if (match) return msg('feedback.0.s.1.of.media', match[1], match[2]);
    match = /^(\d+)\s*分\s*(\d+(?:\.\d+)?)\s*秒（占比\s+(.+?)）$/.exec(text);
    if (match) return msg('feedback.0.m.1.s.2.of.media', match[1], match[2], match[3]);
    match = /^(\d+(?:\.\d+)?)\s*秒$/.exec(text);
    if (match) return msg('feedback.0.s', match[1]);
    match = /^(\d+)\s*分\s*(\d+(?:\.\d+)?)\s*秒$/.exec(text);
    if (match) return msg('feedback.0.m.1.s', match[1], match[2]);
    match = /^已移除\s+(\d+)\/(\d+)\s+段，共\s+(.+)$/.exec(text);
    if (match) return msg('feedback.removed.gaps.total', match[1], match[2], translateText(match[3], lang));
    // 空隙摘要（工具栏紧凑版）：已移除 4/4 段 · 6秒（占比 2.1%）[ · 人工修正]
    // 先剥离可选的「· 人工修正」尾巴，再整体翻译中间的时长片段。
    {
      const manual = / ·\s*人工修正$/.test(text);
      const body = manual ? text.replace(/ ·\s*人工修正$/, '') : text;
      const m = /^已移除\s+(\d+)\/(\d+)\s+段\s+·\s+(.+)$/.exec(body);
      if (m) {
        return msg('feedback.0.1.gaps.removed.2', m[1], m[2], translateText(m[3], lang))
          + (manual ? msg('feedback.manually.adjusted') : '');
      }
    }
    match = /^禁用位于空隙范围内的字幕（当前有\s*(\d+)\s*条未禁用）$/.exec(text);
    if (match) return msg('feedback.disable.subtitles.within.gap.ranges.0.not.disabled', match[1]);
    // flashHint：已移除 N 段音量空隙，共 6秒（占比 2.1%）
    match = /^已移除\s+(\d+)\s+段音量空隙，共\s+(.+)$/.exec(text);
    if (match) return msg('feedback.removed.0.loudness.gaps.1.total', match[1], translateText(match[2], lang));
    // 统一去空隙导出开关的动态 hover/focus 提示。
    match = /^导出时移除\s*(\d+)\s*段空隙，共\s*(.+?)(?:，约占\s*(.+?))?(?:；另有\s*(\d+)\s*段已恢复，不会移除。|。) 只改变导出时间线，不会修改工程或媒体。$/.exec(text);
    if (match) {
      const suffix = match[4] ? msg('feedback.0.restored.gap.1.will.be.kept', match[4], match[4] === '1' ? '' : (lang === EN ? 's' : '')) : '';
      return msg('feedback.exporting.removes.0.gap.1.totaling.2', match[1], match[1] === '1' ? '' : (lang === EN ? 's' : ''), translateText(match[2], lang))
        + (match[3] ? msg('feedback.about.0.of.media', match[3]) : '')
        + msg('feedback.0.this.changes.only.the.export.timeline.never.the', suffix);
    }
    // flashHint：已填充并合并为 6秒（占比 2.1%）静音空隙
    match = /^已填充并合并为\s+(.+)\s+静音空隙$/.exec(text);
    if (match) return msg('feedback.filled.and.merged.into.0.of.silent.gaps', translateText(match[1], lang));
    // 波形状态：12:34.567 · 缓存波形（未加载媒体）
    match = /^(.+?)\s+·\s+缓存波形（未加载媒体）$/.exec(text);
    if (match) return msg('feedback.0.cached.waveform.no.media.loaded', match[1]);
    match = /^未扫描空隙(?:\s+·\s+人工修正)?$/.exec(text);
    if (match) return text.includes('人工修正') ? msg('feedback.no.gap.scan.yet.manually.adjusted') : msg('feedback.no.gap.scan.yet');
    if (text === ' · 人工修正') return msg('feedback.manually.adjusted');
    match = /^(.+?)\s+·\s+人工修正$/.exec(text);
    if (match) return msg('feedback.0.manually.adjusted', translateText(match[1]));
    match = /^上次打开：(.+)$/.exec(text);
    if (match) return msg('feedback.last.opened.0', match[1]);
    match = /^第\s*(\d+)\s*条字幕(?:\s*·\s*item\s*(\d+))?$/.exec(text);
    if (match) return match[2] ? msg('feedback.subtitle.0.item.1', match[1], match[2]) : msg('feedback.subtitle.0', match[1]);
    match = /^定位到第\s*(\d+)\s*条字幕$/.exec(text);
    if (match) return msg('feedback.go.to.subtitle.0', match[1]);
    match = /^保存失败：(.+)$/.exec(text);
    if (match) return msg('feedback.save.failed.0', translateText(match[1], lang));
    match = /^本地已保存，服务器同步失败：(.+)$/.exec(text);
    if (match) return msg('feedback.saved.locally.server.sync.failed.0', translateText(match[1], lang));
    match = /^打开工程失败：(.+)$/.exec(text);
    if (match) return msg('feedback.could.not.open.project.0', match[1]);
    match = /^服务器返回\s+(.+)$/.exec(text);
    if (match) return msg('feedback.server.returned.0', match[1]);
    match = /^已自动导入媒体：(.+)$/.exec(text);
    if (match) return msg('feedback.media.loaded.automatically.0', match[1]);
    match = /^已导入媒体：(.+)$/.exec(text);
    if (match) return msg('feedback.media.loaded.0', match[1]);
    match = /^已复制：(.+)$/.exec(text);
    if (match) return msg('feedback.copied.0', match[1]);
    match = /^已复制媒体名：(.+)$/.exec(text);
    if (match) return msg('feedback.media.name.copied.0', match[1]);
    match = /^已应用纯文本编辑：(\d+) 条字幕(?:，移除 (\d+) 条空字幕行)?(?:，(\d+) 条字词时间码已清除)?$/.exec(text);
    if (match) {
      return msg('feedback.plain.text.edit.applied.0.subtitle.1', match[1], match[1] === '1' ? '' : (lang === EN ? 's' : ''))
        + (match[2] ? msg('feedback.removed.0.empty.subtitle.row.1', match[2], match[2] === '1' ? '' : (lang === EN ? 's' : '')) : '')
        + (match[3] ? msg('feedback.word.timings.cleared.for.0', match[3]) : '');
    }
    match = /^已为\s*(\d+)\s*条字幕添加字符；\s*(\d+)\s*条已包裹相同符号，已跳过$/.exec(text);
    if (match) return msg('feedback.added.characters.to.0.subtitle.1.skipped.2.already', match[1], match[1] === '1' ? '' : (lang === EN ? 's' : ''), match[2]);
    match = /^在字幕两端插入 (.+) 和 (.+)$/.exec(text);
    if (match) return msg('feedback.insert.0.and.1.at.the.subtitle.ends', match[1], match[2]);
    match = /^已为\s*(\d+)\s*条字幕添加字符$/.exec(text);
    if (match) return msg('feedback.added.characters.to.0.subtitle.1', match[1], match[1] === '1' ? '' : (lang === EN ? 's' : ''));
    match = /^总长度\s+(.+)$/.exec(text);
    if (match) return msg('feedback.total.length.0', match[1]);
    match = /^字\/秒\s+(.+)$/.exec(text);
    if (match) return msg('feedback.chars.s.0', match[1]);
    match = /^已处理\s*(\d+)\s*个(选中字幕|字幕)：完整延长\s*(\d+)\s*条，部分延长\s*(\d+)\s*条，未延长\s*(\d+)\s*条$/.exec(text);
    if (match) {
      const target = match[2] === '选中字幕' ? msg('feedback.selected.subtitles') : msg('feedback.subtitles');
      return msg('feedback.processed.0.1.2.fully.extended.3.partially.extended', match[1], target, match[3], match[4], match[5]);
    }
    match = /^合并\s+(\d+)\s+条字幕$/.exec(text);
    if (match) return msg('feedback.merge.0.subtitles', match[1]);
    const plural = count => lang === EN && count !== '1' ? 's' : '';
    match = /^已移动 (\d+) 条字幕$/.exec(text);
    if (match) return msg('feedback.moved.cues', match[1], plural(match[1]));
    match = /^已分配表情包「(.+)」$/.exec(text);
    if (match) return msg('feedback.sticker.assigned', match[1]);
    match = /^ASS 样式 · (\d+) 条(?:，跳过 (\d+) 条)?$/.exec(text);
    if (match) return msg('feedback.ass.batch.label', match[1], match[2] ? msg('feedback.ass.batch.skip', match[2]) : '');
    match = /^已修改 (\d+) 条字幕的 ASS (样式|位置|大小)(?:，跳过 (\d+) 条)?$/.exec(text);
    if (match) {
      const field = { 样式: 'feedback.ass.style', 位置: 'feedback.ass.position', 大小: 'feedback.ass.scale' }[match[2]];
      return msg('feedback.ass.batch.updated', match[1], msg(field), plural(match[1]), match[3] ? msg('feedback.ass.batch.skip', match[3]) : '');
    }
    match = /^已清除 (\d+) 条字幕的颜色$/.exec(text);
    if (match) return msg('feedback.color.cleared', match[1], plural(match[1]));
    match = /^已(禁用|启用) (\d+) 条$/.exec(text);
    if (match) return msg(match[1] === '禁用' ? 'feedback.cues.disabled' : 'feedback.cues.enabled', match[2], plural(match[2]));
    match = /^已合并\s+(\d+)\s+条副字幕(，原绑定已解除)?$/.exec(text);
    if (match) return msg('feedback.merged.0.secondary.subtitle.1.2', match[1], match[1] === '1' ? '' : (lang === EN ? 's' : ''), match[2] ? msg('feedback.previous.bindings.were.removed') : '');
    match = /^已合并\s+(\d+)\s+条(?:，(.+))?$/.exec(text);
    const deletionImpact = part => {
      const deletion = /^删除\s*(\d+)\s*条副字幕(并解除相关绑定)?$/.exec(part);
      return deletion ? msg('feedback.deleted.0.secondary.subtitle.1.2', deletion[1], plural(deletion[1]),
        deletion[2] ? msg('feedback.and.removed.related.bindings') : '') : null;
    };
    if (match) return msg('feedback.merged.0.subtitles.1', match[1], match[2] ? `; ${match[2].split('，').map(part => deletionImpact(part) ?? translateText(part, lang)).join('; ')}` : '');
    match = /^裁剪\s*(\d+)\s*条其他副字幕(并解除相关绑定)?$/.exec(text);
    if (match) return msg('feedback.trimmed.0.other.secondary.subtitle.1.2', match[1], match[1] === '1' ? '' : (lang === EN ? 's' : ''), match[2] ? msg('feedback.and.removed.related.bindings') : '');
    match = /^(已)?删除\s+(\d+)\s+条(副|叠加)?字幕$/.exec(text);
    if (match) {
      const role = match[3] === '副' ? msg('feedback.prefix.secondary') : match[3] === '叠加' ? msg('feedback.prefix.overlay') : '';
      return msg(match[1] ? 'feedback.deleted.cues' : 'feedback.delete.cues', match[2], role, plural(match[2]));
    }
    const impact = deletionImpact(text);
    if (impact) return impact;
    match = /^已删除 (\d+) 条副字幕，已解除 (\d+) 组绑定，主字幕已保留$/.exec(text);
    if (match) return msg('feedback.deleted.secondary.kept.main', match[1], plural(match[1]), match[2], plural(match[2]));
    match = /^已绑定主字幕\s+(\d+)\s+与副字幕\s+(\d+)$/.exec(text);
    if (match) return msg('feedback.bound.main.subtitle.0.to.secondary.subtitle.1', match[1], match[2]);
    match = /^已替换主字幕\s+(\d+)\s+的绑定，改为副字幕\s+(\d+)$/.exec(text);
    if (match) return msg('feedback.replaced.the.binding.for.main.subtitle.0.with.secondary', match[1], match[2]);
    match = /^有多条主字幕与当前副字幕重叠，已自动绑定时间最早的未绑定主字幕（第\s*(\d+)\s*条）$/.exec(text);
    if (match) return msg('feedback.multiple.main.subtitles.overlap.this.secondary.subtitle.automatically.bound', match[1]);
    match = /^已批量对齐\s*(\d+)\s*条副字幕(?:，跳过\s*(\d+)\s*条未绑定副字幕)?$/.exec(text);
    if (match) return msg('feedback.batch.aligned.0.secondary.subtitle.1.2', match[1], match[1] === '1' ? '' : (lang === EN ? 's' : ''), match[2] ? msg('feedback.skipped.0.unbound', match[2]) : '');
    match = /^将影响 (\d+) 条字幕$/.exec(text);
    if (match) return msg('feedback.will.affect.0.subtitles', match[1]);
    match = /^已(裁短|移除|解绑) (\d+) 条副字幕$/.exec(text);
    if (match) {
      const action = { 裁短: msg('feedback.shortened'), 移除: msg('feedback.removed'), 解绑: msg('feedback.unbound') }[match[1]];
      return msg('feedback.0.1.secondary.subtitle.2', action, match[2], match[2] === '1' ? '' : (lang === EN ? 's' : ''));
    }
    match = /^(已对齐到主字幕范围|副字幕发生冲突，已)(?:，)?(?:挤压\s*(\d+)\s*条副字幕)?(?:，删除\s*(\d+)\s*条副字幕)?(并解除绑定)?$/.exec(text);
    if (match && (match[2] || match[3])) {
      const parts = [];
      if (match[2]) parts.push(msg('feedback.squeezed.0.secondary.subtitle.1', match[2], match[2] === '1' ? '' : (lang === EN ? 's' : '')));
      if (match[3]) parts.push(msg('feedback.deleted.0.secondary.subtitle.1', match[3], match[3] === '1' ? '' : (lang === EN ? 's' : '')));
      if (match[4]) parts.push(msg('feedback.and.removed.their.bindings'));
      return `${match[1] === '已对齐到主字幕范围' ? msg('feedback.aligned.to.the.main.subtitle.range') : msg('feedback.secondary.subtitle.conflict.resolved')}: ${parts.join(', ')}`;
    }
    if (text === '副字幕已随主字幕联动调整') return msg('feedback.secondary.subtitle.followed.the.main.subtitle');
    match = /^已交换主副字幕：主轨\s+(\d+)\s+条，副轨\s+(\d+)\s+条$/.exec(text);
    if (match) return msg('feedback.swapped.main.and.secondary.subtitles.0.main.1.secondary', match[1], match[2]);
    // 合并连接设置旁的主字幕类型提示与切换按钮 title（目标类型语言说明）
    match = /^当前字幕为「(.+)」(?:（(.+)）)?$/.exec(text);
    if (match) {
      const mode = translateText(match[1], lang);
      const example = match[2] ? translateText(match[2], lang) : '';
      return msg('feedback.current.subtitle.0.1', mode, example ? ` (${example})` : '');
    }
    match = /^切换为(单词型|字符型)$/.exec(text);
    if (match) return msg('feedback.switch.to.0', translateText(match[1], lang));
    // 颜色过滤行 title：该颜色的字幕共 N 条；点击条目只显示此颜色，勾选可多选
    match = /^该颜色的字幕共\s*(\d+)\s*条；点击条目只显示此颜色，勾选可多选$/.exec(text);
    if (match) {
      return msg('feedback.this.color.has.0.subtitles.click.a.row.to', match[1]);
    }
    // flashHint：已拼接/合并字幕：吸附 2 处间隔，吸收 1 条短字幕
    match = /^(已拼接\/合并字幕|已拼合字幕)：(.+)$/.exec(text);
    if (match) {
      const parts = match[2].split('，').map((part) => {
        let inner = /^(吸附|拼合|拼接)\s*(\d+)\s*处间隔$/.exec(part);
        if (inner) return msg('feedback.snapped.0.intervals', inner[2]);
        inner = /^吸收\s*(\d+)\s*条短字幕$/.exec(part);
        if (inner) return msg('feedback.absorbed.0.short.subtitles', inner[1]);
        return deletionImpact(part) ?? translateText(part, lang);
      });
      return `${msg('feedback.join.merge.subtitles')}: ${parts.join(', ')}`;
    }
    match = /^已自动修复\s*(\d+)\s*处异常时间码(（保底 100ms）)?$/.exec(text);
    if (match) return msg('feedback.auto.repaired.timings', match[1], plural(match[1]), match[2] ? msg('feedback.minimum.timing') : '');
    // flashHint：已自动修复 2 处 0 长时间码（保底 100ms）
    match = /^已自动修复\s*(\d+)\s*处\s*0\s*长时间码（保底\s*100ms）$/.exec(text);
    if (match) return msg('feedback.auto.repaired.0.zero.length.timings.100.ms.minimum', match[1]);
    match = /^已新增第\s*(\d+)\s*条字幕$/.exec(text);
    if (match) return msg('feedback.created.subtitle.0', match[1]);
    match = /^已新增第\s*(\d+)\s*条叠加字幕$/.exec(text);
    if (match) return msg('feedback.created.overlay.subtitle.0', match[1]);
    match = /^删除\s+(\d+)\s+条字幕$/.exec(text);
    if (match) return msg('feedback.delete.0.subtitles', match[1]);
    match = /^已将关联字幕统一设为「(.+)」$/.exec(text);
    if (match) return msg('feedback.all.linked.subtitles.set.to.0', translateText(match[1]));
    match = /^已将字幕设为「(.+)」$/.exec(text);
    if (match) return msg('feedback.subtitle.set.to.0', translateText(match[1]));
    if (text === '无法连接本地编辑器服务器。是否改为导出工程文件，以免丢失改动？') {
      return msg('feedback.the.local.editor.server.is.unavailable.export.the.project');
    }
    if (text === '服务器未连接；工程已另存为工程文件，请重新启动本地编辑器后继续') {
      return msg('feedback.the.server.is.disconnected.the.project.was.saved.as');
    }
    if (text === '另存为到当前工程目录（仅文件名）：') {
      return msg('feedback.save.as.in.the.current.project.folder.filename.only');
    }
    if (text === '当前有未保存的改动，是否确定打开最近工程？将丢失未保存内容。') {
      return msg('feedback.this.project.has.unsaved.changes.open.the.recent.project');
    }
    // 表情包导出灰显拦截 flashHint：当前模式不可用：<原因>
    match = /^当前模式不可用：(.+)$/.exec(text);
    if (match) return msg('feedback.unavailable.in.the.current.mode.0', translateText(match[1], lang));
    // === 编辑器 AI 辅助（editor/ai/*.js）动态消息 ===
    // 设置 / 模型 / 任务 HTTP 失败：<操作>失败（HTTP N）
    match = /^((?:读取|保存) AI 设置|拉取模型列表|获取任务状态|提交 AI 任务)失败（HTTP (\d+)）$/.exec(text);
    if (match) {
      const prefix = {
        '读取 AI 设置': msg('feedback.failed.to.read.ai.settings'),
        '保存 AI 设置': msg('feedback.failed.to.save.ai.settings'),
        '拉取模型列表': msg('feedback.failed.to.fetch.the.model.list'),
        '获取任务状态': msg('feedback.failed.to.get.the.task.status'),
        '提交 AI 任务': msg('feedback.failed.to.submit.the.ai.task'),
      }[match[1]] || match[1];
      return msg('feedback.0.http.1', prefix, match[2]);
    }
    match = /^已保存：(.+)$/.exec(text);
    if (match) return msg('feedback.saved.0', match[1]);
    match = /^无法获取 AI 任务状态：(.+)$/.exec(text);
    if (match) return msg('feedback.could.not.get.the.ai.task.status.0', translateText(match[1], lang));
    match = /^取消失败：(.+)$/.exec(text);
    if (match) return msg('feedback.cancel.failed.0', translateText(match[1], lang));
    // 进度浮条：<任务名> · <stage>；stage 文案本身在 EN_TEXT / 下方映射
    match = /^(.+?) · (正在提交…|排队中…|启动中…|连接供应商…|等待供应商响应…|结果已生成，等待结束字幕编辑…|正在应用结果…|处理中…|完成|已取消)$/.exec(text);
    if (match) return `${translateText(match[1], lang)} · ${translateText(match[2], lang)}`;
    match = /^(.+?) · 对齐中 (\d+)\/(\d+)$/.exec(text);
    if (match) return msg('feedback.0.aligning.1.2', translateText(match[1], lang), match[2], match[3]);
    match = /^(.+?) · loading_model$/.exec(text);
    if (match) return msg('feedback.0.loading.model', translateText(match[1], lang));
    // 测试连接 / 拉取模型的状态行
    match = /^正在用 (.+) 测试连接…$/.exec(text);
    if (match) return msg('feedback.testing.connection.with.0', translateText(match[1], lang));
    match = /^连接成功：(.+)$/.exec(text);
    if (match) return msg('feedback.connected.0', translateText(match[1], lang));
    match = /^已拉取 (\d+) 个模型，输入模型时可从下拉列表选择。$/.exec(text);
    if (match) return msg('feedback.fetched.0.models.pick.one.from.the.dropdown.when', match[1]);
    match = /^(\d+) 条字幕的字词时间码文字未随文本更新，请按需检查$/.exec(text);
    if (match) return msg('feedback.word.timing.text.on.0.cues.was.not.updated', match[1]);
    // 写回成功提示：<任务名>已更新 N 条字幕（<备注>）
    match = /^(.+?)已更新 (\d+) 条字幕$/.exec(text);
    if (match) return msg('feedback.0.updated.1.cues', translateText(match[1], lang), match[2]);
    match = /^(.+?)已更新 (\d+) 条字幕（(.+)）$/.exec(text);
    if (match) return msg('feedback.0.updated.1.cues.2', translateText(match[1], lang), match[2], translateAiNoteGroup(match[3], lang).trim());
    match = /^已按 AI 建议拆分 (\d+) 条字幕$/.exec(text);
    if (match) return msg('feedback.split.0.cues.by.ai.suggestion', match[1]);
    match = /^已按 AI 建议拆分 (\d+) 条字幕（(.+)）$/.exec(text);
    if (match) return msg('feedback.split.0.cues.by.ai.suggestion.1', match[1], translateAiNoteGroup(match[2], lang).trim());
    match = /^已为 (\d+) 条字幕写入字词时间码$/.exec(text);
    if (match) return msg('feedback.wrote.word.timing.for.0.cues', match[1]);
    match = /^已为 (\d+) 条字幕写入字词时间码（(.+)）$/.exec(text);
    if (match) return msg('feedback.wrote.word.timing.for.0.cues.1', match[1], translateAiNoteGroup(match[2], lang).trim());
    match = /^合并已完成；AI 润色未应用（(模型未返回结果|字幕已被修改)，可撤销合并）$/.exec(text);
    if (match) {
      return msg('feedback.merge.complete.ai.polish.not.applied.0.the.merge', translateText(match[1], lang));
    }
    // <任务名>：<主体分段[；、]｜无变更>[（<备注>）][；已自动开启双语字幕]
    match = /^(AI 加粗关键词|AI 翻译为副字幕|AI Emoji 点缀|AI 文本任务|AI 拆分建议|时间码→字词)：(.+)$/.exec(text);
    if (match) {
      let body = match[2];
      let autoEnabled = '';
      if (body.endsWith('；已自动开启双语字幕')) {
        autoEnabled = msg('feedback.bilingual.subtitles.were.enabled.automatically');
        body = body.slice(0, -'；已自动开启双语字幕'.length);
      }
      return `${translateText(match[1], lang)}: ${translateAiNoteGroup(body, lang)}${autoEnabled}`;
    }
    // 备注分段（整行不会独立出现，供上方规则逐段递归调用）
    match = /^(\d+) 条已符合目标$/.exec(text);
    if (match) return msg('feedback.0.already.match.the.target', match[1]);
    match = /^(\d+) 条在任务期间被修改，已跳过$/.exec(text);
    if (match) return msg('feedback.0.changed.during.the.task.and.were.skipped', match[1]);
    match = /^(\d+) 条期间被修改已跳过$/.exec(text);
    if (match) return msg('feedback.0.changed.during.the.task.and.were.skipped', match[1]);
    match = /^(\d+) 条模型未返回结果$/.exec(text);
    if (match) return msg('feedback.0.had.no.model.result', match[1]);
    match = /^(\d+) 条模型未返回$/.exec(text);
    if (match) return msg('feedback.0.had.no.model.result', match[1]);
    match = /^(\d+) 条副字幕已是该译文$/.exec(text);
    if (match) return msg('feedback.0.secondary.cues.already.carry.this.translation', match[1]);
    match = /^(\d+) 条已是该译文$/.exec(text);
    if (match) return msg('feedback.0.already.carry.this.translation', match[1]);
    match = /^(\d+) 条副字幕在任务期间被修改，已跳过$/.exec(text);
    if (match) return msg('feedback.0.secondary.cues.changed.during.the.task.and.were', match[1]);
    match = /^(\d+) 条绑定多条副字幕，已跳过$/.exec(text);
    if (match) return msg('feedback.0.bound.to.multiple.secondary.cues.and.were.skipped', match[1]);
    match = /^(\d+) 条对齐失败$/.exec(text);
    if (match) return msg('feedback.0.failed.to.align', match[1]);
    match = /^(\d+) 条断点不可用$/.exec(text);
    if (match) return msg('feedback.0.had.an.unusable.break.point', match[1]);
    match = /^(\d+) 条结果修改了原文或格式不符，已跳过$/.exec(text);
    if (match) return msg('feedback.0.changed.the.original.or.had.an.invalid.format', match[1]);
    match = /^(\d+) 条已绑定副字幕，请逐条联动拆分$/.exec(text);
    if (match) return msg('feedback.0.have.bound.secondary.subtitles.split.them.one.at', match[1]);
    match = /^更新 (\d+) 条$/.exec(text);
    if (match) return msg('feedback.updated.0', match[1]);
    match = /^新建 (\d+) 条$/.exec(text);
    if (match) return msg('feedback.created.0', match[1]);
    match = /^没有需要更新的字幕$/.exec(text);
    if (match) return msg('feedback.no.subtitles.need.updating');
    match = /^没有需要处理的字幕$/.exec(text);
    if (match) return msg('feedback.no.subtitles.to.process');
    return legacyFormatted(text, lang);
  }

  // Errors from older hosts and saved operations can still contain only a message.
  // Keep their diagnostic detail when no catalog entry is available.
  function feedback(error) {
    if (typeof error?.messageId === 'string' && Object.hasOwn(zhCatalog, error.messageId)) {
      // Keep specific validation messages ahead of generic HTTP fallbacks.
      // Never reinterpret a typed provider failure as a translation template.
      if (error.messageId.startsWith('system.') && typeof error.error === 'string'
          && ['system.invalid', 'system.changed', 'system.unexpected'].includes(error.messageId)) {
        const translated = translateText(error.error);
        if (translated !== error.error || sourceIds.has(error.error) || renderedIds.has(error.error)) return translated;
      }
      const args = Array.isArray(error.args) ? error.args : [];
      if (typeof error.causeId === 'string' && error.causeId.startsWith('system.') && Object.hasOwn(zhCatalog, error.causeId)) {
        return t(error.messageId, t(error.causeId));
      }
      return t(error.messageId, ...args);
    }
    const message = error?.error ?? error?.message ?? (typeof error === 'object' ? '' : error);
    return typeof message === 'string' ? translateText(message) : String(message ?? '');
  }

  function validateTranslationKeys(keys) {
    const values = Array.from(keys, (key) => String(key));
    return Object.fromEntries(Object.entries(catalogs).map(([locale, catalog]) => [
      locale, values.filter(source => !Object.hasOwn(catalog, sourceIds.get(source))),
    ]));
  }

  // Bind the original text nodes once, not their containers. A control may
  // later replace its initial label with a live status or a project name.
  function bindLabels() {
    const selector = '[data-i18n], [data-i18n-title], [data-i18n-placeholder], [data-i18n-aria-label]';
    for (const element of document.body?.querySelectorAll?.(selector) ?? []) {
      const attributes = {};
      for (const name of ['title', 'placeholder', 'aria-label']) {
        const id = element.getAttribute('data-i18n-' + name);
        const source = element.getAttribute(name);
        if (!id || source === null) continue;
        attributes[name] = { source, rendered: source, id };
        // Tooltip startup moves title to data-title before DOMContentLoaded.
        if (name === 'title') attributes['data-title'] = attributes[name];
      }
      attributeOriginals.set(element, attributes);
      if (!element.hasAttribute('data-i18n')) continue;
      const ids = element.getAttribute('data-i18n').split(' ');
      let index = 0;
      for (const node of element.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || !node.nodeValue.trim()) continue;
        const id = ids[index++];
        if (id && id !== '-') textOriginals.set(node, { id, source: node.nodeValue, rendered: node.nodeValue });
      }
    }
  }

  function translateTextNode(node) {
    // Chinese is the UI source language. New nodes only need a write for
    // platform modifier labels. Capture their source when first translating.
    if (!textOriginals.has(node)) {
      if (language === ZH && !node.nodeValue.includes('{')) return;
      // Clock labels and cue numbers are identical in both UI languages.
      if (/^\s*\d[\d:.]*(?:\s*→\s*[\d:.]+)?\s*$/.test(node.nodeValue)) return;
    }
    const parent = node.parentElement;
    if (!parent) return;
    const emptyFileLabel = parent.matches?.('#media-name.empty, #json-name.empty');
    if (!emptyFileLabel && parent.closest(SKIP_SELECTOR)) return;
    const current = node.nodeValue;
    const previous = textOriginals.get(node);
    const source = !previous || current !== previous.rendered ? current : previous.source;
    if (emptyFileLabel) {
      const next = source.startsWith('未加载：') ? t('ui.not.loaded.0', source.slice('未加载：'.length))
        : source.startsWith('导入字幕：') ? t('ui.imported.subtitles.0', source.slice('导入字幕：'.length))
        : source === '未导入媒体' ? t('ui.no.media.loaded')
        : source === '未加载工程' ? t('ui.no.project.loaded') : source;
      textOriginals.set(node, { source, rendered: next });
      if (current !== next) node.nodeValue = next;
      return;
    }
    const core = source.trim();
    if (!core) return;
    const id = previous?.rendered === current ? previous.id : null;
    const next = source.slice(0, source.indexOf(core)) + (id ? t(id) : translateText(core))
      + source.slice(source.indexOf(core) + core.length);
    textOriginals.set(node, {source, rendered: next, id});
    // Even assigning an identical value can reset a live text selection.
    if (current !== next) node.nodeValue = next;
  }

  function translateAttributes(element) {
    if (element.matches?.('[data-marker-project-reason]')) return;
    // The preview containers have a UI label; their descendants contain project text.
    const previewLabel = element.matches?.('#overlay, #sticker-overlay-layer');
    const protectedContent = !previewLabel && element.closest?.(ATTRIBUTE_SKIP_SELECTOR);
    // A protected textarea's placeholder is UI. Never translate its value.
    if (protectedContent && !element.matches?.('textarea[data-i18n-placeholder]')) return;
    if (!attributeOriginals.has(element)) attributeOriginals.set(element, {});
    const originals = attributeOriginals.get(element);
    // data-title 是共享 tooltip 的转存属性：语言切换时气泡文本需同步跟随。
    ['title', 'placeholder', 'aria-label', 'data-title'].forEach((name) => {
      if (previewLabel && name !== 'aria-label') return;
      if (protectedContent && name !== 'placeholder') return;
      if (!element.hasAttribute?.(name)) { delete originals[name]; return; }
      const current = element.getAttribute(name);
      const prior = originals[name];
      const source = !prior || current !== prior.rendered ? current : prior.source;
      const id = current === prior?.rendered ? prior.id : null;
      if (protectedContent && !id) return;
      const next = id ? t(id) : translateText(source);
      originals[name] = { source, rendered: next, id };
      if (current !== next) element.setAttribute(name, next);
    });
  }

  function translateTree(root) {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) {
      translateTextNode(root);
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    const selector = '[title], [placeholder], [aria-label], [data-title]';
    if (root.nodeType === Node.ELEMENT_NODE && root.matches(selector)) translateAttributes(root);
    root.querySelectorAll(selector).forEach(translateAttributes);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) translateTextNode(node);
  }

  function refreshToggle() {
    const select = /** @type {HTMLSelectElement} */ (document.getElementById('language-toggle'));
    if (!select) return;
    select.value = preference;
    const systemOption = select.querySelector('option[value="system"]');
    const native = {zh: '简体中文', 'zh-TW': '繁體中文', ja: '日本語', en: 'English'};
    if (systemOption) {
      const effective = localeApi.systemLocale((global.navigator?.languages?.length ? global.navigator.languages : [global.navigator?.language]));
      systemOption.textContent = t('ui.follow.system') + ' (' + native[effective] + ')';
    }
  }

  function applyLanguage(nextLanguage, persist = true) {
    const normalized = localeApi.normalizePreference(nextLanguage);
    if (!normalized) return;
    preference = normalized;
    language = localeApi.resolvePreference(preference, (global.navigator?.languages?.length ? global.navigator.languages : [global.navigator?.language]));
    if (persist) persistLanguage(preference);
    document.documentElement.lang = localeApi.htmlLocale(language);
    translateTree(document.body);
    refreshToggle();
    document.dispatchEvent(new CustomEvent('mawe:languagechange', { detail: { language, preference } }));
  }

  function start() {
    applyLanguage(preference, false);
    document.getElementById('language-toggle')?.addEventListener('change', (event) => {
      applyLanguage(/** @type {HTMLSelectElement} */ (event.currentTarget).value);
    });
    global.addEventListener?.('languagechange', () => {
      if (preference === 'system') applyLanguage('system', false);
      else refreshToggle();
    });
    const observer = new MutationObserver((records) => {
      records.forEach((record) => {
        record.addedNodes.forEach(translateTree);
        if (record.type === 'characterData') translateTextNode(record.target);
        if (record.type === 'attributes') translateAttributes(record.target);
      });
    });
    observer.observe(document.body, {
      childList: true, subtree: true, attributes: true, characterData: true,
      attributeFilter: ['title', 'placeholder', 'aria-label', 'data-title'],
    });
  }

  MAWE_I18N = {
    get language() { return language; },
    get preference() { return preference; },
    applyLanguage,
    exportTag,
    start,
    t,
    feedback,
    pluralSuffix: count => language === EN && Number(count) !== 1 ? 's' : '',
    translateText,
    validateTranslationKeys,
  };

  if (typeof document === 'undefined') return;
  // The entry script runs at the end of body. Snapshot before other services
  // update the initial labels, even if start() must wait for DOMContentLoaded.
  bindLabels();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}
