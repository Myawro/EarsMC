import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { createImage } from '../src/core/image.ts';
import { inflate } from '../src/core/inflate.ts';
import { decodePng, encodePng, isPng } from '../src/core/png.ts';
import { referencePng } from './helpers.ts';

function noise(n: number, seed = 1): Uint8Array {
  const out = new Uint8Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    out[i] = s >>> 24;
  }
  return out;
}

test('inflate matches zlib for stored, fixed and dynamic blocks', () => {
  const samples = [new Uint8Array(0), noise(10), noise(70000, 7), new Uint8Array(5000).fill(42),
    Uint8Array.from({ length: 30000 }, (_, i) => (i * i) % 251 & 0xf0)];
  for (const sample of samples) {
    for (const level of [0, 1, 6, 9]) {
      assert.deepEqual(inflate(deflateSync(sample, { level })), sample);
    }
  }
});

test('encodePng output decodes back to the same pixels, including low-alpha data', () => {
  const img = createImage(64, 64);
  img.data.set(noise(64 * 64 * 4, 3));
  const png = encodePng(img);
  assert.ok(isPng(png));
  const back = decodePng(png);
  assert.equal(back.width, 64);
  assert.equal(back.height, 64);
  assert.deepEqual(back.data, img.data);
});

test('decodePng handles every filter type', () => {
  const rgba = noise(20 * 16 * 4, 9);
  for (let filter = 0; filter <= 4; filter++) {
    const img = decodePng(referencePng(20, 16, rgba, filter, 9));
    assert.deepEqual(new Uint8Array(img.data), rgba, `filter ${filter}`);
  }
});

test('isPng rejects other data', () => {
  assert.equal(isPng(new Uint8Array([1, 2, 3])), false);
  assert.throws(() => decodePng(new Uint8Array(40)));
});
