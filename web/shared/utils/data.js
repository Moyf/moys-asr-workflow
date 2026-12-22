// data: private helpers; dependencies are injected by editor-utils.js.
export function createUtilsModule(dependencies) {
  'use strict';

  const PROJECT_SCHEMA = dependencies.PROJECT_TRACKS_SCHEMA;


  function supportsProjectSchema(project) {
    if (!project || typeof project !== 'object' || Array.isArray(project)) return false;
    return project.schema === undefined
      || ['moy.asr.project.v1', 'moy.asr.project.v1.5', 'moy.asr.project.v2', PROJECT_SCHEMA].includes(project.schema);
  }


  function countTextUnits(text) {
    const normalized = String(text || '').replace(/\r\n?/g, '').replace(/\n/g, '');
    let total = 0;
    for (const ch of normalized) total += ch.codePointAt(0) < 256 ? 0.5 : 1;
    return total;
  }


  function clampInteger(value, fallback, minimum, maximum) {
    const rounded = Math.round(Number(value));
    return Math.min(maximum, Math.max(minimum, Number.isFinite(rounded) ? rounded : fallback));
  }


  // Strict optional per-cue ASS overrides. Empty objects are canonical
  // absence; imported coordinates remain untouched until the user edits them.
  function normalizeAssOverride(value) {
    if (value === undefined) return undefined;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('assOverride must be an object');
    const result = {};
    if (Object.hasOwn(value, 'an')) throw new TypeError('assOverride.an is not supported; use global style alignment');
    if (Object.hasOwn(value, 'scale')) {
      if (typeof value.scale !== 'number' || !Number.isFinite(value.scale) || value.scale < 0.1 || value.scale > 5) {
        throw new TypeError('assOverride.scale must be a finite number from 0.1 to 5');
      }
      const scale = Number(value.scale.toFixed(2));
      if (scale !== 1) result.scale = scale;
    }
    if (Object.hasOwn(value, 'pos')) {
      if (!value.pos || typeof value.pos !== 'object' || Array.isArray(value.pos)
        || typeof value.pos.x !== 'number' || typeof value.pos.y !== 'number'
        || !Number.isFinite(value.pos.x) || !Number.isFinite(value.pos.y)) throw new TypeError('assOverride.pos requires finite numeric x/y');
      result.pos = { x: value.pos.x, y: value.pos.y };
    }
    return Object.keys(result).length ? result : undefined;
  }

  function stableId(value) {
    const id = String(value == null ? '' : value).trim();
    return id && Array.from(id).length <= 160 ? id : '';
  }


  function ensureStableSegmentIds(segments, prefix = 'segment') {
    const source = Array.isArray(segments) ? segments : [];
    // Reserve every valid explicit ID first. This keeps the browser's repair
    // result identical to maw.project._normalize_stable_ids when a generated
    // ID would otherwise collide with a later explicit one.
    const reserved = new Set(source
      .map((segment) => stableId(segment?.id))
      .filter(Boolean));
    const used = new Set();
    let changed = 0;
    source.forEach((segment, index) => {
      if (!segment || typeof segment !== 'object') return;
      let id = stableId(segment.id);
      if (!id || used.has(id)) {
        const base = `${Array.from(prefix).slice(0, 140).join('')}-${String(index + 1).padStart(3, '0')}`;
        id = base;
        let suffix = 2;
        while (used.has(id) || (id !== base && reserved.has(id))) {
          id = `${base}-${suffix++}`;
        }
        if (reserved.has(id)) {
          id = `${base}-generated`;
          suffix = 2;
          while (used.has(id) || reserved.has(id)) {
            id = `${base}-generated-${suffix++}`;
          }
        }
        segment.id = id;
        changed++;
      } else if (segment.id !== id) {
        segment.id = id;
        changed++;
      }
      used.add(id);
    });
    return changed;
  }


  function uniqueStableSegmentId(segments, baseId, fallbackPrefix = 'segment') {
    const used = new Set((Array.isArray(segments) ? segments : [])
      .map((segment) => stableId(segment?.id)).filter(Boolean));
    const base = stableId(baseId) || `${Array.from(fallbackPrefix).slice(0, 140).join('')}-new`;
    if (!used.has(base)) return base;
    let suffix = 2;
    const withSuffix = number => {
      const tail = `-${number}`;
      return Array.from(base).slice(0, 160 - tail.length).join('') + tail;
    };
    let candidate = withSuffix(suffix);
    while (used.has(candidate)) candidate = withSuffix(++suffix);
    return candidate;
  }


  function detectSubtitleSplitMode(text, language = '') {
    const value = `${String(language || '')} ${String(text || '')}`;
    return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/u.test(value)
      ? 'continuous' : 'word';
  }


  function effectiveColorName(segment, segments, project = dependencies.getProject?.()) {
    const group = project?.subtitle_groups?.color?.find((entry) => entry.id === segment?.color_group_id);
    if (typeof group?.value?.name === 'string' && group.value.name) return group.value.name;
    const direct = segment?.color?.name;
    if (typeof direct === 'string' && direct) return direct;
    const reference = segment?.color_ref;
    const headName = Number.isInteger(reference?.headIdx)
      ? segments?.[reference.headIdx]?.color?.name
      : null;
    if (typeof headName === 'string' && headName) return headName;
    return typeof reference?.name === 'string' && reference.name ? reference.name : null;
  }


  function cloneJsonValue(value, onSerialized = undefined) {
    if (value === undefined) return undefined;
    let json, clone;
    try {
      json = JSON.stringify(value);
      clone = JSON.parse(json);
    } catch (_) { return null; }
    if (typeof onSerialized === 'function') onSerialized(json);
    return clone;
  }

  return Object.freeze({ PROJECT_SCHEMA, normalizeAssOverride, clampInteger, cloneJsonValue, countTextUnits, detectSubtitleSplitMode, effectiveColorName, ensureStableSegmentIds, stableId, supportsProjectSchema, uniqueStableSegmentId });
}
