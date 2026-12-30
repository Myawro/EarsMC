import type { RgbaImage } from '../../core/image.ts';

export const LOG_PREFIX = '[EarsMC]';

export function warn(...args: unknown[]): void {
  console.warn(LOG_PREFIX, ...args);
}

/** Decode a `data:` URL to bytes synchronously; null for anything else. */
export function dataUrlToBytes(url: string): Uint8Array | null {
  if (!url.startsWith('data:')) return null;
  const comma = url.indexOf(',');
  if (comma < 0) return null;
  const meta = url.slice(5, comma);
  const body = url.slice(comma + 1);
  try {
    if (/;base64/i.test(meta)) {
      const bin = atob(body.replace(/\s+/g, ''));
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new TextEncoder().encode(decodeURIComponent(body));
  } catch {
    return null;
  }
}

/** Paint straight RGBA onto a new canvas (for viewers that read skins back from a canvas). */
export function imageToCanvas(img: RgbaImage): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    const data = ctx.createImageData(img.width, img.height);
    data.data.set(img.data);
    ctx.putImageData(data, 0, 0);
  }
  return canvas;
}

const PREF_KEY = 'earsmc:enabled';

export function readEnabled(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function writeEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(PREF_KEY, String(enabled));
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the toggle still works for this page.
  }
}

/** Ear-shaped glyph for the toggle button; inherits the button's text colour. */
export const EARS_ICON_PATH =
  'M4 3.2c0-.7.8-1.1 1.4-.7L10 6h4l4.6-3.5c.6-.4 1.4 0 1.4.7V11c0 .3 0 .6-.1.9.7 1 1.1 2.3 1.1 3.6 0 3.5-4 6-9 6s-9-2.5-9-6c0-1.3.4-2.6 1.1-3.6C4 11.6 4 11.3 4 11V3.2Zm4.5 9.8a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Zm7 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z';
