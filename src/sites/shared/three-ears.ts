// Turns Ears quads into three.js objects. Written against the small, stable
// subset of the three.js API shared by old (r8x) and current releases, because
// each site ships its own copy and we must use theirs, not bundle another.

import { buildQuads, isAnimated, BODY_PARTS, type BodyPart, type Quad, type RenderOptions } from '../../core/render.ts';
import type { EarsSkin, TexSource } from '../../core/skin.ts';
import type { RgbaImage } from '../../core/image.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Three = any;
type Object3D = any;

export interface MaterialRequest {
  texture: any;
  /** Texture has pixels that are neither fully opaque nor fully transparent. */
  translucent: boolean;
  /** Draw full-bright, ignoring scene lighting. */
  emissive: boolean;
  /** Geometry that coincides with the site's own body and must win the depth test. */
  decal: boolean;
}

export interface AttachmentOptions {
  /** Build a material; defaults to Lambert (lit) / Basic (emissive) like the vanilla-style viewers use. */
  material?: (THREE: Three, req: MaterialRequest) => any;
  /** Build a texture from straight RGBA pixels; defaults to a nearest-filtered `DataTexture`. */
  texture?: (THREE: Three, img: RgbaImage) => any;
  /**
   * For viewers that bake face shading into vertex colours instead of lighting:
   * brightness (0..1) for a face with the given normal. Adds a `color` attribute.
   */
  shade?: (normal: readonly [number, number, number]) => number;
  /**
   * Pull every quad's texture coordinates this many texels inwards. Multisampled
   * viewers sample slightly outside a quad along its edges, which shows the
   * neighbouring texels as thin lines; a small inset hides that.
   */
  uvInset?: number;
  /**
   * The thorough cure for the same lines: give every quad its own cell in a
   * copy of the texture, with its edge texels repeated this many times around
   * it. Whatever is sampled past the edge is then the quad's own colour.
   */
  pad?: number;
}

/** A texture re-laid so that no quad has a foreign texel next to it. */
export interface Atlas {
  /** Texel rectangles of the original that quads use, as `x,y,w,h`. */
  rects: Set<string>;
  /** Where each rectangle's padded cell starts in the atlas. */
  cells: Map<string, [number, number]>;
  image: RgbaImage;
}

/** The texel rectangle a quad covers in its texture. */
export function texelRect(q: Quad, img: RgbaImage): [number, number, number, number] {
  let u0 = Infinity;
  let v0 = Infinity;
  let u1 = -Infinity;
  let v1 = -Infinity;
  for (let v = 0; v < 4; v++) {
    const x = q.uvs[v * 2] * img.width;
    const y = q.uvs[v * 2 + 1] * img.height;
    u0 = Math.min(u0, x);
    u1 = Math.max(u1, x);
    v0 = Math.min(v0, y);
    v1 = Math.max(v1, y);
  }
  const x = Math.max(0, Math.floor(u0 + 1e-4));
  const y = Math.max(0, Math.floor(v0 + 1e-4));
  const w = Math.max(1, Math.min(img.width, Math.ceil(u1 - 1e-4)) - x);
  const h = Math.max(1, Math.min(img.height, Math.ceil(v1 - 1e-4)) - y);
  return [x, y, w, h];
}

const powerOfTwo = (n: number): number => 2 ** Math.ceil(Math.log2(Math.max(1, n)));

/** Lay the rectangles out in rows, tallest first, each with `pad` repeated edge texels around it. */
export function buildAtlas(img: RgbaImage, rects: Set<string>, pad: number): Atlas {
  const list = [...rects].map((key) => ({ key, r: key.split(',').map(Number) })).sort((a, b) => b.r[3] - a.r[3] || b.r[2] - a.r[2]);
  let area = 0;
  let widest = 1;
  for (const { r } of list) {
    area += (r[2] + pad * 2) * (r[3] + pad * 2);
    widest = Math.max(widest, r[2] + pad * 2);
  }
  const width = powerOfTwo(Math.max(widest, Math.ceil(Math.sqrt(area))));
  const cells = new Map<string, [number, number]>();
  let x = 0;
  let y = 0;
  let row = 0;
  for (const { key, r } of list) {
    const w = r[2] + pad * 2;
    const h = r[3] + pad * 2;
    if (x + w > width) {
      x = 0;
      y += row;
      row = 0;
    }
    cells.set(key, [x, y]);
    x += w;
    row = Math.max(row, h);
  }
  const height = powerOfTwo(y + row);
  const data = new Uint8Array(width * height * 4);
  for (const { key, r } of list) {
    const [cx, cy] = cells.get(key) as [number, number];
    for (let j = 0; j < r[3] + pad * 2; j++) {
      const sy = r[1] + Math.min(r[3] - 1, Math.max(0, j - pad));
      for (let i = 0; i < r[2] + pad * 2; i++) {
        const sx = r[0] + Math.min(r[2] - 1, Math.max(0, i - pad));
        const from = (sy * img.width + sx) * 4;
        const to = ((cy + j) * width + cx + i) * 4;
        data[to] = img.data[from];
        data[to + 1] = img.data[from + 1];
        data[to + 2] = img.data[from + 2];
        data[to + 3] = img.data[from + 3];
      }
    }
  }
  return { rects, cells, image: { width, height, data } as RgbaImage };
}

