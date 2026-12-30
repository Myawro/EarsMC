// Ears feature model and parsers.
// Ported from Ears by unascribed and contributors (MIT), see THIRD_PARTY.md:
// EarsFeaturesParser.java, EarsFeaturesParserV0.java, EarsFeaturesParserV1.java, V0.java.

import { getArgb, type RgbaImage } from './image.ts';

export const EAR_MODES = ['none', 'above', 'sides', 'behind', 'around', 'floppy', 'cross', 'out', 'tall', 'tallCross'] as const;
export type EarMode = (typeof EAR_MODES)[number];

export const EAR_ANCHORS = ['center', 'front', 'back'] as const;
export type EarAnchor = (typeof EAR_ANCHORS)[number];

export const TAIL_MODES = ['none', 'down', 'back', 'up', 'vertical', 'cross', 'crossOverlap', 'star', 'starOverlap'] as const;
export type TailMode = (typeof TAIL_MODES)[number];

export const WING_MODES = ['none', 'symmetricDual', 'symmetricSingle', 'asymmetricL', 'asymmetricR', 'asymmetricDual', 'flat'] as const;
export type WingMode = (typeof WING_MODES)[number];

export const WING_ANIMATION_MODES = ['normal', 'none', 'noFlight'] as const;
export type WingAnimationMode = (typeof WING_ANIMATION_MODES)[number];

export const LEG_MODES = ['plantigrade', 'digitigradePartial', 'digitigradeFull'] as const;
export type LegMode = (typeof LEG_MODES)[number];

export const PROTRUSIONS = ['none', 'horn', 'claws', 'clawsAndHorn', 'halo', 'doubleHalo', 'clawsAndHalo', 'clawsAndDoubleHalo'] as const;
export type Protrusions = (typeof PROTRUSIONS)[number];

export interface EarsFeatures {
  /** 0 = pixel-wise magic colours, 1 = bit-packed binary. */
  dataVersion: 0 | 1;
  earMode: EarMode;
  earAnchor: EarAnchor;
  protrusions: Protrusions;
  claws: boolean;
  horn: boolean;
  halo: boolean;
  doubleHalo: boolean;
  tailMode: TailMode;
  tailSegments: number;
  /** Degrees. */
  tailBends: [number, number, number, number];
  snoutOffset: number;
  snoutWidth: number;
  snoutHeight: number;
  snoutDepth: number;
  /** 0..1 */
  chestSize: number;
  wingMode: WingMode;
  wingAnimationMode: WingAnimationMode;
  capeEnabled: boolean;
  emissive: boolean;
  legMode: LegMode;
  animateTail: boolean;
  swapJacketBackAndTail: boolean;
}

export const V0_MAGIC = 0x3f23d8;
export const V1_MAGIC = 0xea2501;

type Magic = 'blue' | 'green' | 'red' | 'purple' | 'cyan' | 'orange' | 'pink' | 'purple2' | 'white' | 'gray';

const MAGIC_PIXELS: Record<number, Magic> = {
  0x3f23d8: 'blue',
  0x23d848: 'green',
  0xd82350: 'red',
  0xb923d8: 'purple',
  0x23d8c6: 'cyan',
  0xd87823: 'orange',
  0xd823b7: 'pink',
  0xd823ff: 'purple2',
  0xfefdf2: 'white',
  0x5e605a: 'gray',
};

const EAR_MODE_LK: Partial<Record<Magic, EarMode>> = {
  red: 'none', blue: 'above', green: 'sides', purple: 'behind', cyan: 'around',
  orange: 'floppy', pink: 'cross', purple2: 'out', white: 'tall', gray: 'tallCross',
};
const EAR_ANCHOR_LK: Partial<Record<Magic, EarAnchor>> = { blue: 'center', green: 'front', red: 'back' };
const PROTRUSIONS_LK: Partial<Record<Magic, Protrusions>> = {
  blue: 'none', red: 'none', green: 'claws', purple: 'horn', cyan: 'clawsAndHorn',
  white: 'halo', gray: 'doubleHalo', purple2: 'clawsAndHalo', pink: 'clawsAndDoubleHalo',
};
const TAIL_MODE_LK: Partial<Record<Magic, TailMode>> = {
  red: 'none', blue: 'down', green: 'back', purple: 'up', orange: 'vertical',
  pink: 'cross', purple2: 'crossOverlap', white: 'star', gray: 'starOverlap',
};
const WING_MODE_LK: Partial<Record<Magic, WingMode>> = {
  blue: 'none', red: 'none', pink: 'symmetricDual', green: 'symmetricSingle',
  cyan: 'asymmetricL', orange: 'asymmetricR', purple: 'asymmetricDual', purple2: 'flat',
};
const LEG_MODE_LK: Partial<Record<Magic, LegMode>> = { blue: 'plantigrade', green: 'digitigradePartial', pink: 'digitigradeFull' };
const WING_ANIM_MODE_LK: Partial<Record<Magic, WingAnimationMode>> = { blue: 'normal', red: 'none', green: 'noFlight' };

