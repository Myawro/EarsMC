import { crc32, deflateSync } from 'node:zlib';
import { createImage, setArgb, type RgbaImage } from '../src/core/image.ts';

export const MAGIC = {
  blue: 0x3f23d8, green: 0x23d848, red: 0xd82350, purple: 0xb923d8, cyan: 0x23d8c6,
  orange: 0xd87823, pink: 0xd823b7, purple2: 0xd823ff, white: 0xfefdf2, gray: 0x5e605a,
} as const;

/** A fully opaque grey 64x64 skin with the given v0 data pixels (index -> RGB) in the 4x4 block at (0,32). */
export function makeV0Skin(pixels: Record<number, number>): RgbaImage {
  const img = createImage(64, 64);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) setArgb(img, x, y, 0xff808080);
  for (let i = 0; i < 16; i++) setArgb(img, i % 4, 32 + (i >> 2), 0xff000000 | MAGIC.blue);
  for (const [idx, rgb] of Object.entries(pixels)) {
    const i = Number(idx);
    setArgb(img, i % 4, 32 + (i >> 2), (0xff000000 | rgb) >>> 0);
  }
  return img;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Compressing PNG encoder built on zlib, with a per-row filter type. */
export function referencePng(width: number, height: number, rgba: Uint8Array, filter: number, level: number): Uint8Array {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    raw[row] = filter;
    for (let i = 0; i < stride; i++) {
      const cur = rgba[y * stride + i];
      const a = i >= 4 ? rgba[y * stride + i - 4] : 0;
      const b = y > 0 ? rgba[(y - 1) * stride + i] : 0;
      const c = i >= 4 && y > 0 ? rgba[(y - 1) * stride + i - 4] : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      raw[row + 1 + i] = (cur - pred) & 0xff;
    }
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const parts = [
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level })),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
