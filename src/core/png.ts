import { inflate } from './inflate.ts';
import type { RgbaImage } from './image.ts';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIGNATURE[i]) return false;
  return true;
}

function u32(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Decode a PNG into straight 8-bit RGBA. Handles every colour type and bit
 * depth, tRNS and Adam7 interlacing; ancillary chunks are ignored. CRCs are not
 * verified (the bytes come from the site that is about to render them anyway).
 */
export function decodePng(bytes: Uint8Array): RgbaImage {
  if (!isPng(bytes)) throw new Error('png: bad signature');
  let pos = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | undefined;
  let trns: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  let idatLen = 0;
  let sawHeader = false;

  while (pos + 8 <= bytes.length) {
    const len = u32(bytes, pos);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const start = pos + 8;
    if (start + len > bytes.length) throw new Error('png: truncated chunk');
    const body = bytes.subarray(start, start + len);
    if (type === 'IHDR') {
      width = u32(body, 0);
      height = u32(body, 4);
      depth = body[8];
      colorType = body[9];
      interlace = body[12];
      sawHeader = true;
    } else if (type === 'PLTE') {
      palette = body;
    } else if (type === 'tRNS') {
      trns = body;
    } else if (type === 'IDAT') {
      idat.push(body);
      idatLen += len;
    } else if (type === 'IEND') {
      break;
    }
    pos = start + len + 4;
  }

  if (!sawHeader) throw new Error('png: missing IHDR');
  const channels = CHANNELS[colorType];
  if (!channels || ![1, 2, 4, 8, 16].includes(depth)) throw new Error('png: unsupported format');
  if (width === 0 || height === 0 || width > 8192 || height > 8192) throw new Error('png: unsupported size');
  if (colorType === 3 && !palette) throw new Error('png: missing palette');

  const packed = new Uint8Array(idatLen);
  let o = 0;
  for (const part of idat) {
    packed.set(part, o);
    o += part.length;
  }
  const raw = inflate(packed);

  const bitsPerPixel = channels * depth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const out = new Uint8Array(width * height * 4);
  const maxSample = (1 << depth) - 1;

  const trnsGray = trns && colorType === 0 && trns.length >= 2 ? (trns[0] << 8) | trns[1] : -1;
  const trnsRgb =
    trns && colorType === 2 && trns.length >= 6
      ? [(trns[0] << 8) | trns[1], (trns[2] << 8) | trns[3], (trns[4] << 8) | trns[5]]
      : undefined;

  const sample = (line: Uint8Array, index: number): number => {
    if (depth === 8) return line[index];
    if (depth === 16) return (line[index * 2] << 8) | line[index * 2 + 1];
    const bit = index * depth;
    return (line[bit >> 3] >> (8 - depth - (bit & 7))) & maxSample;
  };
  const to8 = (v: number): number => (depth === 8 ? v : depth === 16 ? v >> 8 : Math.round((v * 255) / maxSample));

  const writePixel = (line: Uint8Array, x: number, dx: number, dy: number): void => {
    const i = (dy * width + dx) * 4;
    switch (colorType) {
      case 0: {
        const g = sample(line, x);
        out[i] = out[i + 1] = out[i + 2] = to8(g);
        out[i + 3] = g === trnsGray ? 0 : 255;
        break;
      }
      case 2: {
        const r = sample(line, x * 3);
        const g = sample(line, x * 3 + 1);
        const b = sample(line, x * 3 + 2);
        out[i] = to8(r);
        out[i + 1] = to8(g);
        out[i + 2] = to8(b);
        out[i + 3] = trnsRgb && r === trnsRgb[0] && g === trnsRgb[1] && b === trnsRgb[2] ? 0 : 255;
        break;
      }
      case 3: {
        const p = sample(line, x);
        const pal = palette as Uint8Array;
        out[i] = pal[p * 3] ?? 0;
        out[i + 1] = pal[p * 3 + 1] ?? 0;
        out[i + 2] = pal[p * 3 + 2] ?? 0;
        out[i + 3] = trns && p < trns.length ? trns[p] : 255;
        break;
      }
      case 4: {
        out[i] = out[i + 1] = out[i + 2] = to8(sample(line, x * 2));
        out[i + 3] = to8(sample(line, x * 2 + 1));
        break;
      }
      default: {
        out[i] = to8(sample(line, x * 4));
        out[i + 1] = to8(sample(line, x * 4 + 1));
        out[i + 2] = to8(sample(line, x * 4 + 2));
        out[i + 3] = to8(sample(line, x * 4 + 3));
      }
    }
  };

  let rp = 0;
  const pass = (x0: number, y0: number, xs: number, ys: number): void => {
    const pw = Math.ceil((width - x0) / xs);
    const ph = Math.ceil((height - y0) / ys);
    if (pw <= 0 || ph <= 0) return;
    const stride = Math.ceil((pw * bitsPerPixel) / 8);
    let prev = new Uint8Array(stride);
    let cur = new Uint8Array(stride);
    for (let y = 0; y < ph; y++) {
      if (rp + 1 + stride > raw.length) throw new Error('png: not enough image data');
      const filter = raw[rp++];
      for (let i = 0; i < stride; i++) {
        const x = raw[rp + i];
        const a = i >= bpp ? cur[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        let v: number;
        switch (filter) {
          case 0: v = x; break;
          case 1: v = x + a; break;
          case 2: v = x + b; break;
          case 3: v = x + ((a + b) >> 1); break;
          case 4: v = x + paeth(a, b, c); break;
          default: throw new Error('png: bad filter');
        }
        cur[i] = v & 0xff;
      }
      rp += stride;
      for (let x = 0; x < pw; x++) writePixel(cur, x, x0 + x * xs, y0 + y * ys);
      const t = prev;
      prev = cur;
      cur = t;
    }
  };

  if (interlace === 0) {
    pass(0, 0, 1, 1);
  } else {
    pass(0, 0, 8, 8);
    pass(4, 0, 8, 8);
    pass(0, 4, 4, 8);
    pass(2, 0, 4, 4);
    pass(0, 2, 2, 4);
    pass(1, 0, 2, 2);
    pass(0, 1, 1, 2);
  }

  return { width, height, data: out };
}

let crcTable: Uint32Array | undefined;
function crc32(bytes: Uint8Array, start: number, end: number): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Encode straight RGBA as an uncompressed (stored-block) 8-bit RGBA PNG.
 * Used to hand processed skins back to viewers that only accept PNG bytes.
 */
export function encodePng(img: RgbaImage): Uint8Array {
  const { width, height, data } = img;
  const stride = width * 4 + 1;
  const rawLen = stride * height;
  const blocks = Math.max(1, Math.ceil(rawLen / 0xffff));
  const zLen = 2 + rawLen + blocks * 5 + 4;
  const total = 8 + 12 + 13 + 12 + zLen + 12;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set(SIGNATURE, 0);
  let p = 8;

  const chunk = (type: string, len: number, fill: (at: number) => void): void => {
    view.setUint32(p, len);
    for (let i = 0; i < 4; i++) out[p + 4 + i] = type.charCodeAt(i);
    fill(p + 8);
    view.setUint32(p + 8 + len, crc32(out, p + 4, p + 8 + len));
    p += 12 + len;
  };

  chunk('IHDR', 13, (at) => {
    view.setUint32(at, width);
    view.setUint32(at + 4, height);
    out[at + 8] = 8;
    out[at + 9] = 6;
  });

  chunk('IDAT', zLen, (at) => {
    const raw = new Uint8Array(rawLen);
    for (let y = 0; y < height; y++) {
      raw.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * stride + 1);
    }
    let a = 1;
    let b = 0;
    for (let i = 0; i < rawLen; i++) {
      a = (a + raw[i]) % 65521;
      b = (b + a) % 65521;
    }
    let q = at;
    out[q++] = 0x78;
    out[q++] = 0x01;
    for (let i = 0, off = 0; i < blocks; i++, off += 0xffff) {
      const n = Math.min(0xffff, rawLen - off);
      out[q++] = i === blocks - 1 ? 1 : 0;
      out[q++] = n & 0xff;
      out[q++] = n >> 8;
      out[q++] = ~n & 0xff;
      out[q++] = (~n >> 8) & 0xff;
      out.set(raw.subarray(off, off + n), q);
      q += n;
    }
    view.setUint32(q, ((b << 16) | a) >>> 0);
  });

  chunk('IEND', 0, () => {});
  return out;
}
