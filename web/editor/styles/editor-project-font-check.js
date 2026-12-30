import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweProjectSave } from '../io/editor-project-save.js';
import { MaweServerSave } from '../io/editor-server-save.js';
import { MawePlaybackLoop } from '../media/editor-playback-loop.js';
import { MaweHistory } from '../state/editor-history.js';
import { MaweState } from '../state/editor-state.js';
import { MaweAppearance } from './editor-appearance.js';
import { MaweAssCanvas } from './editor-wiring-ass-canvas.js';
import { MaweAssFontAliases } from './editor-wiring-ass-font-aliases.js';
import { MaweAssFrame } from './editor-wiring-ass-frame.js';
import { MaweAssManagerWiring } from './editor-wiring-ass-manager.js';
export let MaweProjectFontCheck;
export function initMaweProjectFontCheck() {
  // 检查工程明确保存的字体；自动建立的默认轨道样式不要求用户安装字体。
  let serial = 0;
  let panel = null;
  // These are explicitly selected preview presets, not the default fallback.
  const previewFamilies = Object.freeze({
    yahei: ['Microsoft YaHei', 'PingFang SC'],
    hei: ['SimHei', 'Microsoft YaHei'],
    song: ['SimSun', 'Songti SC'],
    sans: ['Arial', 'Segoe UI'],
  });

  function projectNames() {
    const preview = MaweBoot.DATA.preview;
    const names = [preview?.subtitle?.font_family, preview?.extension_subtitle?.font_family];
    const styles = new Map((MaweBoot.DATA.styles || []).map(style => [style.id, style]));
    const cueStyles = new Map((MaweBoot.DATA.cue_styles || []).map(entry => [entry.id, entry.style]));
    for (const track of MaweBoot.DATA.tracks || []) {
      if (track.style && track.style.font_default !== true) names.push(styles.get(track.style.style_id)?.fontName);
      for (const segment of track.segments || []) names.push(cueStyles.get(segment.cue_style_id)?.fontName);
    }
    return [...new Set(names
      .filter(name => typeof name === 'string' && name.trim() && name.trim() !== 'default')
      .map(name => name.trim()))];
  }

  function close() {
    panel?.remove();
    panel = null;
  }

  function applyReplacements(replacements) {
    const preview = MaweBoot.DATA.preview;
    const main = preview?.subtitle?.font_family;
    const extension = preview?.extension_subtitle?.font_family;
    const nextMain = replacements.get(main?.trim());
    const nextExtension = replacements.get(extension?.trim());
    const history = MaweHistory.captureSegmentsRecord('替换工程字体');
    history.fontPreview = MaweHistory.snapshotPreviewState();
    let changed = Boolean(nextMain || nextExtension);
    const styles = new Map((MaweBoot.DATA.styles || []).map(style => [style.id, style]));
    const styleReplacements = new Map();
    for (const track of MaweBoot.DATA.tracks || []) {
      const style = track.style?.font_default === true ? null : styles.get(track.style?.style_id);
      const replacement = replacements.get(style?.fontName?.trim());
      if (replacement) { styleReplacements.set(style, replacement); track.style.forked = true; changed = true; }
    }
    for (const entry of MaweBoot.DATA.cue_styles || []) {
      const next = replacements.get(entry.style.fontName?.trim());
      if (next) {
        entry.style.fontName = next;
        delete entry.library_id;
        changed = true;
      }
    }
    for (const [style, replacement] of styleReplacements) style.fontName = replacement;
    if (!changed) return;
    if (nextMain) MaweAppearance.setSubtitleAppearance({ font_family: nextMain });
    if (nextExtension) MaweAppearance.setExtensionSubtitleAppearance({ font_family: nextExtension });
    MaweHistory.commitRecord(history);
    MaweState.markProjectDirty();
    MaweAssManagerWiring?.syncAssStyleManager?.();
    MaweAssCanvas?.clearCaches?.();
    MaweAssFrame?.notifyProjectChanged?.();
    MawePlaybackLoop.update();
    MaweProjectSave.updateProjectDirtyIndicator();
    MaweServerSave.scheduleAutoSave();
  }

  function show(result, generation) {
    close();
    const aliases = MaweAssFontAliases;
    panel = document.createElement('section');
    panel.className = 'project-font-check';
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', MAWE_I18N.t('ui.project.font.check'));
    panel.innerHTML = '<h2>工程字体检查</h2><div class="project-font-check-content"></div>'
      + '<div class="project-font-check-actions"><button type="button" data-action="retry">重新检查</button>'
      + '<button type="button" data-action="continue">暂时继续</button></div>';
    const content = panel.querySelector('.project-font-check-content');
    function paragraph(text) {
      const p = document.createElement('p');
      p.textContent = text;
      content.append(p);
    }
    function list(items) {
      const ul = document.createElement('ul');
      for (const item of items) {
        const li = document.createElement('li');
        li.textContent = item;
        ul.append(li);
      }
      content.append(ul);
    }
    if (!result.available) {
      paragraph(MaweBoot.SERVER_CONFIG?.assFontAliasesUrl
        ? '暂时无法检查本机字体。请检查本地编辑器服务后重试；当前字体可能回退。'
        : '便携模式无法检查本机字体。请在本地编辑器服务中打开工程后重查；当前字体可能回退。');
      panel.querySelector('[data-action="retry"]').hidden = !MaweBoot.SERVER_CONFIG?.assFontAliasesUrl;
    } else {
      if (result.legacy.length) {
        paragraph('发现旧字体名。确认替换后请检查字幕效果；不符合预期时可以撤销：');
        list(result.legacy.map(({ from, to }) => `${from} → ${to}`));
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = MAWE_I18N.t('ui.confirm.and.replace.old.names');
        button.addEventListener('click', () => {
          if (generation !== MaweState.projectLoadGeneration) return;
          applyReplacements(new Map(result.legacy.map(({ from, to }) => [from, to])));
          void check({ generation });
        });
        content.append(button);
      }
      if (result.missing.length) {
        paragraph('本机未匹配到以下工程字体。继续编辑时，预览或渲染可能回退到其他字体：');
        list(result.missing.map(name => previewFamilies[name] ? `${name}（${previewFamilies[name].join(' / ')}）` : name));
        paragraph('安装字体后可重新检查；也可以将这些名称统一替换为一个本机字体。');
        const input = document.createElement('input');
        input.type = 'text';
        input.setAttribute('aria-label', MAWE_I18N.t('ui.replace.with.a.local.font'));
        input.placeholder = MAWE_I18N.t('ui.enter.a.local.font.name');
        input.setAttribute('list', 'project-font-check-options');
        const options = document.createElement('datalist');
        options.id = 'project-font-check-options';
        for (const name of [...new Set(aliases.entries().map(entry => entry.canonical))]) {
          const option = document.createElement('option');
          option.value = name;
          options.append(option);
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = MAWE_I18N.t('ui.replace.missing.fonts');
        const error = document.createElement('p');
        error.setAttribute('role', 'status');
        button.addEventListener('click', () => {
          if (generation !== MaweState.projectLoadGeneration) return;
          const target = aliases.canonicalFor(input.value);
          if (!target) { error.textContent = MAWE_I18N.t('ui.choose.a.matching.local.font'); return; }
          applyReplacements(new Map(result.missing.map(name => [name, target])));
          void check({ generation });
        });
        content.append(input, options, button, error);
      }
    }
    panel.querySelector('[data-action="retry"]').addEventListener('click', event => {
      event.currentTarget.disabled = true;
      event.currentTarget.textContent = MAWE_I18N.t('ui.checking');
      void check({ generation, refresh: true });
    });
    panel.querySelector('[data-action="continue"]').addEventListener('click', () => {
      serial += 1;
      close();
    });
    document.body.append(panel);
  }

  async function check({ generation = MaweState.projectLoadGeneration, refresh = false } = {}) {
    const ticket = ++serial;
    if (!projectNames().length) { close(); return; }
    const aliases = MaweAssFontAliases;
    const available = await aliases.reload({ refresh });
    if (ticket !== serial || generation !== MaweState.projectLoadGeneration) return;
    const names = projectNames();
    if (!names.length) { close(); return; }
    if (!available) { show({ available: false }, generation); return; }
    const legacy = [];
    const missing = [];
    for (const name of names) {
      if (previewFamilies[name]) {
        if (!previewFamilies[name].some(candidate => aliases.canonicalFor(candidate))) missing.push(name);
        continue;
      }
      const canonical = aliases.canonicalFor(name);
      if (!canonical) missing.push(name);
      else if (aliases.isLegacy(name) && canonical !== name) legacy.push({ from: name, to: canonical });
    }
    if (legacy.length || missing.length) show({ available: true, legacy, missing }, generation);
    else close();
  }

  function schedule() {
    const generation = MaweState.projectLoadGeneration;
    const ticket = ++serial;
    close();
    // Let opening and the first paint complete before looking at font results.
    setTimeout(() => {
      if (ticket === serial && generation === MaweState.projectLoadGeneration) void check({ generation });
    }, 0);
  }
  MaweState.observeProjectLoad(() => { serial += 1; close(); });
  MaweProjectFontCheck = Object.freeze({ schedule });
}
