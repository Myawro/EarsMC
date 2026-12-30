// Alfalfa: extra data stored in the alpha channel of forced-opaque skin areas.
// Ported from Ears by unascribed and contributors (MIT): Alfalfa.java.

import type { RgbaImage } from './image.ts';

type Rect = readonly [x1: number, y1: number, x2: number, y2: number];

/** Forced-opaque portions of the skin, minus the front of the head. */
const ENCODE_REGIONS: readonly Rect[] = [
  [8, 0, 24, 8],
  [0, 8, 8, 16],
  [16, 8, 32, 16],
  [4, 16, 12, 20],
  [20, 16, 36, 20],
  [44, 16, 52, 20],
  [0, 20, 56, 32],
  [20, 48, 28, 52],
  [36, 48, 44, 52],
  [16, 52, 48, 64],
];

const PREDEF_KEYS = ['END', 'wing', 'erase', 'cape'];

export interface AlfalfaData {
  version: number;
  entries: Map<string, Uint8Array>;
}

export const NO_ALFALFA: AlfalfaData = { version: 0, entries: new Map() };

/** Parse the Alfalfa container (magic, version, key/value entries). */
export function parseAlfalfaBytes(bytes: Uint8Array): AlfalfaData {
  let p = 0;
  const u8 = (): number => {
    if (p >= bytes.length) throw new RangeError('end of data');
    return bytes[p++];
  };
  try {
    const magic = ((u8() << 24) | (u8() << 16) | (u8() << 8) | u8()) >>> 0;
    if (magic !== 0xea1fa1fa) return NO_ALFALFA;
    const version = u8();
    if (version !== 1) return NO_ALFALFA;
    const entries = new Map<string, Uint8Array>();
    for (;;) {
      let key: string;
      const first = u8();
      if (first < 64) {
        key = PREDEF_KEYS[first] ?? `!unk${first}`;
      } else {
        key = String.fromCharCode(first);
        for (;;) {
          const b = u8();
          key += String.fromCharCode(b & 0x7f);
          if (b & 0x80) break;
        }
      }
      if (key === 'END') break;
      const parts: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const len = u8();
        if (p + len > bytes.length) throw new RangeError('end of data');
        parts.push(bytes.subarray(p, p + len));
        p += len;
        total += len;
        if (len !== 255) break;
      }
      const value = new Uint8Array(total);
      let o = 0;
      for (const part of parts) {
        value.set(part, o);
        o += part.length;
      }
      entries.set(key, value);
    }
    return { version, entries };
  } catch {
    return NO_ALFALFA;
  }
}

/**
 * Read Alfalfa data from a raw (unprocessed) 64x64 skin. Each non-transparent
 * pixel of the encode regions contributes 7 bits, least significant first; the
 * resulting big integer, written big-endian, is the container.
 */
export function readAlfalfa(img: RgbaImage): AlfalfaData {
  if (img.width !== 64 || img.height !== 64) return NO_ALFALFA;
  const d = img.data;
  // 1632 encode pixels * 7 bits = 1428 bytes.
  const le = new Uint8Array(1428 + 1);
  let read = 0;
  let any = false;
  for (const [x1, y1, x2, y2] of ENCODE_REGIONS) {
    for (let x = x1; x < x2; x++) {
      for (let y = y1; y < y2; y++) {
        const a = d[(y * 64 + x) * 4 + 3];
        if (a === 0) continue;
        const v = 0x7f - (a & 0x7f);
        if (v !== 0) {
          any = true;
          const bit = read * 7;
          const shifted = v << (bit & 7);
          le[bit >> 3] |= shifted & 0xff;
          le[(bit >> 3) + 1] |= shifted >> 8;
        }
        read++;
      }
    }
  }
  if (!any) return NO_ALFALFA;
  let top = le.length - 1;
  while (top > 0 && le[top] === 0) top--;
  const be = new Uint8Array(top + 1);
  for (let i = 0; i <= top; i++) be[i] = le[top - i];
  return parseAlfalfaBytes(be);
}

/** Serialise entries into the Alfalfa container format. */
export function encodeAlfalfaBytes(entries: ReadonlyMap<string, Uint8Array>): Uint8Array {
  const out: number[] = [0xea, 0x1f, 0xa1, 0xfa, 1];
  for (const [key, value] of entries) {
    const predef = PREDEF_KEYS.indexOf(key);
    if (predef > 0) {
      out.push(predef);
    } else {
      if (key.length < 2 || key.charCodeAt(0) < 64) throw new RangeError(`unsupported Alfalfa key: ${key}`);
      for (let i = 0; i < key.length; i++) out.push((key.charCodeAt(i) & 0x7f) | (i > 0 && i === key.length - 1 ? 0x80 : 0));
    }
    let p = 0;
    for (;;) {
      const len = Math.min(255, value.length - p);
      out.push(len);
      for (let i = 0; i < len; i++) out.push(value[p + i]);
      p += len;
      if (len !== 255) break;
    }
  }
  out.push(0);
  return Uint8Array.from(out);
}

/**
 * Store entries in the alpha channel of a 64x64 skin, the inverse of
 * `readAlfalfa`. Every pixel of the encode regions becomes opaque to the
 * vanilla game (alpha >= 128). Throws when the data does not fit.
 */
export function writeAlfalfa(img: RgbaImage, entries: ReadonlyMap<string, Uint8Array>): void {
  if (img.width !== 64 || img.height !== 64) throw new RangeError('Alfalfa needs a 64x64 skin');
  const be = encodeAlfalfaBytes(entries);
  if (be.length > 1428) throw new RangeError(`Alfalfa data too large: ${be.length} > 1428 bytes`);
  const le = new Uint8Array(1428 + 2);
  for (let i = 0; i < be.length; i++) le[i] = be[be.length - 1 - i];
  const d = img.data;
  let written = 0;
  for (const [x1, y1, x2, y2] of ENCODE_REGIONS) {
    for (let x = x1; x < x2; x++) {
      for (let y = y1; y < y2; y++) {
        const bit = written * 7;
        const v = ((le[bit >> 3] | (le[(bit >> 3) + 1] << 8)) >> (bit & 7)) & 0x7f;
        d[(y * 64 + x) * 4 + 3] = 0x80 | (0x7f - v);
        written++;
      }
    }
  }
}
