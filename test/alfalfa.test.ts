import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeAlfalfaBytes, parseAlfalfaBytes, readAlfalfa, writeAlfalfa } from '../src/core/alfalfa.ts';
import { createImage, getArgb } from '../src/core/image.ts';
import { loadEarsSkin } from '../src/core/skin.ts';
import { MAGIC, makeV0Skin, referencePng } from './helpers.ts';

function texture(w: number, h: number, argb: number): Uint8Array {
  const img = createImage(w, h);
  for (let i = 0; i < w * h; i++) img.data.set([(argb >> 16) & 255, (argb >> 8) & 255, argb & 255, argb >>> 24], i * 4);
  return referencePng(w, h, img.data, 0, 9);
}

test('container round-trips, including values needing several chunks', () => {
  const entries = new Map<string, Uint8Array>([
    ['wing', Uint8Array.from({ length: 255 }, (_, i) => i)],
    ['erase', Uint8Array.from({ length: 600 }, (_, i) => (i * 7) & 255)],
    ['custom', Uint8Array.of(1, 2, 3)],
    ['cape', new Uint8Array(0)],
  ]);
  const back = parseAlfalfaBytes(encodeAlfalfaBytes(entries));
  assert.equal(back.version, 1);
  assert.deepEqual([...back.entries.keys()], [...entries.keys()]);
  for (const [k, v] of entries) assert.deepEqual(back.entries.get(k), v);
});

test('data written into a skin is read back and hidden from the body', () => {
  const img = makeV0Skin({ 8: MAGIC.pink, 7: 0x000010 });
  assert.equal(readAlfalfa(img).entries.size, 0);
  const wing = texture(20, 16, 0xff3366ff);
  const cape = texture(20, 16, 0xffaa2222);
  writeAlfalfa(img, new Map([['wing', wing], ['cape', cape]]));
  assert.deepEqual(readAlfalfa(img).entries.get('wing'), wing);

  const ears = loadEarsSkin(img);
  assert.ok(ears);
  assert.equal(ears.features.wingMode, 'symmetricDual');
  assert.equal(ears.features.capeEnabled, true);
  assert.equal(getArgb(ears.textures.wing!, 3, 3), 0xff3366ff);
  assert.equal(getArgb(ears.textures.cape!, 3, 3), 0xffaa2222);
  // the encoded alpha must not leak into what gets drawn
  assert.equal(getArgb(ears.textures.skin, 20, 25), 0xff808080);
  assert.equal(getArgb(ears.bodySkin, 20, 25), 0xff808080);
});

test('erase regions cut holes into the body', () => {
  const img = makeV0Skin({});
  // one rectangle: x=40 y=8 w=4 h=2 (hat front), packed as 6+6+5+5 bits
  const bits = (40 << 16) | (8 << 10) | (3 << 5) | 1;
  writeAlfalfa(img, new Map([['erase', Uint8Array.of(bits >> 14, (bits >> 6) & 255, (bits << 2) & 255)]]));
  const ears = loadEarsSkin(img);
  assert.ok(ears);
  assert.equal(ears.bodyModified, true);
  assert.equal(getArgb(ears.bodySkin, 41, 9), 0);
  assert.equal(getArgb(ears.bodySkin, 44, 9), 0xff808080);
});

test('oversized data is rejected', () => {
  assert.throws(() => writeAlfalfa(makeV0Skin({}), new Map([['wing', new Uint8Array(1500)]])));
});
