import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweSettingsPanels } from '../ui/editor-settings-panels.js';
import { MaweSpeakerLabels } from './editor-speaker-labels.js';
import { MaweColors } from './editor-colors.js';
import { MaweShortcuts } from '../cues/editor-shortcuts.js';
import { MaweState } from '../state/editor-state.js';
export let MaweSpeakerManager;
import { MAWE_I18N } from '../../shared/editor-i18n.js';

export function initMaweSpeakerManager() {
  const ui = (zh, en) => MAWE_I18N?.language === 'en' ? en : (MAWE_I18N?.translateText?.(zh) ?? zh);
  let projectEpoch, colorPicked = false;
  let controls, panel, list, empty, toggle, extended, newName, newColor, slotList, modeHint;
  const rows = new Map();
  const slots = new Map();
  const peopleOptions = new WeakMap();

  function element(tag, className = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }
  function text(tag, zh, en, className = '') {
    const node = element(tag, className);
    node.dataset.speakerI18nZh = zh;
    node.dataset.speakerI18nEn = en;
    node.textContent = ui(zh, en);
    return node;
  }
  function button(zh, en, action) {
    const node = text('button', zh, en);
    node.type = 'button';
    node.addEventListener('click', () => perform(action));
    return node;
  }
  function field(zh, en, input) {
    const label = element('label');
    label.append(text('span', zh, en), input);
    return label;
  }
  function perform(action) {
    try { return action(); }
    catch (error) {
      MaweHint.flashHint(error?.message || String(error), 'warning');
      sync();
      return false;
    }
  }
  function option(value, label) {
    const node = document.createElement('option');
    node.value = value;
    if (value) node.dataset.speakerProjectContent = '';
    node.textContent = label;
    return node;
  }
  function personLabel(speaker) {
    return `${speaker.name || ui('未命名', 'Unnamed')}（${speaker.id}）`;
  }
  function fillPeople(select, sourceId = null, expanded = document.activeElement === select) {
    const people = MaweBoot.DATA.speakers || [];
    const slot = select.dataset.speakerShortcut;
    const selected = slot ? MaweBoot.DATA.speaker_shortcuts?.[slot] || '' : select.value;
    const placeholder = slot ? ui('空槽：首次使用时创建', 'Empty: create on first use')
      : ui('选择目标说话人', 'Choose a target speaker');
    // Keep small rosters available. A closed picker in a large project only
    // needs its current choice, including when a slot was rebound by a merge.
    const choices = expanded || people.length <= slots.size
      ? (slot ? people : people.filter(other => other.id !== sourceId))
      : selected ? people.filter(other => other.id === selected && other.id !== sourceId) : [];
    const signature = JSON.stringify([choices.map(s => [s.id, s.name]), placeholder, MAWE_I18N?.language]);
    if (peopleOptions.get(select) !== signature) {
      select.replaceChildren(option('', placeholder), ...choices.map(speaker => option(speaker.id, personLabel(speaker))));
      peopleOptions.set(select, signature);
    }
    if (select.value !== selected) select.value = choices.some(speaker => speaker.id === selected) ? selected : '';
  }
  function peoplePicker(sourceId = null) {
    const select = element('select');
    const expand = () => fillPeople(select, sourceId, true);
    select.addEventListener('pointerdown', expand);
    select.addEventListener('focus', expand);
    select.addEventListener('blur', () => fillPeople(select, sourceId, false));
    return select;
  }
  function makeRow(speaker) {
    const row = element('div', 'speaker-manager-row');
    row.dataset.speakerId = speaker.id;
    const name = element('input'); name.type = 'text'; name.maxLength = 64; name.autocomplete = 'off';
    name.dataset.speakerField = 'name';
    name.addEventListener('change', () => perform(() => MaweSpeakerLabels.updateIdentity(speaker.id, { name: name.value })));
    const color = element('input'); color.type = 'color'; color.dataset.speakerField = 'color';
    color.addEventListener('change', () => perform(() => MaweSpeakerLabels.updateIdentity(speaker.id, { color: color.value })));
    const mergeTarget = peoplePicker(speaker.id); mergeTarget.dataset.speakerField = 'merge-target';
    const mergeButton = button('合并身份', 'Merge identities', () => {
      if (!mergeTarget.value) return false;
      return MaweSpeakerLabels.mergeIdentities([speaker.id], mergeTarget.value);
    });
    mergeTarget.addEventListener('change', () => { mergeButton.disabled = !mergeTarget.value; });
    const count = element('small', 'editor-settings-hint');
    const hex = element('input');
    hex.type = 'text'; hex.maxLength = 7; hex.spellcheck = false; hex.dataset.speakerField = 'hex';
    hex.addEventListener('change', () => {
      if (!/^#[0-9a-f]{6}$/i.test(hex.value)) {
        hex.value = color.value;
        MaweHint.flashHint(MAWE_I18N.t('ui.invalid.color.use.a.hexadecimal.value.in.rrggbb.format'), 'warning');
        return;
      }
      perform(() => MaweSpeakerLabels.updateIdentity(speaker.id, { color: hex.value }));
    });
    const actions = element('div', 'speaker-manager-actions');
    actions.append(field('合并到', 'Merge into', mergeTarget), mergeButton);
    const tint = element('div', 'speaker-tint');
    tint.append(field('显示颜色', 'Display color', color), hex);
    row.append(field('姓名', 'Name', name), tint, count, actions);
    list.append(row);
    const record = { row, name, color, hex, mergeTarget, mergeButton, count };
    rows.set(speaker.id, record);
    return record;
  }
  function mount() {
    if (panel) return true;
    const original = document.getElementById('subtitle-speaker-mapping-enabled');
    const owner = original?.closest('label');
    if (!owner) return false;
    const separator = document.getElementById('subtitle-speaker-label-separator')?.closest('label');
    const oldList = separator?.closest('.subtitle-speaker-label-list');
    if (separator && oldList) oldList.after(separator);
    original.setAttribute('aria-label', ui('用颜色分配说话人', 'Use colors to assign speakers'));
    for (const child of [...owner.childNodes]) if (child.nodeType === Node.TEXT_NODE) child.remove();
    owner.append(text('span', '用颜色分配说话人', 'Use colors to assign speakers'));
    owner.title = ui('开启后，色块和数字键分配说话人；关闭后用于普通颜色标记。',
      'Color buttons and number keys assign speakers when enabled, or ordinary color marks when disabled.');
    controls = element('div', 'speaker-project-controls'); controls.id = 'speaker-project-controls';
    extended = element('input'); extended.type = 'checkbox'; extended.id = 'speaker-palette-extended';
    extended.addEventListener('change', () => perform(() => MaweSpeakerLabels.setPaletteSize(extended.checked ? 9 : 5)));
    toggle = button('管理说话人', 'Manage speakers', () => panel.hidden ? open() : close());
    toggle.id = 'speaker-manager-toggle'; toggle.setAttribute('aria-controls', 'speaker-manager');
    controls.append(field('扩展为 9 色', 'Expand to 9 colors', extended), toggle);
    owner.after(controls);
    panel = element('section', 'speaker-manager'); panel.id = 'speaker-manager'; panel.hidden = true;
    panel.setAttribute('aria-labelledby', 'speaker-manager-title');
    const heading = text('strong', '说话人管理', 'Speaker management'); heading.id = 'speaker-manager-title';
    const add = element('div', 'speaker-manager-add');
    newName = element('input'); newName.type = 'text'; newName.maxLength = 64; newName.id = 'speaker-new-name';
    newColor = element('input'); newColor.type = 'color'; newColor.id = 'speaker-new-color'; newColor.addEventListener('input', () => { colorPicked = true; });
    const create = button('新增说话人', 'Add speaker', () => {
      const created = MaweSpeakerLabels.createIdentity({ ...(newName.value ? { name: newName.value } : {}), color: newColor.value });
      newName.value = '';
      colorPicked = false;
      suggestColor();
      rows.get(created.id)?.name.focus();
      return created;
    });
    create.id = 'speaker-add';
    newName.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing && !event.repeat && event.keyCode !== 229) {
        event.preventDefault();
        create.click();
      }
    });
    add.append(field('姓名', 'Name', newName), field('显示颜色', 'Display color', newColor), create);
    empty = text('small', '尚无说话人。可新增，或选择字幕后按数字键创建。',
      'No speakers yet. Add one here, or select subtitles and press a number key.', 'editor-settings-hint');
    list = element('div', 'speaker-manager-list'); list.id = 'speaker-manager-list';
    slotList = element('div', 'speaker-manager-slots'); slotList.id = 'speaker-manager-slots';
    for (let slot = 1; slot <= 9; slot++) {
      const select = peoplePicker(); select.dataset.speakerShortcut = String(slot);
      select.addEventListener('change', () => perform(() => MaweSpeakerLabels.bindShortcut(slot, select.value || null)));
      const label = element('label'); const title = element('kbd');
      const dot = element('i', 'speaker-slot-dot'); label.append(title, dot, select); slotList.append(label);
      slots.set(slot, { label, title, dot, select });
    }
    modeHint = element('small', 'editor-settings-hint');
    panel.append(heading, add, empty, list, text('strong', '快捷槽位', 'Number-key shortcuts'), modeHint, slotList,
      text('small', '同名或同色仍是不同的人。合并身份会统一各轨归属与快捷槽位，可撤销。',
        'Matching names or colors do not merge people. Merging identities updates every track and shortcut and can be undone.', 'editor-settings-hint'));
    controls.after(panel);
    return true;
  }
  function suggestColor() {
    const people = MaweBoot.DATA.speakers || [];
    const used = new Set(people.map(person => person.color.toLowerCase()));
    const palette = MaweColors.ACTIVE_COLOR_PALETTE;
    newColor.value = (palette.find(color => !used.has(color.value)) || palette[people.length % palette.length]).value;
  }
  function sync({ opening = false } = {}) {
    if (!mount()) return;
    const project = MaweBoot.DATA;
    const people = project.speakers || [];
    extended.checked = project.palette_size === 9;
    extended.setAttribute('aria-label', ui('扩展为 9 色', 'Expand to 9 colors'));
    const mode = /** @type {HTMLInputElement} */ (document.getElementById('subtitle-speaker-mapping-enabled'));
    mode.checked = project.annotation_mode === 'speaker';
    mode.setAttribute('aria-label', ui('用颜色分配说话人', 'Use colors to assign speakers'));
    mode.closest('label').title = ui('开启后，色块和数字键分配说话人；关闭后用于普通颜色标记。',
      'Color buttons and number keys assign speakers when enabled, or ordinary color marks when disabled.');
    newName.placeholder = MAWE_I18N.t('ui.leave.blank.for.an.automatic.name');
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    if (projectEpoch !== MaweState.projectEpoch) {
      projectEpoch = MaweState.projectEpoch;
      newName.value = '';
      colorPicked = false;
      list.replaceChildren();
      rows.clear();
    }
    controls.querySelector('span').textContent = ui('扩展为 9 色', 'Expand to 9 colors');
    toggle.textContent = ui('管理说话人', 'Manage speakers');
    if (panel.hidden || (!opening && panel.closest('[aria-hidden="true"]'))) return;
    modeHint.hidden = mode.checked;
    modeHint.textContent = MAWE_I18N.t('ui.speaker.mode.hint');
    if (!colorPicked) suggestColor();
    const counts = new Map();
    for (const track of project.tracks) for (const cue of track.segments) {
      if (cue.speaker) counts.set(cue.speaker, (counts.get(cue.speaker) || 0) + 1);
    }
    const known = new Map(people.map(s => [s.id, s]));
    for (const [id, record] of rows) if (!known.has(id)) { record.row.remove(); rows.delete(id); }
    empty.hidden = people.length > 0;
    people.forEach((speaker, index) => {
      const record = rows.get(speaker.id) || makeRow(speaker);
      if (list.children[index] !== record.row) list.insertBefore(record.row, list.children[index] || null);
      if (document.activeElement !== record.name && record.name.value !== speaker.name) record.name.value = speaker.name;
      if (document.activeElement !== record.color && record.color.value !== speaker.color) record.color.value = speaker.color;
      if (document.activeElement !== record.hex && record.hex.value !== speaker.color) record.hex.value = speaker.color;
      const languageChanged = record.language !== MAWE_I18N.language;
      if (record.index !== index || languageChanged) {
        record.name.setAttribute('aria-label', MAWE_I18N.t('ui.speaker.manager.name', index + 1));
        record.color.setAttribute('aria-label', MAWE_I18N.t('ui.speaker.manager.color', index + 1));
        record.hex.setAttribute('aria-label', record.color.getAttribute('aria-label') + ' HEX');
        record.mergeTarget.setAttribute('aria-label', MAWE_I18N.t('ui.speaker.manager.merge', index + 1));
        record.index = index;
        record.language = MAWE_I18N.language;
      }
      const count = counts.get(speaker.id) || 0;
      if (record.total !== count || languageChanged) {
        record.count.textContent = MAWE_I18N.t('ui.speaker.manager.count', count);
        record.mergeButton.title = MAWE_I18N.t('ui.speaker.manager.merge.info', count);
        record.total = count;
      }
      fillPeople(record.mergeTarget, speaker.id);
      record.mergeButton.disabled = !record.mergeTarget.value;
      record.mergeTarget.closest('.speaker-manager-actions').hidden = people.length < 2;
    });
    for (const [slot, record] of slots) {
      const saved = project.speaker_shortcuts?.[String(slot)] || '';
      const folded = slot > (project.palette_size === 9 ? 9 : 5);
      record.label.hidden = folded && !saved;
      const binding = MaweShortcuts.shortcutLabel('color-' + slot);
      record.title.textContent = binding === String(slot) ? binding : `${slot} · ${binding || '—'}`;
      record.dot.style.backgroundColor = known.get(saved)?.color || MaweColors.COLOR_PALETTE[slot - 1].value;
      record.label.classList.toggle('folded', folded);
      record.title.textContent += folded ? ui('（已收起）', ' (collapsed)') : '';
      fillPeople(record.select);
      record.select.setAttribute('aria-label', MAWE_I18N.t('ui.speaker.manager.slot', slot));
    }
    const settings = document.getElementById('subtitle-speaker-settings');
    settings.querySelectorAll('[data-speaker-i18n-zh]').forEach(node => {
      const label = ui(/** @type {HTMLElement} */ (node).dataset.speakerI18nZh, /** @type {HTMLElement} */ (node).dataset.speakerI18nEn);
      if (node.textContent !== label) node.textContent = label;
    });
  }
  function open() {
    if (!mount()) return false;
    MaweSettingsPanels?.openEditorSettingsAtTab?.('editor-settings-tab-project-color', { focus: false });
    panel.hidden = false;
    sync();
    newName.focus();
    return true;
  }
  function close() {
    if (!panel) return;
    panel.hidden = true; toggle.setAttribute('aria-expanded', 'false'); toggle.focus();
  }
  MaweSpeakerManager = Object.freeze({ sync, open, close });


  document.addEventListener('mawe:languagechange', () => sync());
  document.addEventListener('mawe:shortcutchange', () => sync());
  sync();
}
