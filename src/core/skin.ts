// Skin preprocessing pipeline: Alfalfa, erase regions, digitigrade leg
// displacement, jacket/tail swap, forced-opaque regions and the emissive split.
// Ported from Ears by unascribed and contributors (MIT): EarsCommon.java
// (preprocessSkin, carefullyStripAlpha) and EarsFeaturesParser.java (detect).

import { NO_ALFALFA, readAlfalfa, type AlfalfaData } from './alfalfa.ts';
import { BitReader, parseFeatures, type EarsFeatures } from './features.ts';
import { cloneImage, createImage, getArgb, isBlank, setArgb, type RgbaImage } from './image.ts';
import { decodePng } from './png.ts';

type Rect = readonly [x1: number, y1: number, x2: number, y2: number, flag?: boolean];
const ofSize = (x: number, y: number, w: number, h: number, flag = false): Rect => [x, y, x + w, y + h, flag];

/** Areas of a 64x64 skin whose translucency the vanilla skin loader removes. */
export const FORCED_OPAQUE_REGIONS: readonly Rect[] = [
  [8, 0, 24, 8],
  [0, 8, 32, 16],
  [4, 16, 12, 20],
  [20, 16, 36, 20],
  [44, 16, 52, 20],
  [0, 20, 56, 32],
  [20, 48, 28, 52],
  [36, 48, 44, 52],
  [16, 52, 48, 64],
];

/** Displaced when partial digitigrade legs are enabled; flag = force opaque. */
export const LEG_BOTTOM_HALF_REGIONS: readonly Rect[] = [
  ofSize(24, 48, 4, 4, true), // left leg bottom
  ofSize(16, 58, 16, 6, true), // left leg
  ofSize(8, 16, 4, 4, true), // right leg bottom
  ofSize(0, 26, 16, 6, true), // right leg
  ofSize(8, 32, 4, 4), // right leg pant bottom
  ofSize(0, 42, 16, 6), // right leg pant
  ofSize(8, 48, 4, 4), // left leg pant bottom
  ofSize(0, 58, 16, 6), // left leg pant
];

/** Displaced when full digitigrade legs are enabled; flag = force opaque. */
export const LEG_REGIONS: readonly Rect[] = [
  ofSize(20, 48, 8, 4, true), // left leg pole
  ofSize(16, 52, 16, 12, true), // left leg
  ofSize(4, 16, 8, 4, true), // right leg pole
  ofSize(0, 20, 16, 12, true), // right leg
  ofSize(4, 32, 8, 4), // right leg pant pole
  ofSize(0, 36, 16, 12), // right leg pant
  ofSize(4, 48, 8, 4), // left leg pant pole
  ofSize(0, 52, 16, 12), // left leg pant
];

export type TexSource =
  | 'skin'
  | 'wing'
  | 'cape'
  | 'emissiveSkin'
  | 'emissiveWing'
  | 'displacedSkin'
  | 'emissiveDisplacedSkin';

export const TEX_SIZE: Record<TexSource, readonly [number, number]> = {
  skin: [64, 64],
  wing: [20, 16],
  cape: [20, 16],
  emissiveSkin: [64, 64],
  emissiveWing: [20, 16],
  displacedSkin: [64, 64],
  emissiveDisplacedSkin: [64, 64],
};

export interface EarsSkin {
  features: EarsFeatures;
  alfalfa: AlfalfaData;
  /** Textures the Ears geometry samples from. `skin` always exists. */
  textures: Partial<Record<TexSource, RgbaImage>> & { skin: RgbaImage };
  /**
   * The skin as the vanilla player model should see it: erase regions applied,
   * displaced leg pixels removed, jacket/tail swapped. Unlike `textures.skin`
   * the emissive pixels are still present, so a site's own body rendering keeps
   * its normal look and the emissive layer is drawn on top of it.
   */
  bodySkin: RgbaImage;
  /** True when `bodySkin` differs from the uploaded skin in a way the site's body must reflect. */
  bodyModified: boolean;
}

function eachPixel(rect: Rect, fn: (x: number, y: number) => void): void {
  const x2 = Math.min(rect[2], 64);
  const y2 = Math.min(rect[3], 64);
  for (let x = rect[0]; x < x2; x++) for (let y = rect[1]; y < y2; y++) fn(x, y);
}

function forceOpaque(img: RgbaImage, regions: readonly Rect[]): void {
  for (const rect of regions) eachPixel(rect, (x, y) => (img.data[(y * 64 + x) * 4 + 3] = 255));
}

function applyErase(img: RgbaImage, erase: Uint8Array): boolean {
  const bits = new BitReader(erase);
  let any = false;
  try {
    for (;;) {
      const x = bits.read(6);
      const y = bits.read(6);
      const w = bits.read(5) + 1;
      const h = bits.read(5) + 1;
      eachPixel([x, y, x + w, y + h], (px, py) => setArgb(img, px, py, 0));
      any = true;
    }
  } catch {
    // End of data terminates the list, as in the reference implementation.
  }
  return any;
}

function swapJacketBackAndTail(img: RgbaImage): void {
  const tailX = 56;
  const tailY = 16;
  const jacketX = 32;
  const jacketY = 36;
  const tail: number[] = [];
  for (let x = 0; x < 8; x++) for (let y = 0; y < 12; y++) tail.push(getArgb(img, tailX + x, tailY + y));
  for (let x = 0; x < 8; x++) {
    for (let y = 0; y < 12; y++) setArgb(img, tailX + x, tailY + y, getArgb(img, jacketX + x, jacketY + (11 - y)));
  }
  for (let x = 0; x < 8; x++) for (let y = 0; y < 12; y++) setArgb(img, jacketX + x, jacketY + y, tail[x * 12 + y]);
}

