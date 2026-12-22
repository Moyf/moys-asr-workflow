import assert from 'node:assert/strict';
import test from 'node:test';
import { bindProjectPlaybackPosition, preferExplicitSeek, syncProjectPlaybackPrivacy } from '../web/editor/media/editor-project-playhead.js';

const stateKey = 'mawe.recent-playheads.v1';
class Player extends EventTarget {
  readyState = 0;
  duration = 10;
  currentTime = 0;
  tick(event) { this.dispatchEvent(new Event(event)); }
}
function fixture() {
  globalThis.window = new EventTarget();
  const values = new Map();
  const getStorage = () => ({
    getItem: (key) => values.get(key),
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  });
  return { values, getStorage };
}

test('recall is scoped to the exact project/media key and checked at the moment of seek or write', () => {
  const { values, getStorage } = fixture();
  let active = true;
  const old = new Player();
  bindProjectPlaybackPosition(old, 'old-project-key', () => active, assert.fail, getStorage);
  old.tick('loadedmetadata');
  old.currentTime = 2;
  old.tick('seeked');
  active = false;
  old.currentTime = 8;
  old.tick('seeked');
  assert.equal(JSON.parse(values.get(stateKey))[0].position, 2);
  const other = new Player();
  bindProjectPlaybackPosition(other, 'new-project-key', () => true, assert.fail, getStorage);
  other.tick('loadedmetadata');
  other.currentTime = 3;
  other.tick('pause');
  const renewed = new Player();
  bindProjectPlaybackPosition(renewed, 'old-project-key', () => true, (seek) => { renewed.currentTime = seek; }, getStorage);
  renewed.tick('loadedmetadata');
  assert.equal(renewed.currentTime, 2);
  assert.equal(JSON.parse(values.get(stateKey)).find((row) => row.key === 'new-project-key').position, 3);
  syncProjectPlaybackPrivacy(getStorage, true, '40');
  syncProjectPlaybackPrivacy(getStorage, false, '42');
  syncProjectPlaybackPrivacy(getStorage, true, '41');
  renewed.tick('seeked');
  other.tick('pause');
  assert.equal(values.has(stateKey), false);
  syncProjectPlaybackPrivacy(getStorage, true, '43');
  other.currentTime = 4;
  other.tick('seeked');
  assert.equal(JSON.parse(values.get(stateKey))[0].position, 4);
});

test('a different media length does not replay old seek even when the supplied key matches', () => {
  const { values, getStorage } = fixture();
  values.set(stateKey, JSON.stringify([{ key: 'same', position: 2, duration: 6 }]));
  const player = new Player();
  bindProjectPlaybackPosition(player, 'same', () => true, assert.fail, getStorage);
  player.tick('loadedmetadata');
  assert.equal(player.currentTime, 0);
});

test('unversioned failure to read policy suppresses older enabled sessions', () => {
  const { values, getStorage } = fixture();
  const player = new Player();
  syncProjectPlaybackPrivacy(getStorage, true, '50');
  bindProjectPlaybackPosition(player, 'same', () => true, assert.fail, getStorage);
  player.tick('loadedmetadata');
  player.currentTime = 2;
  player.tick('seeked');
  assert.equal(values.has(stateKey), true);
  syncProjectPlaybackPrivacy(getStorage, false, '0');
  syncProjectPlaybackPrivacy(getStorage, true, '50');
  player.tick('pause');
  assert.equal(values.has(stateKey), false);
  syncProjectPlaybackPrivacy(getStorage, true, '51');
  player.tick('pause');
  assert.equal(values.has(stateKey), true);
});

test('an explicit link seek takes priority over deferred position recall even at zero', async () => {
  for (const ready of [0, 2]) for (const position of [0, 0.625]) {
    const { values, getStorage } = fixture();
    values.set(stateKey, JSON.stringify([{ key: 'source', position: 3.5, duration: 10 }]));
    const player = new Player();
    player.readyState = ready;
    bindProjectPlaybackPosition(player, 'source', () => true, time => { player.currentTime = time; }, getStorage);
    preferExplicitSeek(player);
    player.currentTime = position;
    if (!ready) player.tick('loadedmetadata');
    await Promise.resolve();
    assert.equal(player.currentTime, position);
    player.currentTime = 4.5;
    player.tick('seeked');
    assert.equal(JSON.parse(values.get(stateKey))[0].position, 4.5);
  }
});