function hasTranslucency(img: RgbaImage): boolean {
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) if (d[i] !== 0 && d[i] !== 255) return true;
  return false;
}

function defaultMaterial(THREE: Three, req: MaterialRequest): any {
  const params: Record<string, unknown> = {
    map: req.texture,
    side: THREE.FrontSide,
    transparent: req.translucent,
    // Cut out empty texels so they neither write depth nor leave halos.
    alphaTest: req.translucent ? 1 / 255 : 0.5,
  };
  if (req.decal) {
    params.polygonOffset = true;
    params.polygonOffsetFactor = -1;
    params.polygonOffsetUnits = -2;
  }
  return req.emissive ? new THREE.MeshBasicMaterial(params) : new THREE.MeshLambertMaterial(params);
}

interface Bucket {
  key: string;
  part: BodyPart;
  mesh: Object3D;
  quadCount: number;
}

/**
 * The Ears geometry of one skin, as one `Object3D` per body part. The caller
 * parents each group to the site's matching body part, positioned at the centre
 * of that part's base cuboid, and calls `update` when the pose changes.
 */
export class EarsAttachment {
  readonly groups: Record<BodyPart, Object3D>;
  readonly animated: boolean;
  private readonly THREE: Three;
  private readonly ears: EarsSkin;
  private readonly options: AttachmentOptions;
  private readonly textures = new Map<TexSource, { texture: any; translucent: boolean }>();
  private readonly buckets = new Map<string, Bucket>();
  private readonly atlases = new Map<TexSource, Atlas>();
  private readonly pad: number;
  private lastKey = '';

  constructor(THREE: Three, ears: EarsSkin, options: AttachmentOptions = {}) {
    this.THREE = THREE;
    this.ears = ears;
    this.options = options;
    this.pad = Math.max(0, Math.round(options.pad ?? 0));
    this.animated = isAnimated(ears.features);
    this.groups = {} as Record<BodyPart, Object3D>;
    for (const part of BODY_PARTS) {
      const group = new THREE.Object3D();
      group.name = `earsmc:${part}`;
      this.groups[part] = group;
    }
  }

  private texture(source: TexSource): { texture: any; translucent: boolean } | undefined {
    let entry = this.textures.get(source);
    if (entry) return entry;
    const original = this.ears.textures[source];
    if (!original) return undefined;
    const img = this.atlases.get(source)?.image ?? original;
    const THREE = this.THREE;
    let texture: any;
    if (this.options.texture) {
      texture = this.options.texture(THREE, img);
    } else {
      texture = new THREE.DataTexture(img.data, img.width, img.height, THREE.RGBAFormat);
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
      texture.generateMipmaps = false;
      texture.flipY = false;
      texture.needsUpdate = true;
    }
    entry = { texture, translucent: hasTranslucency(original) };
    this.textures.set(source, entry);
    return entry;
  }

  /**
   * Make sure every quad has a padded cell. Returns true when a texture had to
   * be laid out again (first use, or a pose that draws something new).
   */
  private growAtlases(quads: Quad[]): boolean {
    const dirty = new Set<TexSource>();
    for (const q of quads) {
      const img = this.ears.textures[q.tex];
      if (!img) continue;
      const key = texelRect(q, img).join(',');
      let atlas = this.atlases.get(q.tex);
      if (!atlas) this.atlases.set(q.tex, (atlas = { rects: new Set(), cells: new Map(), image: img }));
      if (!atlas.rects.has(key)) {
        atlas.rects.add(key);
        dirty.add(q.tex);
      }
    }
    for (const source of dirty) {
      const img = this.ears.textures[source] as RgbaImage;
      this.atlases.set(source, buildAtlas(img, (this.atlases.get(source) as Atlas).rects, this.pad));
      this.textures.get(source)?.texture.dispose?.();
      this.textures.delete(source);
    }
    return dirty.size > 0;
  }

  private clearBuckets(): void {
    for (const bucket of this.buckets.values()) {
      this.groups[bucket.part].remove(bucket.mesh);
      bucket.mesh.geometry.dispose();
      bucket.mesh.material.dispose?.();
    }
    this.buckets.clear();
  }

