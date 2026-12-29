// Capture only the active library version; never add it to project data.
export function stickerRevisionFields(config, usesStickers) {
  const revision = config?.stickerRevision;
  return usesStickers && typeof revision === 'string' && revision ? { stickerRevision: revision } : {};
}

export function timelineHasSticker(value) {
  if (!value || typeof value !== 'object') return false;
  if (typeof value.sticker_rel === 'string' && value.sticker_rel.trim()) return true;
  return Object.values(value).some(timelineHasSticker);
}

export function stickerRevisionError(reason, language = 'zh') {
  if (reason !== 'sticker_revision_changed') return null;
  return language === 'en' ? 'The sticker library changed. Reload the library and try again.'
    : '表情包素材库已变化，请重新读取素材库后重试。';
}
