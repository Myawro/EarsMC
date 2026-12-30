/** Straight (non-premultiplied) 8-bit RGBA image. */
export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  /** width * height * 4 bytes, row-major, R G B A. */
  readonly data: Uint8Array;
}

export function createImage(width: number, height: number): RgbaImage {
  return { width, height, data: new Uint8Array(width * height * 4) };
}

export function cloneImage(img: RgbaImage): RgbaImage {
  return { width: img.width, height: img.height, data: img.data.slice() };
}

/** Pixel as 0xAARRGGBB (unsigned), matching the ARGB ints used by the Ears reference code. */
export function getArgb(img: RgbaImage, x: number, y: number): number {
  const i = (y * img.width + x) * 4;
  const d = img.data;
  return ((d[i + 3] << 24) | (d[i] << 16) | (d[i + 1] << 8) | d[i + 2]) >>> 0;
}

export function setArgb(img: RgbaImage, x: number, y: number, argb: number): void {
  const i = (y * img.width + x) * 4;
  const d = img.data;
  d[i] = (argb >>> 16) & 0xff;
  d[i + 1] = (argb >>> 8) & 0xff;
  d[i + 2] = argb & 0xff;
  d[i + 3] = (argb >>> 24) & 0xff;
}

export function isBlank(img: RgbaImage): boolean {
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) if (d[i] !== 0) return false;
  return true;
}
