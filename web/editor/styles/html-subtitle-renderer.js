// The editor's HTML style controls, playback layer and exports use source pixels.
export const HTML_STYLE_PRESETS = [
  { name: '半透明底板', x: 50, y: 91, width: 85, size: 44, align: 'center',
    font: '', bold: true, color: '#ffffff', background: '#171b22', opacity: 65, radius: 12 },
  { name: '左侧标题卡', x: 33, y: 88, width: 56, size: 48, align: 'left',
    font: '', bold: true, color: '#fff0cd', background: '#172b2e', opacity: 90, radius: 4 },
  { name: '透明文字', x: 50, y: 91, width: 85, size: 50, align: 'center',
    font: '', bold: true, color: '#ffffff', background: '#000000', opacity: 0, radius: 0 },
];
export const HTML_STYLE_RANGES = { x: [0, 100], y: [5, 100], width: [15, 100], size: [12, 150],
  opacity: [0, 100], radius: [0, 100] };
export const MAX_STYLE_IMAGE_CHARS = 4 * 1024 * 1024;

export function normalizeHtmlStyle(raw) {
  const { name: _, ...defaults } = HTML_STYLE_PRESETS[0];
  const style = { ...defaults, enabled: raw?.enabled === true };
  for (const [field, [min, max]] of Object.entries(HTML_STYLE_RANGES)) {
    if (Number.isFinite(raw?.[field])) style[field] = Math.min(max, Math.max(min, Math.round(raw[field])));
  }
  for (const field of ['color', 'background']) {
    if (typeof raw?.[field] === 'string' && /^#[\da-f]{6}$/i.test(raw[field])) style[field] = raw[field];
  }
  if (['left', 'center', 'right'].includes(raw?.align)) style.align = raw.align;
  if (typeof raw?.bold === 'boolean') style.bold = raw.bold;
  if (typeof raw?.font === 'string') style.font = raw.font.replace(/["\\\u0000-\u001f]/g, '').slice(0, 128);
  const imageName = typeof raw?.imageName === 'string' ? raw.imageName.slice(0, 150) : '';
  const imageData = raw?.imageData;
  return {
    ...style, imageName,
    imageData: imageName && typeof imageData === 'string' && imageData.length <= MAX_STYLE_IMAGE_CHARS
      && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(imageData) ? imageData : '',
  };
}

export function htmlSubtitleTimeline(cues) {
  const edges = new Map([[0, []]]);
  cues.forEach(({ start, end, text }, index) => {
    if (!text.trim() || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= Math.max(0, start)) return;
    for (const [stamp, visible] of [[Math.max(0, start), true], [end, false]]) {
      if (!edges.has(stamp)) edges.set(stamp, []);
      edges.get(stamp).push({ index, visible });
    }
  });
  const active = new Set();
  const frames = [];
  const ids = new Map();
  const states = [];
  for (const [stamp, changes] of [...edges].sort(([a], [b]) => a - b)) {
    for (const { index, visible } of changes) {
      if (visible) active.add(index);
      else active.delete(index);
    }
    const texts = [...active].sort((a, b) => a - b).map(index => cues[index].text);
    const key = JSON.stringify(texts);
    if (!ids.has(key)) {
      ids.set(key, frames.length);
      frames.push(texts);
    }
    const id = ids.get(key);
    if (!states.length || states.at(-1)[1] !== id) states.push([stamp, id]);
  }
  return { frames, states };
}

const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;

function wrapLine(ctx, line, maxWidth) {
  if (ctx.measureText(line).width <= maxWidth) return [line];
  const lines = [];
  let current = '';
  const characters = graphemes ? Array.from(graphemes.segment(line), part => part.segment) : Array.from(line);
  for (const character of characters) {
    if (current && ctx.measureText(current + character).width > maxWidth) {
      lines.push(current.trimEnd());
      current = '';
    }
    if (current || character.trim()) current += character;
  }
  if (current) lines.push(current);
  return lines;
}

export function drawHtmlSubtitles(canvas, width, height, style, texts, image) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  if (!texts.length) return;

  const scale = height / 1080;
  const size = Math.max(1, style.size * scale);
  const font = style.font ? `"${style.font}", ` : '';
  ctx.font = `${style.bold ? 700 : 400} ${size}px ${font}"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif`;
  const boxWidth = width * style.width / 100;
  const padding = Math.min(size * .55, boxWidth / 5);
  const lines = texts.flatMap(text => text.split(/\r\n?|\n/).flatMap(line => wrapLine(ctx, line, boxWidth - padding * 2)));
  const lineHeight = size * 1.28;
  const boxHeight = padding * 2 + lines.length * lineHeight;
  const left = Math.max(0, Math.min(width - boxWidth, width * style.x / 100 - boxWidth / 2));
  const bottom = height * style.y / 100;
  const top = bottom - boxHeight;

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(left, top, boxWidth, boxHeight, style.radius * scale);
  ctx.clip();
  ctx.globalAlpha = style.opacity / 100;
  ctx.fillStyle = style.background;
  ctx.fillRect(left, top, boxWidth, boxHeight);
  if (image) {
    const cover = Math.max(boxWidth / image.naturalWidth, boxHeight / image.naturalHeight);
    const w = image.naturalWidth * cover;
    const h = image.naturalHeight * cover;
    // Apply the same opacity to the finished background, including its image.
    ctx.clearRect(left, top, boxWidth, boxHeight);
    ctx.drawImage(image, left + (boxWidth - w) / 2, top + (boxHeight - h) / 2, w, h);
  }
  ctx.globalAlpha = 1;
  ctx.textAlign = style.align;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = style.color;
  const x = style.align === 'left' ? left + padding : style.align === 'right' ? left + boxWidth - padding : left + boxWidth / 2;
  lines.forEach((line, index) => {
    ctx.fillText(line, x, top + padding + (index + .5) * lineHeight, boxWidth - padding * 2);
  });
  ctx.restore();
}

export function htmlSubtitlePng(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('无法生成 HTML 字幕 PNG')), 'image/png');
  });
}