  /** Rebuild the geometry for a pose. Cheap enough to call every frame for animated skins. */
  update(options: RenderOptions): void {
    const key = this.animated || options.capeAngle != null
      ? `${options.slim}|${options.time ?? 0}|${options.limbSwing ?? 0}|${options.elytra}|${options.capeAngle}|${options.earTilt}`
      : `${options.slim}|${options.elytra}`;
    if (key === this.lastKey) return;
    this.lastKey = key;

    const quads = buildQuads(this.ears.features, { ...options, available: this.ears.textures });
    // Meshes hold on to their texture, so a new layout means new meshes.
    if (this.pad > 0 && this.growAtlases(quads)) this.clearBuckets();
    const grouped = new Map<string, Quad[]>();
    for (const q of quads) {
      const decal = q.tag === 'body' || q.tag === 'bodyOverlay';
      const k = `${q.part}|${q.tex}|${q.emissive ? 1 : 0}|${q.pass}|${decal ? q.tag : ''}`;
      let list = grouped.get(k);
      if (!list) grouped.set(k, (list = []));
      list.push(q);
    }

    for (const [k, bucket] of this.buckets) {
      if (!grouped.has(k)) {
        this.groups[bucket.part].remove(bucket.mesh);
        bucket.mesh.geometry.dispose();
        this.buckets.delete(k);
      }
    }

    for (const [k, list] of grouped) {
      const first = list[0];
      let bucket = this.buckets.get(k);
      if (bucket && bucket.quadCount !== list.length) {
        this.groups[bucket.part].remove(bucket.mesh);
        bucket.mesh.geometry.dispose();
        this.buckets.delete(k);
        bucket = undefined;
      }
      if (!bucket) {
        const tex = this.texture(first.tex);
        if (!tex) continue;
        const decal = first.tag === 'body' || first.tag === 'bodyOverlay';
        const make = this.options.material ?? defaultMaterial;
        const material = make(this.THREE, { texture: tex.texture, translucent: tex.translucent || first.pass === 1, emissive: first.emissive, decal });
        const mesh = new this.THREE.Mesh(this.createGeometry(list), material);
        mesh.name = `earsmc:${k}`;
        // The jacket layer and emissive layers go after the solid parts they cover.
        mesh.renderOrder = (first.pass === 1 ? 1 : 0) + (first.emissive ? 2 : 0);
        mesh.frustumCulled = false;
        this.groups[first.part].add(mesh);
        this.buckets.set(k, { key: k, part: first.part, mesh, quadCount: list.length });
      } else {
        this.fillGeometry(bucket.mesh.geometry, list);
      }
    }
  }

  private createGeometry(quads: Quad[]): any {
    const THREE = this.THREE;
    const n = quads.length;
    const geometry = new THREE.BufferGeometry();
    const add = (name: string, itemSize: number): void => {
      const attr = new THREE.BufferAttribute(new Float32Array(n * 4 * itemSize), itemSize);
      if (typeof geometry.setAttribute === 'function') geometry.setAttribute(name, attr);
      else geometry.addAttribute(name, attr);
    };
    add('position', 3);
    add('normal', 3);
    add('uv', 2);
    if (this.options.shade) add('color', 3);
    const index = new Uint16Array(n * 6);
    for (let i = 0; i < n; i++) index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    this.fillGeometry(geometry, quads);
    return geometry;
  }

  private fillGeometry(geometry: any, quads: Quad[]): void {
    const position = geometry.attributes.position;
    const normal = geometry.attributes.normal;
    const uv = geometry.attributes.uv;
    const inset = this.options.uvInset ?? 0;
    quads.forEach((q, i) => {
      position.array.set(q.positions, i * 12);
      uv.array.set(q.uvs, i * 8);
      const source = this.ears.textures[q.tex];
      const atlas = this.pad > 0 ? this.atlases.get(q.tex) : undefined;
      if (atlas && source) {
        const rect = texelRect(q, source);
        const cell = atlas.cells.get(rect.join(','));
        if (cell) {
          for (let v = 0; v < 4; v++) {
            const at = i * 8 + v * 2;
            uv.array[at] = (cell[0] + this.pad + q.uvs[v * 2] * source.width - rect[0]) / atlas.image.width;
            uv.array[at + 1] = (cell[1] + this.pad + q.uvs[v * 2 + 1] * source.height - rect[1]) / atlas.image.height;
          }
        }
      }
      const img = inset > 0 && !atlas ? source : undefined;
      if (img) {
        const cu = (q.uvs[0] + q.uvs[2] + q.uvs[4] + q.uvs[6]) / 4;
        const cv = (q.uvs[1] + q.uvs[3] + q.uvs[5] + q.uvs[7]) / 4;
        for (let v = 0; v < 4; v++) {
          const at = i * 8 + v * 2;
          uv.array[at] += Math.sign(cu - q.uvs[v * 2]) * (inset / img.width);
          uv.array[at + 1] += Math.sign(cv - q.uvs[v * 2 + 1]) * (inset / img.height);
        }
      }
      for (let v = 0; v < 4; v++) normal.array.set(q.normal, i * 12 + v * 3);
    });
    const color = geometry.attributes.color;
    if (color && this.options.shade) {
      const shade = this.options.shade;
      quads.forEach((q, i) => {
        const c = q.emissive ? 1 : shade(q.normal);
        color.array.fill(c, i * 12, i * 12 + 12);
      });
      color.needsUpdate = true;
    }
    position.needsUpdate = true;
    normal.needsUpdate = true;
    uv.needsUpdate = true;
  }

  dispose(): void {
    this.clearBuckets();
    this.atlases.clear();
    for (const { texture } of this.textures.values()) texture.dispose?.();
    this.textures.clear();
    this.lastKey = '';
  }
}
