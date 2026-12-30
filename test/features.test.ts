import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createImage, getArgb, setArgb } from '../src/core/image.ts';
import { encodePng } from '../src/core/png.ts';
import { loadEarsSkin, loadEarsSkinFromPng } from '../src/core/skin.ts';
import { MAGIC, makeV0Skin } from './helpers.ts';

test('a skin without the magic pixel is not an Ears skin', () => {
  const img = createImage(64, 64);
  img.data.fill(255);
  assert.equal(loadEarsSkin(img), null);
  assert.equal(loadEarsSkin(createImage(64, 32)), null);
});

test('v0: all-default skin has no features', () => {
  const ears = loadEarsSkin(makeV0Skin({}));
  assert.ok(ears);
  const f = ears.features;
  assert.equal(f.dataVersion, 0);
  assert.equal(f.earMode, 'above'); // blue in the ear slot means "above"
  assert.equal(f.tailMode, 'down');
  assert.equal(f.tailSegments, 0);
  assert.equal(f.snoutWidth, 0);
  assert.equal(f.wingMode, 'none');
  assert.equal(f.legMode, 'plantigrade');
  assert.equal(f.emissive, false);
  assert.equal(ears.bodyModified, false);
});

test('v0: ears, anchor, protrusions, tail, snout and chest are read from their pixels', () => {
  const ears = loadEarsSkin(makeV0Skin({
    1: MAGIC.cyan, // around
    2: MAGIC.green, // front
    3: MAGIC.cyan, // claws and horn
    4: MAGIC.purple, // up
    5: 0x40c080, // bends; alpha 255 -> first bend 0
    6: 0x060301, // snout 6x3x1
    7: 0x400200, // chest 0.5, snout offset 2
  }));
  assert.ok(ears);
  const f = ears.features;
  assert.equal(f.earMode, 'around');
  assert.equal(f.earAnchor, 'front');
  assert.equal(f.claws, true);
  assert.equal(f.horn, true);
  assert.equal(f.halo, false);
  assert.equal(f.tailMode, 'up');
  assert.equal(f.tailSegments, 4);
  assert.equal(f.tailBends[0], 0);
  assert.ok(f.tailBends[1] < 0 && f.tailBends[2] > 0 && f.tailBends[3] > 0);
  assert.deepEqual([f.snoutWidth, f.snoutHeight, f.snoutDepth, f.snoutOffset], [6, 3, 1, 2]);
  assert.equal(f.chestSize, 0.5);
  assert.equal(f.capeEnabled, false);
});

test('v0: wings without an Alfalfa wing texture are dropped', () => {
  const ears = loadEarsSkin(makeV0Skin({ 8: MAGIC.pink }));
  assert.ok(ears);
  assert.equal(ears.features.wingMode, 'none');
  assert.equal(ears.textures.wing, undefined);
});

test('digitigrade legs move the leg pixels out of the body skin', () => {
  const ears = loadEarsSkin(makeV0Skin({ 11: MAGIC.pink }));
  assert.ok(ears);
  assert.equal(ears.features.legMode, 'digitigradeFull');
  assert.equal(ears.bodyModified, true);
  assert.ok(ears.textures.displacedSkin);
  // right leg front face
  assert.equal(getArgb(ears.bodySkin, 5, 25) >>> 24, 0);
  assert.equal(getArgb(ears.textures.displacedSkin, 5, 25), 0xff808080);
  // torso is untouched
  assert.equal(getArgb(ears.bodySkin, 22, 25), 0xff808080);
});

test('emissive pixels are split by palette', () => {
  const img = makeV0Skin({ 10: MAGIC.orange });
  for (let x = 52; x < 56; x++) for (let y = 32; y < 36; y++) setArgb(img, x, y, 0);
  setArgb(img, 52, 32, 0xff00ffee); // palette entry
  setArgb(img, 10, 10, 0xff00ffee); // glowing pixel on the face
  const ears = loadEarsSkin(img);
  assert.ok(ears);
  assert.equal(ears.features.emissive, true);
  assert.ok(ears.textures.emissiveSkin);
  assert.equal(getArgb(ears.textures.emissiveSkin, 10, 10), 0xff00ffee);
  assert.equal(getArgb(ears.textures.emissiveSkin, 11, 10), 0);
  assert.equal(getArgb(ears.textures.skin, 10, 10), 0);
  assert.equal(getArgb(ears.bodySkin, 10, 10), 0xff00ffee);
});

test('the pipeline works from PNG bytes', () => {
  const ears = loadEarsSkinFromPng(encodePng(makeV0Skin({ 1: MAGIC.orange })));
  assert.ok(ears);
  assert.equal(ears.features.earMode, 'floppy');
  assert.equal(loadEarsSkinFromPng(new Uint8Array(10)), null);
});
