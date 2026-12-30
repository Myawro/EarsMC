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
  private lastKey = '';

  constructor(THREE: Three, ears: EarsSkin, options: AttachmentOptions = {}) {
    this.THREE = THREE;
    this.ears = ears;
    this.options = options;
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
    const img = this.ears.textures[source];
    if (!img) return undefined;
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
    entry = { texture, translucent: hasTranslucency(img) };
    this.textures.set(source, entry);
    return entry;
  }

  /** Rebuild the geometry for a pose. Cheap enough to call every frame for animated skins. */
  update(options: RenderOptions): void {
    const key = this.animated || options.capeAngle != null
      ? `${options.slim}|${options.time ?? 0}|${options.limbSwing ?? 0}|${options.elytra}|${options.capeAngle}|${options.earTilt}`
      : `${options.slim}|${options.elytra}`;
    if (key === this.lastKey) return;
    this.lastKey = key;

    const quads = buildQuads(this.ears.features, { ...options, available: this.ears.textures });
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
      const img = inset > 0 ? this.ears.textures[q.tex] : undefined;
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
    for (const bucket of this.buckets.values()) {
      this.groups[bucket.part].remove(bucket.mesh);
      bucket.mesh.geometry.dispose();
      bucket.mesh.material.dispose?.();
    }
    this.buckets.clear();
    for (const { texture } of this.textures.values()) texture.dispose?.();
    this.textures.clear();
    this.lastKey = '';
  }
}