function withProtrusions(f: Omit<EarsFeatures, 'claws' | 'horn' | 'halo' | 'doubleHalo'>): EarsFeatures {
  const p = f.protrusions;
  return {
    ...f,
    claws: p === 'claws' || p === 'clawsAndHorn' || p === 'clawsAndHalo' || p === 'clawsAndDoubleHalo',
    horn: p === 'horn' || p === 'clawsAndHorn',
    halo: p === 'halo' || p === 'clawsAndHalo',
    doubleHalo: p === 'doubleHalo' || p === 'clawsAndDoubleHalo',
  };
}

/** Pixel value to -1..1 with 0 mapped to exactly 0, so a black pixel means "all zero". */
function pxValToUnit(i: number): number {
  if (i === 0) return 0;
  let j = i - 128;
  if (j < 0) j -= 1;
  if (j >= 0) j += 1;
  return j / 128;
}

function parseV0(img: RgbaImage): EarsFeatures {
  const pixel = (idx: number): number => getArgb(img, idx % 4, 32 + (idx >> 2));
  const magic = (idx: number): Magic | undefined => MAGIC_PIXELS[pixel(idx) & 0xffffff];
  const lookup = <T>(idx: number, lk: Partial<Record<Magic, T>>, def: T): T => {
    const m = magic(idx);
    return (m && lk[m]) ?? def;
  };

  const earMode = lookup(1, EAR_MODE_LK, 'none');
  const earAnchor = earMode !== 'none' && earMode !== 'behind' ? lookup(2, EAR_ANCHOR_LK, 'center') : 'center';
  const protrusions = lookup(3, PROTRUSIONS_LK, 'none');
  const tailMode = lookup(4, TAIL_MODE_LK, 'none');

  const tailBend = pixel(5);
  const tailBends: [number, number, number, number] = [0, 0, 0, 0];
  let tailSegments = 0;
  if (magic(5) !== 'blue') {
    tailSegments = 1;
    tailBends[0] = pxValToUnit(255 - (tailBend >>> 24)) * 90;
    tailBends[1] = pxValToUnit((tailBend >> 16) & 0xff) * 90;
    tailBends[2] = pxValToUnit((tailBend >> 8) & 0xff) * 90;
    tailBends[3] = pxValToUnit(tailBend & 0xff) * 90;
    if (tailBends[1] !== 0) {
      tailSegments++;
      if (tailBends[2] !== 0) {
        tailSegments++;
        if (tailBends[3] !== 0) tailSegments++;
      }
    }
  }

  const snout = pixel(6);
  const etc = pixel(7);
  let snoutOffset = 0;
  let snoutWidth = 0;
  let snoutHeight = 0;
  let snoutDepth = 0;
  if (magic(6) !== 'blue') {
    snoutOffset = (etc >> 8) & 0xff;
    snoutWidth = (snout >> 16) & 0xff;
    snoutHeight = (snout >> 8) & 0xff;
    snoutDepth = snout & 0xff;
    if (snoutOffset > 8 - snoutHeight) snoutOffset = 8 - snoutHeight;
    if (snoutWidth > 7) snoutWidth = 7;
    if (snoutHeight > 4) snoutHeight = 4;
    if (snoutDepth > 8) snoutDepth = 8;
  }

  let chestSize = 0;
  let capeEnabled = false;
  if (magic(7) !== 'blue') {
    chestSize = Math.min(1, ((etc >> 16) & 0xff) / 128);
    capeEnabled = (etc & 16) !== 0;
  }

  const wingMode = lookup(8, WING_MODE_LK, 'none');
  const wingAnimationMode = lookup(9, WING_ANIM_MODE_LK, 'normal');
  const emissive = magic(10) === 'orange';
  const legMode = lookup(11, LEG_MODE_LK, 'plantigrade');

  const bitflags = pixel(12) & 0xffffff;
  let animateTail = true;
  let swapJacketBackAndTail = false;
  if (bitflags !== V0_MAGIC) {
    animateTail = (bitflags & 1) !== 0;
    swapJacketBackAndTail = (bitflags & 2) !== 0;
  }

  return withProtrusions({
    dataVersion: 0, earMode, earAnchor, protrusions, tailMode, tailSegments, tailBends,
    snoutOffset, snoutWidth, snoutHeight, snoutDepth, chestSize, wingMode, wingAnimationMode,
    capeEnabled, emissive, legMode, animateTail, swapJacketBackAndTail,
  });
}

/** MSB-first bit reader; reads past the end throw, like the reference BitInputStream. */
export class BitReader {
  private readonly bytes: Uint8Array;
  private pos = 0;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }
  get remainingBits(): number {
    return this.bytes.length * 8 - this.pos;
  }
  read(bits: number): number {
    let result = 0;
    for (let i = 0; i < bits; i++) {
      if (this.pos >= this.bytes.length * 8) throw new RangeError('end of data');
      const byte = this.bytes[this.pos >> 3];
      result = (result << 1) | ((byte >> (7 - (this.pos & 7))) & 1);
      this.pos++;
    }
    return result;
  }
  readBoolean(): boolean {
    return this.read(1) === 1;
  }
  /** Sign-and-magnitude value scaled to -1..1. */
  readSamUnit(bits: number): number {
    const negative = this.readBoolean();
    const v = this.read(bits) / ((1 << bits) - 1);
    return negative ? -v : v;
  }
  readUnit(bits: number): number {
    return this.read(bits) / ((1 << bits) - 1);
  }
}

