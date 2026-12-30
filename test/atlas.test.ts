import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RgbaImage } from '../src/core/image.ts';
import type { Quad } from '../src/core/render.ts';
import { buildAtlas, texelRect } from '../src/sites/shared/three-ears.ts';

/** Every texel gets a colour that names its position. */
function numbered(width: number, height: number): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set([x, y, 7, 255], (y * width + x) * 4);
  }
  return { width, height, data } as RgbaImage;
}

const texel = (img: RgbaImage, x: number, y: number): number[] => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 2));

test('texelRect finds the texels a quad covers, whatever its orientation', () => {
  const img = numbered(64, 64);
  // Rotated and flipped: corners listed in an arbitrary order.
  const uvs = new Float32Array([32 / 64, 8 / 64, 24 / 64, 8 / 64, 24 / 64, 20 / 64, 32 / 64, 20 / 64]);
  assert.deepEqual(texelRect({ uvs } as Quad, img), [24, 8, 8, 12]);
});

test('buildAtlas gives each rectangle a cell surrounded by its own edge texels', () => {
  const img = numbered(16, 16);
  const rects = new Set(['2,3,4,2', '0,0,16,1', '9,9,1,5', '2,3,4,2']);
  const pad = 2;
  const atlas = buildAtlas(img, rects, pad);
  const { width, height } = atlas.image;
  assert.equal(Math.log2(width) % 1, 0);
  assert.equal(Math.log2(height) % 1, 0);
  assert.equal(atlas.cells.size, 3);

  const owner = new Int32Array(width * height).fill(-1);
  let index = 0;
  for (const key of rects) {
    const [x, y, w, h] = key.split(',').map(Number);
    const [cx, cy] = atlas.cells.get(key) as [number, number];
    for (let j = 0; j < h + pad * 2; j++) {
      for (let i = 0; i < w + pad * 2; i++) {
        const at = (cy + j) * width + cx + i;
        assert.equal(owner[at], -1, `cells overlap at ${cx + i},${cy + j}`);
        owner[at] = index;
        const sx = x + Math.min(w - 1, Math.max(0, i - pad));
        const sy = y + Math.min(h - 1, Math.max(0, j - pad));
        assert.deepEqual(texel(atlas.image, cx + i, cy + j), [sx, sy], `cell ${key} at ${i},${j}`);
      }
    }
    index++;
  }
});
