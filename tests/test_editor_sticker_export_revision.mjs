import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { initModuleSource } from './helpers/init-module-source.mjs';
import { stickerRevisionFields, timelineHasSticker, stickerRevisionError } from '../web/editor/io/editor-sticker-revision.js';

test('captures the library revision only when a plan uses sticker paths', () => {
  const config = { stickerRevision: 'old_revision' };
  const timeline = { tracks: [{ metadata: { sticker_rel: 'folder/picture.png' } }] };
  const fields = stickerRevisionFields(config, timelineHasSticker(timeline));
  config.stickerRevision = 'new_revision';
  assert.deepEqual(fields, { stickerRevision: 'old_revision' });
  assert.notEqual(fields.stickerRevision, config.stickerRevision, 'a later library switch cannot update the request');
  assert.deepEqual(stickerRevisionFields(config, timelineHasSticker({ tracks: [] })), {});
  assert.deepEqual(stickerRevisionFields({}, true), {});
  assert.match(stickerRevisionError('sticker_revision_changed'), /表情包/);
  assert.match(stickerRevisionError('sticker_revision_changed', 'en'), /Reload/);
  assert.equal(stickerRevisionError('other_error'), null);
});

test('portable export sends the parsed timeline and only includes a revision for stickers', async () => {
  const mode = { value: 'portable', querySelector: () => ({}) };
  const requests = [], hints = [];
  let fail = false;
  const context = vm.createContext({ document: { getElementById: () => mode },
    MaweBoot: { SERVER_CONFIG: { canPortableStickerExport: true, portableStickerExportUrl: '/export', requestToken: 'token', stickerRevision: 'rev1' } },
    MaweHost: { server: { fetch: async (url, options) => { requests.push({ url, body: JSON.parse(options.body) });
      return { ok: !fail, json: async () => fail ? { ok: false, error: 'sticker_revision_changed' } : { ok: true, folderPath: 'out', stickerCount: 1 } }; } } },
    MaweInlineEdit: {}, MaweSettings: { EDITOR_SETTINGS: { stickerOtioExportMode: 'portable' } },
    MaweHint: { flashHint: (...args) => hints.push(args) }, MaweExportTimeline: {}, MAWE_I18N: { language: 'zh' },
    stickerRevisionFields, timelineHasSticker, stickerRevisionError, MaweStickerOtioExport: null,
  });
  vm.runInContext(initModuleSource('editor/io/editor-sticker-otio-export.js', { isolate: false }), context);
  const timeline = { tracks: [{ metadata: { sticker_rel: 'folder/picture.png', custom: 'kept' } }] };
  await context.MaweStickerOtioExport.exportStickerOtio('stickers', () => JSON.stringify(timeline), 'x.otio', 'desc');
  assert.deepEqual(requests[0], { url: '/export', body: { requestToken: 'token', kind: 'stickers', timeline, stickerRevision: 'rev1' } });
  await context.MaweStickerOtioExport.exportStickerOtio('stickers', () => JSON.stringify({ tracks: [] }), 'x.otio', 'desc');
  assert.deepEqual(requests[1].body, { requestToken: 'token', kind: 'stickers', timeline: { tracks: [] } });
  fail = true;
  await context.MaweStickerOtioExport.exportStickerOtio('stickers', () => JSON.stringify(timeline), 'x.otio', 'desc');
  assert.match(hints.at(-1)[0], /表情包素材库已变化/);
  assert.equal(hints.at(-1)[1], 'warning');
});