function byOrdinal<T>(values: readonly T[], ordinal: number, def: T): T {
  return ordinal >= 0 && ordinal < values.length ? values[ordinal] : def;
}

export function parseV1Bytes(bytes: Uint8Array): EarsFeatures | null {
  try {
    const bis = new BitReader(bytes);
    const ver = bis.read(8);
    const ears = bis.read(6);
    let earMode: EarMode = 'none';
    let earAnchor: EarAnchor = 'center';
    if (ears !== 0) {
      earMode = byOrdinal(EAR_MODES, Math.floor((ears - 1) / 3) + 1, 'none');
      earAnchor = byOrdinal(EAR_ANCHORS, (ears - 1) % 3, 'center');
    }
    let protrusionsI = bis.read(2);
    const tailI = bis.read(3);
    let tailSegments = 0;
    const tailBends: [number, number, number, number] = [0, 0, 0, 0];
    if (tailI !== 0) {
      tailSegments = bis.read(2) + 1;
      tailBends[0] = bis.readSamUnit(6) * 90;
      tailBends[1] = tailSegments > 1 ? bis.readSamUnit(6) * 90 : 0;
      tailBends[2] = tailSegments > 2 ? bis.readSamUnit(6) * 90 : 0;
      tailBends[3] = tailSegments > 3 ? bis.readSamUnit(6) * 90 : 0;
    }
    let snoutOffset = 0;
    const snoutWidth = bis.read(3);
    let snoutHeight = 0;
    let snoutDepth = 0;
    if (snoutWidth > 0) {
      snoutHeight = bis.read(2) + 1;
      snoutDepth = bis.read(3) + 1;
      snoutOffset = bis.read(3);
      if (snoutOffset > 8 - snoutHeight) snoutOffset = 8 - snoutHeight;
    }
    const chestSize = bis.readUnit(5);
    const wingMode = byOrdinal(WING_MODES, bis.read(3), 'none');
    const animateWings = wingMode === 'none' ? false : bis.readBoolean();
    const capeEnabled = bis.readBoolean();
    const emissive = bis.readBoolean();
    let tailMode: TailMode;
    if (ver >= 1 && tailI === 7) {
      tailMode = byOrdinal(TAIL_MODES, bis.read(3) + tailI, 'none');
    } else {
      tailMode = byOrdinal(TAIL_MODES, tailI, 'none');
    }
    let wingAnimationMode: WingAnimationMode = animateWings ? 'normal' : 'none';
    let legMode: LegMode = 'plantigrade';
    let animateTail = true;
    let swapJacketBackAndTail = false;
    if (ver >= 2) {
      legMode = byOrdinal(LEG_MODES, bis.read(3), 'plantigrade');
      if (wingMode !== 'none') {
        wingAnimationMode = byOrdinal(WING_ANIMATION_MODES, bis.read(3), wingAnimationMode);
      }
      animateTail = bis.readBoolean();
      swapJacketBackAndTail = bis.readBoolean();
    }
    if (ver >= 3) {
      protrusionsI |= bis.read(2) << 2;
    }
    const protrusions = byOrdinal(PROTRUSIONS, protrusionsI, 'none');
    return withProtrusions({
      dataVersion: 1, earMode, earAnchor, protrusions, tailMode, tailSegments, tailBends,
      snoutOffset, snoutWidth, snoutHeight, snoutDepth, chestSize, wingMode, wingAnimationMode,
      capeEnabled, emissive, legMode, animateTail, swapJacketBackAndTail,
    });
  } catch {
    return null;
  }
}

function parseV1(img: RgbaImage): EarsFeatures | null {
  const data = new Uint8Array(45);
  let o = 0;
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      if (x === 0 && y === 0) continue;
      const c = getArgb(img, x, 32 + y);
      data[o++] = (c >> 16) & 0xff;
      data[o++] = (c >> 8) & 0xff;
      data[o++] = c & 0xff;
    }
  }
  return parseV1Bytes(data);
}

/** Cheap check: does this skin carry an Ears header at all? */
export function hasEarsMagic(img: RgbaImage): boolean {
  if (img.width !== 64 || img.height !== 64) return false;
  const first = getArgb(img, 0, 32) & 0xffffff;
  return first === V0_MAGIC || first === V1_MAGIC;
}

/** Decode the Ears configuration from the magic pixels of a 64x64 skin; null when absent. */
export function parseFeatures(img: RgbaImage): EarsFeatures | null {
  if (img.width !== 64 || img.height !== 64) return null;
  const first = getArgb(img, 0, 32) & 0xffffff;
  if (first === V0_MAGIC) return parseV0(img);
  if (first === V1_MAGIC) return parseV1(img);
  return null;
}