function tryDecode(png: Uint8Array | undefined): RgbaImage | null {
  if (!png) return null;
  try {
    return decodePng(png);
  } catch {
    return null;
  }
}

function auxTexture(png: Uint8Array | undefined, allowLegacyWing: boolean): RgbaImage | null {
  const img = tryDecode(png);
  if (!img) return null;
  if (img.width === 20 && img.height === 16) return img;
  if (allowLegacyWing && img.width === 12 && img.height === 12) {
    // Legacy 12x12 wings are drawn two pixels down on the 20x16 canvas.
    const out = createImage(20, 16);
    for (let x = 0; x < 12; x++) for (let y = 0; y < 12; y++) setArgb(out, x, y + 2, getArgb(img, x, y));
    return out;
  }
  return null;
}

/** Move pixels whose RGB is in the palette to a new image, leaving the rest behind. */
function splitEmissive(img: RgbaImage, palette: Set<number>): RgbaImage {
  const out = cloneImage(img);
  const n = img.width * img.height;
  const src = img.data;
  const dst = out.data;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const rgb = (src[o] << 16) | (src[o + 1] << 8) | src[o + 2];
    const target = palette.has(rgb) ? src : dst;
    target[o] = target[o + 1] = target[o + 2] = target[o + 3] = 0;
  }
  return out;
}

/**
 * Run the Ears pipeline over a decoded, unmodified 64x64 skin.
 * Returns null when the skin carries no Ears data.
 */
export function loadEarsSkin(raw: RgbaImage): EarsSkin | null {
  if (raw.width !== 64 || raw.height !== 64) return null;

  // --- EarsCommon.preprocessSkin ---
  const alfalfa = readAlfalfa(raw);
  const img = cloneImage(raw);
  // Hide the Alfalfa encoding before anything else looks at the pixels.
  if (alfalfa.entries.size > 0) forceOpaque(img, FORCED_OPAQUE_REGIONS);

  let bodyModified = false;
  const erase = alfalfa.entries.get('erase');
  if (erase && applyErase(img, erase)) bodyModified = true;

  const features = parseFeatures(img);
  if (!features) return null;

  const textures: EarsSkin['textures'] = { skin: img };
  const legRegions =
    features.legMode === 'digitigradeFull' ? LEG_REGIONS : features.legMode === 'digitigradePartial' ? LEG_BOTTOM_HALF_REGIONS : null;
  if (legRegions) {
    const displaced = createImage(64, 64);
    for (const rect of legRegions) {
      eachPixel(rect, (x, y) => {
        setArgb(displaced, x, y, (getArgb(img, x, y) | (rect[4] ? 0xff000000 : 0)) >>> 0);
        setArgb(img, x, y, 0);
      });
    }
    textures.displacedSkin = displaced;
    bodyModified = true;
  }
  if (features.swapJacketBackAndTail) {
    swapJacketBackAndTail(img);
    bodyModified = true;
  }

  // --- vanilla alpha stripping (EarsCommon.carefullyStripAlpha) ---
  // The mod runs this after preprocessing, so erased pixels inside forced-opaque
  // areas end up opaque black in game; kept as is for parity with the mod.
  forceOpaque(img, FORCED_OPAQUE_REGIONS);

  // --- EarsFeaturesParser.detect ---
  if (legRegions) {
    for (const rect of legRegions) eachPixel(rect, (x, y) => setArgb(img, x, y, 0));
  }

  if (features.wingMode !== 'none') {
    const wing = auxTexture(alfalfa.entries.get('wing'), true);
    if (wing) textures.wing = wing;
    else features.wingMode = 'none';
  }

  if (features.capeEnabled) {
    const cape = auxTexture(alfalfa.entries.get('cape'), false);
    if (cape) textures.cape = cape;
    else features.capeEnabled = false;
  }

  const bodySkin = cloneImage(img);

  if (features.emissive) {
    const palette = new Set<number>();
    for (let x = 52; x < 56; x++) {
      for (let y = 32; y < 36; y++) {
        const c = getArgb(img, x, y);
        if (c >>> 24 > 0) palette.add(c & 0xffffff);
      }
    }
    if (palette.size === 0) {
      features.emissive = false;
    } else {
      textures.emissiveSkin = splitEmissive(img, palette);
      if (textures.wing) {
        const e = splitEmissive(textures.wing, palette);
        if (!isBlank(e)) textures.emissiveWing = e;
      }
      if (textures.displacedSkin) {
        const e = splitEmissive(textures.displacedSkin, palette);
        if (!isBlank(e)) textures.emissiveDisplacedSkin = e;
      }
    }
  }

  return { features, alfalfa: alfalfa === NO_ALFALFA ? NO_ALFALFA : alfalfa, textures, bodySkin, bodyModified };
}

/** Decode PNG bytes and run the Ears pipeline; null for non-Ears or undecodable skins. */
export function loadEarsSkinFromPng(png: Uint8Array): EarsSkin | null {
  let raw: RgbaImage;
  try {
    raw = decodePng(png);
  } catch {
    return null;
  }
  return loadEarsSkin(raw);
}
