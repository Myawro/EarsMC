// Ears feature geometry.
// Ported from Ears by unascribed and contributors (MIT), see THIRD_PARTY.md:
// EarsRenderer.java and AbstractEarsRenderDelegate.java (Ears 2).
//
// The reference renderer drives an immediate-mode "delegate" with a matrix
// stack. This port keeps the same call sequences but records the resulting
// quads instead of drawing them, so each site adapter can turn them into
// whatever its 3D engine needs.

import type { EarsFeatures } from './features.ts';
import { TEX_SIZE, type TexSource } from './skin.ts';

export type BodyPart = 'head' | 'torso' | 'leftArm' | 'rightArm' | 'leftLeg' | 'rightLeg';
export const BODY_PARTS: readonly BodyPart[] = ['head', 'torso', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg'];

/** Which feature a quad belongs to. `body`/`bodyOverlay` are the vanilla cuboids (emissive layer only). */
export type QuadTag =
  | 'ears' | 'tail' | 'claws' | 'horn' | 'halo' | 'snout' | 'chest' | 'wings' | 'cape' | 'legs'
  | 'body' | 'bodyOverlay';

export interface Quad {
  part: BodyPart;
  tag: QuadTag;
  tex: TexSource;
  /** 0 = solid/cutout features, 1 = translucent overlay (jacket layer of the chest). */
  pass: 0 | 1;
  /** Drawn full-bright from an emissive texture. */
  emissive: boolean;
  /**
   * Four corners, xyz each, counter-clockwise when seen from the side `normal`
   * points to. Coordinates are in skin pixels relative to the centre of the
   * body part's base cuboid: +X is the player's left, +Y is up, +Z is the
   * direction the player faces.
   */
  positions: Float32Array;
  /** Four uv pairs, 0..1, v measured from the top row of the texture. */
  uvs: Float32Array;
  /**
   * Lighting normal as the mod declares it. Skewed quads (digitigrade legs)
   * keep the normal of the unskewed face, so it can be a few degrees off the
   * geometric one; the winding order always follows the geometry.
   */
  normal: [number, number, number];
}

export interface RenderOptions {
  slim: boolean;
  /** Animation clock in game ticks (20 per second). */
  time?: number;
  /** 0 = standing still, 1 = full walk cycle amplitude. */
  limbSwing?: number;
  /** The viewer is showing an elytra, so the Ears cape is hidden like in game. */
  elytra?: boolean;
  /** Override for the Ears cape pitch in degrees, to follow a site's own cape animation. */
  capeAngle?: number;
  /** Forward tilt of tall ears in degrees (the mod derives it from movement). */
  earTilt?: number;
  /** Emit the emissive copies of the vanilla body cuboids. Default true. */
  emissiveBody?: boolean;
  /** How far the site's overlay layers stick out, for the emissive body cuboids. */
  overlayGrow?: { head: number; body: number };
  /** Which textures actually exist; quads for missing ones are skipped. */
  available?: Partial<Record<TexSource, unknown>>;
}

type TexRotation = 'none' | 'cw' | 'ccw' | 'upsideDown';
type TexFlip = 'none' | 'horizontal' | 'vertical' | 'both';

const NONE = 'none';
const CW: TexRotation = 'cw';
const UPSIDE_DOWN: TexRotation = 'upsideDown';
const HORIZONTAL: TexFlip = 'horizontal';
const VERTICAL: TexFlip = 'vertical';

const FLIP_HORIZONTALLY: Record<TexFlip, TexFlip> = { both: 'vertical', horizontal: 'none', none: 'horizontal', vertical: 'both' };

/** Size of each body part's base cuboid; arm width depends on the model. */
export function partSize(part: BodyPart, slim: boolean): [number, number, number] {
  switch (part) {
    case 'head': return [8, 8, 8];
    case 'torso': return [8, 12, 4];
    case 'leftArm':
    case 'rightArm': return [slim ? 3 : 4, 12, 4];
    default: return [4, 12, 4];
  }
}

export function calculateUVs(u: number, v: number, w: number, h: number, rot: TexRotation, flip: TexFlip, tex: TexSource): number[][] {
  const [tw, th] = TEX_SIZE[tex];
  const transpose = rot === 'cw' || rot === 'ccw';
  let minU = u / tw;
  let minV = v / th;
  let maxU = (u + (transpose ? h : w)) / tw;
  let maxV = (v + (transpose ? w : h)) / th;
  if (transpose) {
    if (flip === 'horizontal') flip = 'vertical';
    else if (flip === 'vertical') flip = 'horizontal';
  }
  if (flip === 'horizontal' || flip === 'both') [minU, maxU] = [maxU, minU];
  if (flip === 'vertical' || flip === 'both') [minV, maxV] = [maxV, minV];
  const uv = [[minU, maxV], [maxU, maxV], [maxU, minV], [minU, minV]];
  if (rot === 'cw') return [uv[3], uv[0], uv[1], uv[2]];
  if (rot === 'ccw') return [uv[1], uv[2], uv[3], uv[0]];
  if (rot === 'upsideDown') return [uv[2], uv[3], uv[0], uv[1]];
  return uv;
}

const DEG = Math.PI / 180;

/**
 * Records quads through the same interface the reference renderer uses.
 * Works in the mod's model space (origin at a body part's right/bottom/front
 * corner, +x to the player's left, +y down, +z backwards) and converts to the
 * viewer space documented on `Quad` when a quad is emitted.
 */
class Recorder {
  readonly quads: Quad[] = [];
  readonly slim: boolean;
  private m: Float64Array = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  private readonly stack: Float64Array[] = [];
  private part: BodyPart = 'head';
  private size: [number, number, number] = [8, 8, 8];
  private tex: TexSource = 'skin';
  private texAvailable = true;
  private readonly available: Partial<Record<TexSource, unknown>> | undefined;
  emissive = false;
  pass: 0 | 1 = 0;
  tag: QuadTag = 'ears';

  constructor(slim: boolean, available: Partial<Record<TexSource, unknown>> | undefined) {
    this.slim = slim;
    this.available = available;
  }

  push(): void {
    this.stack.push(this.m.slice());
  }

  pop(): void {
    const m = this.stack.pop();
    if (m) this.m = m;
  }

  anchorTo(part: BodyPart): void {
    this.part = part;
    this.size = partSize(part, this.slim);
    this.m = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }

  bind(tex: TexSource): void {
    this.tex = tex;
    this.texAvailable = !this.available || this.available[tex] != null;
  }

  private mul(b: ArrayLike<number>): void {
    const a = this.m;
    const o = new Float64Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    this.m = o;
  }

  translate(x: number, y: number, z: number): void {
    this.mul([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
  }

  scale(x: number, y: number, z: number): void {
    this.mul([x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]);
  }

  /** Same convention as glRotatef: degrees about the given axis. */
  rotate(ang: number, x: number, y: number, z: number): void {
    const len = Math.hypot(x, y, z);
    if (len === 0 || ang === 0) return;
    x /= len;
    y /= len;
    z /= len;
    const c = Math.cos(ang * DEG);
    const s = Math.sin(ang * DEG);
    const t = 1 - c;
    this.mul([
      t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
      t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
      t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
      0, 0, 0, 1,
    ]);
  }

  private emit(corners: number[][], uv: number[][], nz: number): void {
    if (!this.texAvailable) return;
    const m = this.m;
    const [w, h, d] = this.size;
    const pts: number[][] = [];
    for (const [x, y, z] of corners) {
      const mx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const my = m[1] * x + m[5] * y + m[9] * z + m[13];
      const mz = m[2] * x + m[6] * y + m[10] * z + m[14];
      pts.push([mx - w / 2, -my - h / 2, -mz + d / 2]);
    }
    // Declared normal, rotated like the quad and converted to viewer space.
    let nx = m[8] * nz;
    let ny = -m[9] * nz;
    let nzz = -m[10] * nz;
    const nl = Math.hypot(nx, ny, nzz) || 1;
    nx /= nl;
    ny /= nl;
    nzz /= nl;
    // Geometric normal (Newell) decides the winding, so adapters can rely on
    // counter-clockwise front faces regardless of how the quad was produced.
    let gx = 0;
    let gy = 0;
    let gz = 0;
    for (let i = 0; i < 4; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % 4];
      gx += (a[1] - b[1]) * (a[2] + b[2]);
      gy += (a[2] - b[2]) * (a[0] + b[0]);
      gz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const order = gx * nx + gy * ny + gz * nzz < 0 ? [3, 2, 1, 0] : [0, 1, 2, 3];
    const positions = new Float32Array(12);
    const uvs = new Float32Array(8);
    order.forEach((src, i) => {
      positions.set(pts[src], i * 3);
      uvs.set(uv[src], i * 2);
    });
    this.quads.push({
      part: this.part, tag: this.tag, tex: this.tex, pass: this.pass, emissive: this.emissive,
      positions, uvs, normal: [nx, ny, nzz],
    });
  }

  renderFrontSkew(u: number, v: number, w: number, h: number, xs: number, ys: number, zs: number, rot: TexRotation, flip: TexFlip, g: number): void {
    const uv = calculateUVs(u, v, w, h, rot, flip, this.tex);
    this.emit(
      [[-g + xs, h + g - ys, zs], [w + g + xs, h + g + ys, zs], [w + g - xs, -g + ys, -zs], [-g - xs, -g - ys, -zs]],
      uv, -1,
    );
  }

  renderBackSkew(u: number, v: number, w: number, h: number, xs: number, ys: number, zs: number, rot: TexRotation, flip: TexFlip, g: number): void {
    const uv = calculateUVs(u, v, w, h, rot, FLIP_HORIZONTALLY[flip], this.tex);
    this.emit(
      [[-g - xs, -g - ys, -zs], [w + g - xs, -g, -zs], [w + g + xs, h + g, zs], [-g + xs, h + g - ys, zs]],
      [uv[3], uv[2], uv[1], uv[0]], 1,
    );
  }

  renderFront(u: number, v: number, w: number, h: number, rot: TexRotation, flip: TexFlip, g = 0): void {
    this.renderFrontSkew(u, v, w, h, 0, 0, 0, rot, flip, g);
  }

  renderBack(u: number, v: number, w: number, h: number, rot: TexRotation, flip: TexFlip, g = 0): void {
    this.renderBackSkew(u, v, w, h, 0, 0, 0, rot, flip, g);
  }

  renderDoubleSided(u: number, v: number, w: number, h: number, rot: TexRotation, flip: TexFlip, g = 0): void {
    this.renderFront(u, v, w, h, rot, flip, g);
    this.renderBack(u, v, w, h, rot, FLIP_HORIZONTALLY[flip], g);
  }
}

function drawVanillaCuboid(d: Recorder, u: number, v: number, w: number, h: number, dp: number, g: number): void {
  const g2 = g * 2;
  d.translate(w / 2, h / 2, dp / 2);
  d.scale((w + g2) / w, (h + g2) / h, (dp + g2) / dp);
  d.translate(-w / 2, -h * 1.5, -dp / 2);
  d.renderDoubleSided(u + dp, v + dp, w, h, NONE, NONE);
  d.push();
  d.translate(w, 0, dp);
  d.rotate(90, 0, 1, 0);
  d.renderDoubleSided(u + dp + w, v + dp, dp, h, NONE, HORIZONTAL);
  d.rotate(90, 0, 1, 0);
  d.renderDoubleSided(u + dp + w + dp, v + dp, w, h, NONE, NONE);
  d.translate(w, 0, dp);
  d.rotate(90, 0, 1, 0);
  d.renderDoubleSided(u, v + dp, dp, h, NONE, HORIZONTAL);
  d.pop();
  d.rotate(90, 1, 0, 0);
  d.renderDoubleSided(u + dp, v, w, dp, NONE, VERTICAL);
  d.translate(0, 0, -h);
  d.renderDoubleSided(u + dp + w, v, w, dp, NONE, VERTICAL);
}

function drawDigitigradeLeg(d: Recorder, u: number, v: number, g: number, enabled: boolean, bottom: boolean, mend: boolean): void {
  const w = 4;
  const h = 12;
  const dp = 4;
  const g2 = g * 2;
  d.push();
  d.translate(w / 2, h / 2, dp / 2);
  d.scale((w + g2) / w, (h + g2) / h, (dp + g2) / dp);
  d.translate(-w / 2, -h / 2, -dp / 2);
  const s = enabled ? 1 : 0;
  const vo = bottom ? 10 : 4;
  const shin = enabled && !mend && bottom;
  const knee = enabled && mend && !bottom;

  // One side of the leg: the main strip, or its shortened/extended variants
  // that make the bent leg meet without gaps.
  const side = (uo: number, xs: number, zs: number, kneeV = 6): void => {
    if (shin) {
      d.push();
      d.translate(0, 2, 0);
      d.renderFrontSkew(u + uo, v + vo + 2, 4, 4, xs, 0, zs, NONE, NONE, 0);
      d.pop();
    } else {
      d.renderFrontSkew(u + uo, v + vo, 4, 6, xs, 0, zs, NONE, NONE, 0);
    }
    if (knee) {
      d.push();
      d.translate(0, 6, 0);
      d.renderFrontSkew(u + uo, v + vo + kneeV, 4, 2, -xs, 0, -zs, NONE, NONE, 0);
      d.pop();
    }
  };

  d.push();
  d.translate(0, bottom ? -6 : -12, 0);
  side(4, 0, -s);
  d.rotate(-90, 0, 1, 0);
  d.translate(0, 0, -4);
  side(8, -s, 0);
  d.rotate(-90, 0, 1, 0);
  d.translate(0, 0, -4);
  side(12, 0, s, 5);
  d.rotate(-90, 0, 1, 0);
  d.translate(0, 0, -4);
  side(0, s, 0);
  d.pop();

  d.push();
  d.rotate(90, 1, 0, 0);
  if (bottom) {
    d.push();
    d.translate(0, -s, 0);
    d.renderFront(u + 8, v, 4, 4, NONE, VERTICAL);
    d.pop();
  } else {
    d.push();
    d.translate(0, s, 12);
    d.renderBack(u + 8, v, 4, 4, NONE, VERTICAL);
    d.pop();
  }
  if (enabled && mend && bottom) {
    d.translate(0, 0, 6);
    d.renderFront(u + 4, v + vo, 4, 1, NONE, NONE);
    d.translate(0, 4, 0);
    d.renderBack(u + 12, v + vo, 4, 1, NONE, NONE);
  }
  d.pop();
  d.pop();
}

const clamp = (v: number, min: number, max: number): number => Math.max(Math.min(v, max), min);

function renderInner(f: EarsFeatures, d: Recorder, o: RenderOptions, p: 0 | 1, drawingEmissive: boolean): void {
  const slim = d.slim;
  const swingAmount = o.limbSwing ?? 0;
  const time = o.time ?? 0;
  const armW = slim ? 3 : 4;
  d.pass = p;
  d.emissive = drawingEmissive;

  // The mod redraws the vanilla cuboids with the emissive texture so glowing
  // pixels on the body itself light up. The non-emissive body is the site's job.
  if (drawingEmissive && p === 0 && o.emissiveBody !== false) {
    d.bind('emissiveSkin');
    d.tag = 'body';
    const base: [BodyPart, number, number, number, number, number][] = [
      ['head', 0, 0, 8, 8, 8],
      ['torso', 16, 16, 8, 12, 4],
      ['leftArm', 32, 48, armW, 12, 4],
      ['rightArm', 40, 16, armW, 12, 4],
      ['leftLeg', 16, 48, 4, 12, 4],
      ['rightLeg', 0, 16, 4, 12, 4],
    ];
    for (const [part, u, v, w, h, dp] of base) {
      d.push();
      d.anchorTo(part);
      drawVanillaCuboid(d, u, v, w, h, dp, 0);
      d.pop();
    }
    d.tag = 'bodyOverlay';
    const gh = o.overlayGrow?.head ?? 0.5;
    const gb = o.overlayGrow?.body ?? 0.25;
    const overlay: [BodyPart, number, number, number, number, number, number][] = [
      ['head', 32, 0, 8, 8, 8, gh],
      ['torso', 16, 32, 8, 12, 4, gb],
      ['leftArm', 48, 48, armW, 12, 4, gb],
      ['rightArm', 40, 32, armW, 12, 4, gb],
      ['leftLeg', 0, 48, 4, 12, 4, gb],
      ['rightLeg', 0, 32, 4, 12, 4, gb],
    ];
    for (const [part, u, v, w, h, dp, g] of overlay) {
      d.push();
      d.anchorTo(part);
      // drawVanillaCuboid scales about a point that lifts the box by 2g; undo it.
      d.translate(0, g * 2, 0);
      drawVanillaCuboid(d, u, v, w, h, dp, g);
      d.pop();
    }
  }

  const skinTex: TexSource = drawingEmissive ? 'emissiveSkin' : 'skin';
  d.bind(skinTex);

  if (p === 0) {
    const earMode = f.earMode;
    const earAnchor = f.earAnchor;
    d.tag = 'ears';
    const anchorZ = (): void => {
      if (earAnchor === 'center') d.translate(0, 0, 4);
      else if (earAnchor === 'back') d.translate(0, 0, 8);
    };
    if (earMode === 'above' || earMode === 'around') {
      d.push();
      d.anchorTo('head');
      anchorZ();
      d.push();
      d.translate(-4, -16, 0);
      d.renderFront(24, 0, 16, 8, NONE, NONE);
      d.renderBack(56, 28, 16, 8, CW, NONE);
      d.pop();
      if (earMode === 'around') {
        d.translate(-4, -8, 0);
        d.renderFront(36, 16, 4, 8, CW, NONE);
        d.renderBack(12, 16, 4, 8, CW, NONE);
        d.translate(12, 0, 0);
        d.renderFront(36, 32, 4, 8, CW, NONE);
        d.renderBack(12, 32, 4, 8, CW, NONE);
      }
      d.pop();
    } else if (earMode === 'sides') {
      d.push();
      d.anchorTo('head');
      anchorZ();
      d.translate(-8, -8, 0);
      d.renderFront(24, 0, 8, 8, NONE, NONE);
      d.renderBack(56, 28, 8, 8, CW, NONE);
      d.translate(16, 0, 0);
      d.renderFront(32, 0, 8, 8, NONE, NONE);
      d.renderBack(56, 36, 8, 8, CW, NONE);
      d.pop();
    } else if (earMode === 'behind') {
      d.push();
      d.anchorTo('head');
      d.rotate(90, 0, 1, 0);
      d.translate(-16, -8, 0);
      d.renderFront(24, 0, 8, 8, NONE, NONE);
      d.renderBack(56, 28, 8, 8, CW, NONE);
      d.rotate(180, 0, 1, 0);
      d.translate(-8, 0, -8);
      d.renderFront(32, 0, 8, 8, NONE, NONE);
      d.renderBack(56, 36, 8, 8, CW, NONE);
      d.pop();
    } else if (earMode === 'floppy') {
      d.push();
      d.anchorTo('head');
      d.push();
      d.rotate(90, 0, 1, 0);
      d.translate(-8, -7, 0);
      d.rotate(-30, 1, 0, 0);
      d.renderFront(24, 0, 8, 8, NONE, NONE);
      d.renderBack(56, 28, 8, 8, CW, NONE);
      d.pop();
      d.push();
      d.rotate(-90, 0, 1, 0);
      d.translate(0, -7, -8);
      d.rotate(-30, 1, 0, 0);
      d.renderFront(32, 0, 8, 8, NONE, NONE);
      d.renderBack(56, 36, 8, 8, CW, NONE);
      d.pop();
      d.pop();
    } else if (earMode === 'cross') {
      d.push();
      d.anchorTo('head');
      anchorZ();
      d.translate(4, -16, 0);
      d.push();
      d.rotate(45, 0, 1, 0);
      d.translate(-4, 0, 0);
      d.renderFront(24, 0, 8, 8, NONE, NONE);
      d.renderBack(56, 28, 8, 8, CW, NONE);
      d.pop();
      d.push();
      d.rotate(-45, 0, 1, 0);
      d.translate(-4, 0, 0);
      d.renderFront(32, 0, 8, 8, NONE, NONE);
      d.renderBack(56, 36, 8, 8, CW, NONE);
      d.pop();
      d.pop();
    } else if (earMode === 'out') {
      d.push();
      d.anchorTo('head');
      d.rotate(90, 0, 1, 0);
      if (earAnchor === 'back') d.translate(-16, -8, 0);
      else if (earAnchor === 'center') d.translate(-8, -16, 0);
      else d.translate(0, -8, 0);
      d.renderFront(24, 0, 8, 8, NONE, NONE);
      d.renderBack(56, 28, 8, 8, CW, NONE);
      d.rotate(180, 0, 1, 0);
      d.translate(-8, 0, -8);
      d.renderFront(32, 0, 8, 8, NONE, NONE);
      d.renderBack(56, 36, 8, 8, CW, NONE);
      d.pop();
    } else if (earMode === 'tall') {
      d.push();
      d.anchorTo('head');
      d.translate(0, -8, 0);
      anchorZ();
      const ang = -6 - clamp(o.earTilt ?? 0, -80, 80);
      d.rotate(ang / 3, 1, 0, 0);
      d.translate(0, -4, 0);
      d.renderFront(24, 0, 8, 4, CW, NONE);
      d.renderBack(56, 40, 8, 4, NONE, NONE);
      d.rotate(ang, 1, 0, 0);
      d.translate(0, -4, 0);
      d.renderFront(28, 0, 8, 4, CW, NONE);
      d.renderBack(56, 36, 8, 4, NONE, NONE);
      d.rotate(ang / 2, 1, 0, 0);
      d.translate(0, -4, 0);
      d.renderFront(32, 0, 8, 4, CW, NONE);
      d.renderBack(56, 32, 8, 4, NONE, NONE);
      d.rotate(ang, 1, 0, 0);
      d.translate(0, -4, 0);
      d.renderFront(36, 0, 8, 4, CW, NONE);
      d.renderBack(56, 28, 8, 4, NONE, NONE);
      d.pop();
    } else if (earMode === 'tallCross') {
      d.push();
      d.anchorTo('head');
      anchorZ();
      d.translate(4, -24, 0);
      for (const a of [45, -45]) {
        d.push();
        d.rotate(a, 0, 1, 0);
        d.translate(-4, 0, 0);
        d.renderFront(24, 0, 8, 16, CW, NONE);
        d.renderBack(56, 28, 8, 16, NONE, NONE);
        d.pop();
      }
      d.pop();
    }

    const tailMode = f.tailMode;
    if (tailMode !== 'none') {
      d.tag = 'tail';
      let ang = 0;
      let swing = 0;
      if (tailMode === 'down') {
        ang = 30;
        swing = 40;
      } else if (tailMode === 'up') {
        ang = 130;
        swing = -20;
      } else if (tailMode !== 'vertical') {
        ang = f.tailBends[0] !== 0 ? 90 : 80;
        swing = 20;
      }
      const baseAngle = f.tailBends[0];
      const anim = f.animateTail;
      if (!anim) swing = 0;
      d.push();
      d.anchorTo('torso');
      d.translate(0, -2, 4);
      d.rotate(ang + swingAmount * swing + (anim ? Math.sin(time / 12) * 4 : 0), 1, 0, 0);
      const vert = tailMode === 'vertical';
      if (vert) {
        d.translate(4, 0, 0);
        d.rotate(90, 0, 0, 1);
        if (baseAngle < 0) {
          d.translate(4, 0, 0);
          d.rotate(baseAngle, 0, 1, 0);
          d.translate(-4, 0, 0);
        }
        d.translate(-4, 0, 0);
        if (baseAngle > 0) d.rotate(baseAngle, 0, 1, 0);
        d.rotate(90, 1, 0, 0);
      }
      const segments = f.tailSegments <= 0 ? 1 : f.tailSegments;
      const angles = [vert ? 0 : baseAngle, f.tailBends[1], f.tailBends[2], f.tailBends[3]];
      const segHeight = Math.trunc(12 / segments);
      const overlap = tailMode === 'crossOverlap' || tailMode === 'starOverlap';
      for (let i = 0; i < segments; i++) {
        const ofs = i === 0 ? 0 : overlap ? 4 : 0;
        d.rotate(angles[i], 1, 0, 0);
        d.renderDoubleSided(56, 16 + i * segHeight, 8, segHeight, NONE, HORIZONTAL);
        const blades = tailMode === 'cross' || tailMode === 'crossOverlap' ? [90] : tailMode === 'star' || tailMode === 'starOverlap' ? [45, 90, 135] : [];
        for (const a of blades) {
          d.push();
          d.translate(4, 0, 0);
          d.rotate(a, 0, 1, 0);
          d.translate(-4, -ofs, 0);
          d.renderDoubleSided(56, 16 + i * segHeight - ofs, 8, segHeight + ofs, NONE, HORIZONTAL);
          d.pop();
        }
        d.translate(0, segHeight, 0);
      }
      d.pop();
    }

    if (f.claws) {
      d.tag = 'claws';
      const ofs = f.legMode === 'digitigradeFull' ? -1.5 : f.legMode === 'digitigradePartial' ? -1 : 0;
      d.push();
      d.anchorTo('leftLeg');
      d.translate(0, 0, -4 + ofs);
      d.rotate(90, 1, 0, 0);
      d.renderDoubleSided(16, 48, 4, 4, NONE, HORIZONTAL);
      d.pop();
      d.push();
      d.anchorTo('rightLeg');
      d.translate(0, 0, -4 + ofs);
      d.rotate(90, 1, 0, 0);
      d.renderDoubleSided(0, 16, 4, 4, NONE, HORIZONTAL);
      d.pop();
      d.push();
      d.anchorTo('leftArm');
      d.rotate(90, 0, 1, 0);
      d.translate(-4, 0, armW);
      d.renderDoubleSided(44, 48, 4, 4, UPSIDE_DOWN, HORIZONTAL);
      d.pop();
      d.push();
      d.anchorTo('rightArm');
      d.rotate(90, 0, 1, 0);
      d.translate(-4, 0, 0);
      d.renderDoubleSided(52, 16, 4, 4, UPSIDE_DOWN, NONE);
      d.pop();
    }

    if (f.horn) {
      d.tag = 'horn';
      d.push();
      d.anchorTo('head');
      d.translate(0, -8, 0);
      d.rotate(25, 1, 0, 0);
      d.translate(0, -8, 0);
      d.renderDoubleSided(56, 0, 8, 8, NONE, NONE);
      d.pop();
    }
    if (f.halo) {
      d.tag = 'halo';
      d.push();
      d.anchorTo('head');
      d.translate(0, -12, 0);
      d.rotate(90, 1, 0, 0);
      d.renderDoubleSided(56, 0, 8, 8, NONE, NONE);
      d.pop();
    }
    if (f.doubleHalo) {
      d.tag = 'halo';
      d.push();
      d.anchorTo('head');
      d.translate(0, -10, 0);
      d.rotate(90, 1, 0, 0);
      for (let i = 0; i < 2; i++) {
        d.translate(4, 4, 0);
        d.rotate(45, 0, 0, 1);
        d.translate(-4, -4, 2);
        d.renderDoubleSided(56, 0, 8, 8, NONE, NONE);
      }
      d.pop();
    }

    const { snoutOffset, snoutWidth, snoutHeight, snoutDepth } = f;
    if (snoutWidth > 0 && snoutHeight > 0 && snoutDepth > 0) {
      d.tag = 'snout';
      d.push();
      d.anchorTo('head');
      d.translate((8 - snoutWidth) / 2, -(snoutOffset + snoutHeight), -snoutDepth);
      d.renderDoubleSided(0, 2, snoutWidth, snoutHeight, NONE, NONE);
      d.push();
      d.rotate(-90, 1, 0, 0);
      d.translate(0, -1, 0);
      d.renderDoubleSided(0, 1, snoutWidth, 1, NONE, NONE);
      for (let i = 0; i < snoutDepth - 1; i++) {
        d.translate(0, -1, 0);
        d.renderDoubleSided(0, 0, snoutWidth, 1, NONE, NONE);
      }
      d.pop();
      d.push();
      d.translate(0, snoutHeight, 0);
      d.rotate(90, 1, 0, 0);
      d.renderDoubleSided(0, 2 + snoutHeight, snoutWidth, 1, NONE, NONE);
      for (let i = 0; i < snoutDepth - 1; i++) {
        d.translate(0, 1, 0);
        d.renderDoubleSided(0, 2 + snoutHeight + 1, snoutWidth, 1, NONE, NONE);
      }
      d.pop();
      d.push();
      d.rotate(90, 0, 1, 0);
      for (const z of [0, snoutWidth]) {
        d.push();
        d.translate(-1, 0, z);
        d.renderDoubleSided(7, 0, 1, snoutHeight, NONE, NONE);
        for (let i = 0; i < snoutDepth - 1; i++) {
          d.translate(-1, 0, 0);
          d.renderDoubleSided(7, 4, 1, snoutHeight, NONE, NONE);
        }
        d.pop();
      }
      d.pop();
      d.pop();
    }
  }

  const chestAngle = f.chestSize * 45;
  if (chestAngle > 0) {
    d.tag = 'chest';
    d.bind(skinTex);
    d.push();
    d.anchorTo('torso');
    d.translate(0, -10, 0);
    d.rotate(-chestAngle, 1, 0, 0);
    if (p === 0) {
      d.renderDoubleSided(20, 22, 8, 4, NONE, NONE);
    } else {
      d.push();
      d.translate(4, 2, 0);
      // The mod scales instead of growing because two quads sit side by side.
      d.scale(8.5 / 8, 4.5 / 4, 1);
      d.translate(-4, -2, 0);
      d.translate(0, 0, -0.25);
      d.renderDoubleSided(0, 48, 4, 4, NONE, NONE);
      d.translate(4, 0, 0);
      d.renderDoubleSided(12, 48, 4, 4, NONE, NONE);
      d.pop();
    }
    d.push();
    d.translate(0, 4, 0);
    d.rotate(90, 1, 0, 0);
    if (p === 0) {
      d.renderDoubleSided(56, 44, 8, 4, NONE, NONE);
    } else {
      d.push();
      d.translate(0, 0, -0.25);
      d.renderDoubleSided(28, 48, 8, 4, NONE, NONE, 0.25);
      d.pop();
    }
    d.pop();
    d.push();
    d.rotate(90, 0, 1, 0);
    d.translate(-4, 0, 0.01);
    if (p === 0) {
      d.renderDoubleSided(60, 48, 4, 4, NONE, NONE);
    } else {
      d.push();
      d.translate(0, 0, -0.25);
      d.renderDoubleSided(48, 48, 4, 4, NONE, NONE, 0.25);
      d.pop();
    }
    d.translate(0, 0, 7.98);
    d.rotate(180, 0, 1, 0);
    d.translate(-4, 0, 0);
    if (p === 0) {
      d.renderDoubleSided(60, 48, 4, 4, NONE, HORIZONTAL);
    } else {
      d.push();
      d.translate(0, 0, -0.25);
      d.renderDoubleSided(48, 48, 4, 4, NONE, HORIZONTAL, 0.25);
      d.pop();
    }
    d.pop();
    d.pop();
  }

  if (p === 0 && f.wingMode !== 'none') {
    const wingMode = f.wingMode;
    d.tag = 'wings';
    d.push();
    const wiggle = f.wingAnimationMode !== 'none' ? Math.sin((time + 8) / 12) * 2 + swingAmount * 10 : 0;
    d.anchorTo('torso');
    d.bind(drawingEmissive ? 'emissiveWing' : 'wing');
    d.translate(2, -14, 4);
    if (wingMode === 'symmetricDual' || wingMode === 'asymmetricR') {
      d.push();
      d.rotate(-120 + wiggle, 0, 1, 0);
      d.renderDoubleSided(0, 0, 20, 16, NONE, NONE);
      d.pop();
    }
    if (wingMode === 'symmetricDual' || wingMode === 'asymmetricL') {
      d.translate(4, 0, 0);
      d.push();
      d.rotate(-60 - wiggle, 0, 1, 0);
      d.renderDoubleSided(0, 0, 20, 16, NONE, NONE);
      d.pop();
    }
    if (wingMode === 'symmetricSingle') {
      d.translate(2, 0, 0);
      d.push();
      d.rotate(-90 + wiggle, 0, 1, 0);
      d.renderDoubleSided(0, 0, 20, 16, NONE, NONE);
      d.pop();
    }
    if (wingMode === 'asymmetricDual') {
      d.push();
      d.rotate(-120 + wiggle, 0, 1, 0);
      d.renderDoubleSided(0, 0, 10, 16, NONE, NONE);
      d.pop();
      d.translate(4, 0, 0);
      d.push();
      d.rotate(-60 - wiggle, 0, 1, 0);
      d.renderDoubleSided(10, 0, 10, 16, NONE, NONE);
      d.pop();
    }
    if (wingMode === 'flat') {
      d.translate(-8, 0, 0.75);
      d.renderDoubleSided(0, 0, 20, 16, NONE, NONE);
    }
    d.pop();
  }

  if (!drawingEmissive && p === 0 && f.capeEnabled && !o.elytra) {
    d.tag = 'cape';
    d.push();
    d.anchorTo('torso');
    d.translate(4, -12, 5);
    d.rotate(o.capeAngle ?? 6, 1, 0, 0);
    d.rotate(180, 0, 1, 0);
    d.bind('cape');
    d.translate(-5, 0, 0);
    d.renderDoubleSided(0, 0, 10, 16, NONE, NONE);
    d.push();
    d.translate(10, 0, 1);
    d.rotate(90, 0, 1, 0);
    d.renderDoubleSided(9, 0, 1, 16, NONE, HORIZONTAL);
    d.rotate(90, 0, 1, 0);
    d.renderDoubleSided(10, 0, 10, 16, NONE, NONE);
    d.translate(10, 0, 1);
    d.rotate(90, 0, 1, 0);
    d.renderDoubleSided(0, 0, 1, 16, NONE, HORIZONTAL);
    d.pop();
    d.rotate(90, 1, 0, 0);
    d.renderDoubleSided(0, 0, 10, 1, NONE, VERTICAL);
    d.translate(0, 0, -16);
    d.renderDoubleSided(0, 15, 10, 1, NONE, VERTICAL);
    d.pop();
  }

  if (p === 0 && (f.legMode === 'digitigradePartial' || f.legMode === 'digitigradeFull')) {
    d.tag = 'legs';
    d.bind(drawingEmissive ? 'emissiveDisplacedSkin' : 'displacedSkin');
    const full = f.legMode === 'digitigradeFull';
    const legs: [BodyPart, number, number, number, number][] = [
      ['leftLeg', 16, 48, 0, 48],
      ['rightLeg', 0, 16, 0, 32],
    ];
    for (let j = 0; j < 2; j++) {
      for (const [part, u, v, pu, pv] of legs) {
        d.push();
        d.anchorTo(part);
        if (full) d.translate(0, 0, -0.5);
        if (j === 1) d.translate(0, 0.5, 0);
        const lu = j === 0 ? u : pu;
        const lv = j === 0 ? v : pv;
        const g = j === 0 ? 0 : 0.25;
        if (full) drawDigitigradeLeg(d, lu, lv, g, true, false, true);
        drawDigitigradeLeg(d, lu, lv, g, true, true, !full);
        d.pop();
      }
    }
  }
}

/** True when the geometry changes over time and has to be rebuilt every frame. */
export function isAnimated(f: EarsFeatures): boolean {
  return (f.tailMode !== 'none' && f.animateTail) || (f.wingMode !== 'none' && f.wingAnimationMode !== 'none');
}

/** Build every quad needed to draw the Ears features of a skin in the given pose. */
export function buildQuads(features: EarsFeatures, options: RenderOptions): Quad[] {
  const d = new Recorder(options.slim, options.available);
  for (const p of [0, 1] as const) {
    renderInner(features, d, options, p, false);
    if (features.emissive) renderInner(features, d, options, p, true);
  }
  return d.quads;
}
