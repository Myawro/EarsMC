// NameMC integration.
//
// NameMC draws players with a small WebGL2 renderer of its own: one shader
// program, one vertex buffer with a box per body part, and the whole pose
// (camera angles, limb swing) done in the vertex shader. There is no scene
// graph to add objects to, so we:
//
//  * watch the viewer's WebGL calls to learn its program, the values it gives
//    the uniforms and where a frame starts;
//  * read the skin file the canvas points at (`data-texture`) and run the Ears
//    pipeline over it;
//  * draw the Ears geometry with the viewer's own program, in the same frame,
//    after the solid body and the cape and before the outer layers.
//
// Camera, drag rotation, animation, lighting, capes, elytra and the page
// interface stay the site's own.

import { loadEarsSkinFromPng, type EarsSkin, type TexSource } from '../../core/skin.ts';
import { isPng } from '../../core/png.ts';
import type { RgbaImage } from '../../core/image.ts';
import { buildQuads, isAnimated, type BodyPart, type Quad } from '../../core/render.ts';
import { EARS_ICON_PATH, dataUrlToBytes, readEnabled, warn, writeEnabled } from '../shared/util.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
type GL = WebGL2RenderingContext;

let enabled = readEnabled();

const GL_BLEND = 3042;
const GL_CULL_FACE = 2884;
const GL_POLYGON_OFFSET_FILL = 32823;
const GL_FRONT = 1028;
const GL_BACK = 1029;
const GL_CCW = 2305;
const GL_TEXTURE_2D = 3553;
const GL_TEXTURE0 = 33984;

// The viewer's shader addresses textures as a 64x64 grid of pixels.
const GRID = 64;
// position, normal, joint, pixel, bounds: the vertex layout of the viewer's program.
const LAYOUT = [3, 3, 2, 2, 4];
const STRIDE = 14;

// The viewer's camera: 38 degree field of view, 60 pixels away, tilted down by 21 degrees.
const PROJECTION = 1 / Math.tan((19 * Math.PI) / 180);
const CAMERA_DISTANCE = 60;
const DEFAULT_PITCH = (21 * Math.PI) / 180;
// The light the viewer's shader uses, in view space.
const LIGHT = ((): [number, number, number] => {
  const length = Math.hypot(0.678, 0.284, 0.678);
  return [0.678 / length, 0.284 / length, 0.678 / length];
})();

/**
 * Where the viewer puts a body part: the x of its centre, the y of its centre
 * below its joint, the height of the joint and how far the limb swings (degrees).
 */
function placement(part: BodyPart, slim: boolean): [number, number, number, number] {
  const arm = 4 + (slim ? 3 : 4) / 2;
  switch (part) {
    case 'head': return [0, 0, 12, 0];
    case 'torso': return [0, 0, 2, 0];
    case 'rightArm': return [-arm, -4, 6, -18];
    case 'leftArm': return [arm, -4, 6, 18];
    case 'rightLeg': return [-2, -6, -4, 20];
    case 'leftLeg': return [2, -6, -4, -20];
  }
}

// ---------------------------------------------------------------------------
// Skins

const skins = new Map<string, EarsSkin | null | Promise<EarsSkin | null>>();

function parseSkin(bytes: Uint8Array): EarsSkin | null {
  try {
    return isPng(bytes) ? loadEarsSkinFromPng(bytes) : null;
  } catch (e) {
    warn('could not read skin', e);
    return null;
  }
}

/** Ears data for a skin file, or null while it is loading or when it has none. */
function earsFor(url: string, onLoad: () => void): EarsSkin | null {
  const known = skins.get(url);
  if (known !== undefined) {
    if (known instanceof Promise) void known.then(onLoad);
    return known instanceof Promise ? null : known;
  }
  const inline = dataUrlToBytes(url);
  if (inline) {
    const ears = parseSkin(inline);
    skins.set(url, ears);
    return ears;
  }
  const pending = fetch(url)
    .then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(new Error(`HTTP ${response.status}`))))
    .then((buffer) => parseSkin(new Uint8Array(buffer)))
    .catch((e) => {
      warn('could not load skin', e);
      return null;
    })
    .then((ears) => {
      skins.set(url, ears);
      return ears;
    });
  skins.set(url, pending);
  void pending.then(onLoad);
  return null;
}

// ---------------------------------------------------------------------------
// Viewers (one per canvas)

interface Frame {
  injected: boolean;
  /** The viewer drew elytra wings this frame. */
  wings: boolean;
}

interface Fit {
  key: string;
  zoom: number;
  focusY: number;
}

interface Viewer {
  canvas: HTMLCanvasElement;
  gl: GL;
  track: Track;
  /** The skin file the canvas points at, and what Ears makes of it. */
  url: string | null;
  ears: EarsSkin | null;
  /** The skin file is still on its way. */
  loading: boolean;
  gpu: Gpu | null;
  frame: Frame;
  /** How far to step back so parts that stick out of the player stay in the picture. */
  fit: Fit | null;
  /** Animation clock in milliseconds; runs only while the viewer plays its walk cycle. */
  clock: number;
  lastFrame: number;
  button: HTMLButtonElement | null;
  uiChecked: number;
}

const viewers = new Set<Viewer>();

/** The page's own viewer element around a canvas; other WebGL canvases are left alone. */
function hostOf(canvas: HTMLCanvasElement): HTMLElement | null {
  return canvas.closest<HTMLElement>('skin-viewer');
}

function active(viewer: Viewer): EarsSkin | null {
  return enabled && viewer.track.program ? viewer.ears : null;
}

function playing(viewer: Viewer): boolean {
  return hostOf(viewer.canvas)?.querySelector('[data-play]')?.getAttribute('aria-pressed') === 'true';
}

/** Make the viewer draw a frame: it only does so on its own while animating or being dragged. */
function redraw(viewer: Viewer): void {
  if (!viewer.canvas.isConnected) return;
  try {
    // A step left and back right again, which the viewer's keyboard handler turns into two frames.
    for (const key of ['ArrowLeft', 'ArrowRight']) viewer.canvas.dispatchEvent(new KeyboardEvent('keydown', { key }));
  } catch (e) {
    warn('redraw failed', e);
  }
}

/** Follow the skin the canvas shows; hovering the skin history swaps it. */
function refreshSkin(viewer: Viewer): void {
  const url = viewer.canvas.dataset.texture || null;
  if (url === viewer.url) return;
  viewer.url = url;
  viewer.ears = null;
  viewer.loading = false;
  if (viewer.gpu) viewer.gpu.stale = true;
  if (!url) return;
  viewer.ears = earsFor(url, () => {
    if (viewer.url !== url || !viewer.loading) return;
    const ears = skins.get(url);
    if (ears instanceof Promise) return;
    viewer.loading = false;
    viewer.ears = ears ?? null;
    if (viewer.gpu) viewer.gpu.stale = true;
    syncUi(viewer);
    if (ears) redraw(viewer);
  });
  viewer.loading = skins.get(url) instanceof Promise;
}

function beginFrame(viewer: Viewer): void {
  const now = performance.now();
  viewer.frame = { injected: false, wings: false };
  if (!hostOf(viewer.canvas)) {
    viewer.url = null;
    viewer.ears = null;
    return;
  }
  refreshSkin(viewer);
  if (playing(viewer)) viewer.clock += Math.min(now - viewer.lastFrame, 100);
  viewer.lastFrame = now;
  if (now - viewer.uiChecked > 500) syncUi(viewer);
  viewer.fit = active(viewer) ? fitFor(viewer, viewer.ears as EarsSkin) : null;
}

// ---------------------------------------------------------------------------
// Keeping everything in the picture

/**
 * The viewer frames a plain player tightly, so ears, tails and wings would be
 * cut off at the edges. Work out how far the camera has to step back (and move
 * up or down) for the whole figure to stay visible from every side.
 */
function fitFor(viewer: Viewer, ears: EarsSkin): Fit {
  const canvas = viewer.canvas;
  const slim = canvas.dataset.model === 'slim';
  const aspect = canvas.width > 0 && canvas.height > 0 ? canvas.height / canvas.width : 1;
  const key = `${viewer.url}|${slim}|${aspect.toFixed(3)}|${canvas.hasAttribute('data-flip')}`;
  if (viewer.fit && viewer.fit.key === key) return viewer.fit;

  // The player itself, with room for the limbs to swing.
  const points: number[] = [];
  for (const x of [-8, 8]) for (const y of [-16, 16]) for (const z of [-5, 5]) points.push(x, y, z);
  // Tails and wings sway a little around this pose; the margin below covers that.
  for (const quad of buildQuads(ears.features, { slim, time: 0, limbSwing: 0, emissiveBody: false, available: ears.textures })) {
    const [x, offsetY, jointY] = placement(quad.part, slim);
    for (let v = 0; v < 4; v++) points.push(quad.positions[v * 3] + x, quad.positions[v * 3 + 1] + offsetY + jointY, quad.positions[v * 3 + 2]);
  }
  const flip = canvas.hasAttribute('data-flip') ? -1 : 1;
  const cosPitch = Math.cos(DEFAULT_PITCH);
  const sinPitch = Math.sin(DEFAULT_PITCH);
  const STEPS = 24;
  const measure = (focusY: number): { left: number; low: number; high: number } => {
    let left = 0;
    let low = Infinity;
    let high = -Infinity;
    for (let step = 0; step < STEPS; step++) {
      const yaw = (step / STEPS) * Math.PI * 2;
      const c = Math.cos(yaw);
      const s = Math.sin(yaw);
      for (let i = 0; i < points.length; i += 3) {
        const px = points[i] * flip;
        const py = (points[i + 1] - focusY) * flip;
        const pz = points[i + 2];
        const x = c * px + s * pz;
        const z0 = -s * px + c * pz;
        const y = cosPitch * py - sinPitch * z0;
        const z = sinPitch * py + cosPitch * z0;
        const depth = Math.max(CAMERA_DISTANCE - z, 1);
        left = Math.max(left, Math.abs((x * PROJECTION * aspect) / depth));
        const ndc = (y * PROJECTION) / depth;
        low = Math.min(low, ndc);
        high = Math.max(high, ndc);
      }
    }
    return { left, low, high };
  };

  const MARGIN = 0.96;
  let focusY = 0;
  let extent = measure(0);
  let zoom = 1;
  if (extent.high > MARGIN || extent.low < -MARGIN || extent.left > MARGIN) {
    // Centre the figure vertically first, then step back only as far as still needed.
    for (let i = 0; i < 4; i++) {
      focusY += (flip * ((extent.high + extent.low) / 2) * CAMERA_DISTANCE) / (PROJECTION * cosPitch);
      extent = measure(focusY);
    }
    const reach = Math.max(extent.high, -extent.low, extent.left);
    zoom = Math.max(0.55, Math.min(1, MARGIN / reach));
    // A figure that fits without stepping back is best left exactly where the site puts it.
    if (zoom === 1 && Math.abs(focusY) < 0.25) focusY = 0;
  }
  return { key, zoom, focusY };
}

// ---------------------------------------------------------------------------
// WebGL: what the viewer does in a frame

/** What we know about one context: the viewer's program and the state we disturb. */
interface Track {
  program: WebGLProgram | null;
  current: WebGLProgram | null;
  locations: WeakMap<WebGLUniformLocation, string>;
  uniforms: Map<WebGLProgram, Record<string, WebGLUniformLocation>>;
  /** Last values the viewer set, by uniform name. */
  values: Record<string, number[]>;
  caps: Record<number, boolean>;
  cull: number;
  front: number;
  offset: [number, number];
  unit: number;
  /** The texture the viewer believes is bound to unit 0. */
  texture0: WebGLTexture | null;
  /** The viewer's skin texture: the one bound when a frame starts. */
  skinTexture: WebGLTexture | null;
  /** Our edited copy of the skin is bound in place of the viewer's. */
  swapped: boolean;
}

const proto = (): Any => WebGL2RenderingContext.prototype;

/**
 * Erase regions, digitigrade legs and the jacket/tail swap change the body
 * itself, so the viewer draws from an edited copy of the skin while Ears is on.
 */
function bodyTexture(viewer: Viewer): WebGLTexture | null {
  const ears = active(viewer);
  if (!ears || !ears.bodyModified) return null;
  const gpu = gpuFor(viewer, ears);
  return gpu.body ?? (gpu.body = upload(viewer, ears.bodySkin));
}

/** Bind what should really be on unit 0: the viewer's texture, or our edited skin in its place. */
function syncTexture(viewer: Viewer): void {
  const t = viewer.track;
  const P = proto();
  const gl = viewer.gl;
  const body = t.texture0 !== null && t.texture0 === t.skinTexture ? bodyTexture(viewer) : null;
  if (!body && !t.swapped) return;
  if (t.unit !== GL_TEXTURE0) P.activeTexture.call(gl, GL_TEXTURE0);
  P.bindTexture.call(gl, GL_TEXTURE_2D, body ?? t.texture0);
  if (t.unit !== GL_TEXTURE0) P.activeTexture.call(gl, t.unit);
  t.swapped = !!body;
}

/** Before the viewer changes a texture: make sure it is its own that is bound. */
function unswap(viewer: Viewer): void {
  const t = viewer.track;
  if (!t.swapped) return;
  const P = proto();
  const gl = viewer.gl;
  if (t.unit !== GL_TEXTURE0) P.activeTexture.call(gl, GL_TEXTURE0);
  P.bindTexture.call(gl, GL_TEXTURE_2D, t.texture0);
  if (t.unit !== GL_TEXTURE0) P.activeTexture.call(gl, t.unit);
  t.swapped = false;
}

function hookContext(gl: GL, canvas: HTMLCanvasElement): void {
  for (const known of viewers) {
    if (known.gl === gl) return;
    if (!known.canvas.isConnected) viewers.delete(known);
  }
  const P = proto();
  const t: Track = {
    program: null, current: null, locations: new WeakMap(), uniforms: new Map(), values: {},
    caps: {}, cull: GL_BACK, front: GL_CCW, offset: [0, 0], unit: GL_TEXTURE0, texture0: null, skinTexture: null, swapped: false,
  };
  const viewer: Viewer = {
    canvas, gl, track: t, url: null, ears: null, loading: false, gpu: null, frame: { injected: true, wings: false }, fit: null,
    clock: 0, lastFrame: performance.now(), button: null, uiChecked: 0,
  };
  viewers.add(viewer);
  const g = gl as Any;
  const viewerProgram = (): boolean => t.current !== null && t.current === t.program;
  const nameOf = (location: WebGLUniformLocation | null): string | undefined => (location ? t.locations.get(location) : undefined);
  const guard = (what: string, run: () => void): void => {
    try {
      run();
    } catch (e) {
      warn(what, e);
    }
  };

  g.getUniformLocation = function (program: WebGLProgram, name: string) {
    const location = P.getUniformLocation.call(this, program, name);
    if (location) {
      t.locations.set(location, name);
      let map = t.uniforms.get(program);
      if (!map) t.uniforms.set(program, (map = {}));
      map[name] = location;
      if (map.pose && map.overlay && map.projection) t.program = program;
    }
    return location;
  };
  g.useProgram = function (program: WebGLProgram | null) {
    t.current = program;
    return P.useProgram.call(this, program);
  };
  for (const method of ['uniform1i', 'uniform1f', 'uniform2f', 'uniform3f']) {
    g[method] = function (location: WebGLUniformLocation | null, ...values: number[]) {
      const name = nameOf(location);
      if (name) {
        t.values[name] = values;
        // The viewer draws the base layer fully opaque; pixels Ears removed must stay empty instead.
        if (name === 'overlay' && values[0] === 0 && t.swapped) values = [1];
        if (name === 'projection' && viewer.fit && viewer.fit.zoom !== 1) values = [values[0] * viewer.fit.zoom, values[1] * viewer.fit.zoom];
      }
      return P[method].call(this, location, ...values);
    };
  }
  g.uniform3fv = function (location: WebGLUniformLocation | null, data: Any, ...rest: unknown[]) {
    const name = nameOf(location);
    if (name) {
      t.values[name] = Array.from(data as ArrayLike<number>);
      if (name === 'focus' && viewer.fit && viewer.fit.focusY !== 0 && data.length >= 3) {
        data = [data[0], data[1] + viewer.fit.focusY, data[2]];
      }
    }
    return P.uniform3fv.call(this, location, data, ...rest);
  };
  g.enable = function (cap: number) {
    t.caps[cap] = true;
    return P.enable.call(this, cap);
  };
  g.disable = function (cap: number) {
    t.caps[cap] = false;
    return P.disable.call(this, cap);
  };
  g.frontFace = function (mode: number) {
    t.front = mode;
    return P.frontFace.call(this, mode);
  };
  g.polygonOffset = function (factor: number, units: number) {
    t.offset = [factor, units];
    return P.polygonOffset.call(this, factor, units);
  };
  g.activeTexture = function (unit: number) {
    t.unit = unit;
    return P.activeTexture.call(this, unit);
  };
  g.bindTexture = function (target: number, texture: WebGLTexture | null) {
    if (target === GL_TEXTURE_2D && t.unit === GL_TEXTURE0) {
      t.texture0 = texture;
      t.swapped = false;
    }
    return P.bindTexture.call(this, target, texture);
  };
  // Anything that writes to the bound texture must reach the viewer's own one.
  for (const method of ['texImage2D', 'texSubImage2D', 'texParameteri', 'texParameterf', 'generateMipmap', 'texStorage2D']) {
    g[method] = function (...args: unknown[]) {
      unswap(viewer);
      return P[method].apply(this, args);
    };
  }
  g.viewport = function (...args: unknown[]) {
    // The first call of every frame.
    guard('frame setup failed', () => beginFrame(viewer));
    return P.viewport.apply(this, args);
  };
  g.clear = function (...args: unknown[]) {
    guard('skin swap failed', () => {
      if (viewerProgram()) {
        t.skinTexture = t.texture0;
        syncTexture(viewer);
      }
    });
    return P.clear.apply(this, args);
  };
  g.cullFace = function (mode: number) {
    // The outer layers come last, starting with their far sides: our parts go right before them.
    const v = t.values;
    if (mode === GL_FRONT && viewerProgram() && !viewer.frame.injected && v.overlay?.[0] === 1 && !v.cape?.[0] && !v.wing?.[0]) {
      viewer.frame.injected = true;
      guard('draw failed', () => inject(viewer));
    }
    t.cull = mode;
    return P.cullFace.call(this, mode);
  };
  g.drawArrays = function (...args: unknown[]) {
    if (viewerProgram()) {
      const v = t.values;
      if (v.wing?.[0]) viewer.frame.wings = true;
      // The cape stored in the skin takes the place of the player's own, like in game.
      if (v.cape?.[0] === 1 && !v.wing?.[0]) {
        const ears = active(viewer);
        if (ears && ears.features.capeEnabled && ears.textures.cape) return undefined;
      }
      // The body texture has to be in place for the outer layers too, which follow the cape.
      if (!t.swapped && t.texture0 === t.skinTexture) syncTexture(viewer);
    }
    return P.drawArrays.apply(this, args);
  };
}

function hookCanvas(): void {
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    const context = (original as Any).call(this, type, ...rest);
    try {
      if (context && type === 'webgl2' && hostOf(this)) hookContext(context as GL, this);
    } catch (e) {
      warn('could not hook canvas', e);
    }
    return context;
  } as Any;
}

// ---------------------------------------------------------------------------
// Drawing the Ears parts with the viewer's program

interface Batch {
  part: BodyPart;
  texture: WebGLTexture;
  emissive: boolean;
  decal: boolean;
  first: number;
  count: number;
}

interface Gpu {
  ears: EarsSkin;
  vao: WebGLVertexArrayObject;
  vertices: WebGLBuffer;
  indices: WebGLBuffer;
  indexCapacity: number;
  textures: Map<TexSource, { texture: WebGLTexture; scale: [number, number] }>;
  body: WebGLTexture | null;
  batches: Batch[];
  slim: boolean;
  key: string;
  stale: boolean;
}

function gpuFor(viewer: Viewer, ears: EarsSkin): Gpu {
  const P = proto();
  const gl = viewer.gl;
  if (viewer.gpu && (viewer.gpu.ears !== ears || viewer.gpu.stale)) {
    const old = viewer.gpu;
    viewer.gpu = null;
    unswap(viewer);
    P.deleteVertexArray.call(gl, old.vao);
    P.deleteBuffer.call(gl, old.vertices);
    P.deleteBuffer.call(gl, old.indices);
    for (const { texture } of old.textures.values()) P.deleteTexture.call(gl, texture);
    if (old.body) P.deleteTexture.call(gl, old.body);
  }
  if (viewer.gpu) return viewer.gpu;
  const vao = P.createVertexArray.call(gl);
  const vertices = P.createBuffer.call(gl);
  const indices = P.createBuffer.call(gl);
  const previous = P.getParameter.call(gl, gl.ARRAY_BUFFER_BINDING);
  P.bindVertexArray.call(gl, vao);
  P.bindBuffer.call(gl, gl.ARRAY_BUFFER, vertices);
  P.bindBuffer.call(gl, gl.ELEMENT_ARRAY_BUFFER, indices);
  let offset = 0;
  LAYOUT.forEach((size, index) => {
    P.enableVertexAttribArray.call(gl, index);
    P.vertexAttribPointer.call(gl, index, size, gl.FLOAT, false, STRIDE * 4, offset * 4);
    offset += size;
  });
  // The viewer keeps its vertex setup in the default vertex array.
  P.bindVertexArray.call(gl, null);
  P.bindBuffer.call(gl, gl.ARRAY_BUFFER, previous);
  return (viewer.gpu = { ears, vao, vertices, indices, indexCapacity: 0, textures: new Map(), body: null, batches: [], slim: false, key: '', stale: false });
}

/** Upload an image the way the viewer's shader reads textures: premultiplied, on a 64x64 grid. */
function upload(viewer: Viewer, img: RgbaImage): WebGLTexture {
  const P = proto();
  const gl = viewer.gl;
  const t = viewer.track;
  const fits = img.width <= GRID && img.height <= GRID;
  const width = fits ? GRID : img.width;
  const height = fits ? GRID : img.height;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const from = (y * img.width + x) * 4;
      const to = (y * width + x) * 4;
      const alpha = img.data[from + 3];
      data[to] = Math.round((img.data[from] * alpha) / 255);
      data[to + 1] = Math.round((img.data[from + 1] * alpha) / 255);
      data[to + 2] = Math.round((img.data[from + 2] * alpha) / 255);
      data[to + 3] = alpha;
    }
  }
  const texture = P.createTexture.call(gl);
  const flip = P.getParameter.call(gl, gl.UNPACK_FLIP_Y_WEBGL);
  const premultiply = P.getParameter.call(gl, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
  const alignment = P.getParameter.call(gl, gl.UNPACK_ALIGNMENT);
  P.activeTexture.call(gl, GL_TEXTURE0);
  P.bindTexture.call(gl, GL_TEXTURE_2D, texture);
  P.pixelStorei.call(gl, gl.UNPACK_FLIP_Y_WEBGL, false);
  P.pixelStorei.call(gl, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  P.pixelStorei.call(gl, gl.UNPACK_ALIGNMENT, 4);
  P.texImage2D.call(gl, GL_TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  // Like the viewer's own textures: its shader does the pixel-art filtering itself.
  P.texParameteri.call(gl, GL_TEXTURE_2D, gl.TEXTURE_MIN_FILTER, fits ? gl.LINEAR : gl.NEAREST);
  P.texParameteri.call(gl, GL_TEXTURE_2D, gl.TEXTURE_MAG_FILTER, fits ? gl.LINEAR : gl.NEAREST);
  P.texParameteri.call(gl, GL_TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  P.texParameteri.call(gl, GL_TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  P.pixelStorei.call(gl, gl.UNPACK_FLIP_Y_WEBGL, flip);
  P.pixelStorei.call(gl, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
  P.pixelStorei.call(gl, gl.UNPACK_ALIGNMENT, alignment);
  // Back to what was really bound (possibly our edited skin).
  P.bindTexture.call(gl, GL_TEXTURE_2D, t.swapped && viewer.gpu?.body ? viewer.gpu.body : t.texture0);
  P.activeTexture.call(gl, t.unit);
  return texture;
}

function textureOf(viewer: Viewer, gpu: Gpu, source: TexSource): { texture: WebGLTexture; scale: [number, number] } | undefined {
  let entry = gpu.textures.get(source);
  if (entry) return entry;
  const img = gpu.ears.textures[source];
  if (!img) return undefined;
  const fits = img.width <= GRID && img.height <= GRID;
  // What one unit of uv is in the shader's pixel grid.
  entry = { texture: upload(viewer, img), scale: fits ? [img.width, img.height] : [GRID, GRID] };
  gpu.textures.set(source, entry);
  return entry;
}

/** Upload the quads for a pose, grouped into draws that share a material. */
function buildBatches(viewer: Viewer, gpu: Gpu, quads: Quad[], slim: boolean): void {
  const P = proto();
  const gl = viewer.gl;
  const groups = new Map<string, Quad[]>();
  for (const q of quads) {
    const decal = q.tag === 'body' || q.tag === 'bodyOverlay';
    const key = `${q.pass}|${q.emissive ? 1 : 0}|${decal ? 1 : 0}|${q.tex}|${q.emissive ? q.part : ''}`;
    let list = groups.get(key);
    if (!list) groups.set(key, (list = []));
    list.push(q);
  }
  // Solid parts first, then the translucent jacket layer; the glowing copies after each.
  const order = [...groups.keys()].sort();
  const data = new Float32Array(quads.length * 4 * STRIDE);
  gpu.batches = [];
  gpu.slim = slim;
  let quad = 0;
  for (const key of order) {
    const list = groups.get(key) as Quad[];
    const head = list[0];
    const tex = textureOf(viewer, gpu, head.tex);
    if (!tex) continue;
    const first = quad;
    for (const q of list) {
      const [x, offsetY, jointY, swing] = placement(q.part, slim);
      let u0 = Infinity;
      let v0 = Infinity;
      let u1 = -Infinity;
      let v1 = -Infinity;
      for (let v = 0; v < 4; v++) {
        u0 = Math.min(u0, q.uvs[v * 2] * tex.scale[0]);
        u1 = Math.max(u1, q.uvs[v * 2] * tex.scale[0]);
        v0 = Math.min(v0, q.uvs[v * 2 + 1] * tex.scale[1]);
        v1 = Math.max(v1, q.uvs[v * 2 + 1] * tex.scale[1]);
      }
      // The shader never samples outside these: no bleeding in from the neighbouring pixels.
      const uMid = (u0 + u1) / 2;
      const vMid = (v0 + v1) / 2;
      const bounds = [Math.min(u0 + 0.5, uMid), Math.min(v0 + 0.5, vMid), Math.max(u1 - 0.5, uMid), Math.max(v1 - 0.5, vMid)];
      for (let v = 0; v < 4; v++) {
        const at = (quad * 4 + v) * STRIDE;
        data[at] = q.positions[v * 3] + x;
        data[at + 1] = q.positions[v * 3 + 1] + offsetY;
        data[at + 2] = q.positions[v * 3 + 2];
        data[at + 3] = q.normal[0];
        data[at + 4] = q.normal[1];
        data[at + 5] = q.normal[2];
        data[at + 6] = jointY;
        data[at + 7] = swing;
        data[at + 8] = q.uvs[v * 2] * tex.scale[0];
        data[at + 9] = q.uvs[v * 2 + 1] * tex.scale[1];
        data.set(bounds, at + 10);
      }
      quad++;
    }
    gpu.batches.push({
      part: head.part, texture: tex.texture, emissive: head.emissive,
      decal: head.tag === 'body' || head.tag === 'bodyOverlay', first, count: quad - first,
    });
  }
  const previous = P.getParameter.call(gl, gl.ARRAY_BUFFER_BINDING);
  P.bindBuffer.call(gl, gl.ARRAY_BUFFER, gpu.vertices);
  P.bufferData.call(gl, gl.ARRAY_BUFFER, data.subarray(0, quad * 4 * STRIDE), gl.DYNAMIC_DRAW);
  P.bindBuffer.call(gl, gl.ARRAY_BUFFER, previous);
  if (quad > gpu.indexCapacity) {
    const index = new Uint16Array(quad * 6);
    for (let i = 0; i < quad; i++) index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    P.bindVertexArray.call(gl, gpu.vao);
    P.bufferData.call(gl, gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    P.bindVertexArray.call(gl, null);
    gpu.indexCapacity = quad;
  }
}

/**
 * The normal that, after the viewer's shader has posed it with a body part,
 * points straight at the light: glowing parts drawn with it come out at full
 * brightness.
 */
function brightNormal(t: Track, part: BodyPart, slim: boolean): [number, number, number] {
  const pose = t.values.pose ?? [0, 0, 0];
  const turn = (a: number, b: number, angle: number): [number, number] => {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return [c * a - s * b, s * a + c * b];
  };
  let [x, y, z] = LIGHT;
  // Undo pitch, yaw, the upside-down flip and the limb's swing, in that order.
  [y, z] = turn(y, z, -pose[1]);
  [x, z] = turn(x, z, pose[0]);
  if (t.values.inverted?.[0]) {
    x = -x;
    y = -y;
  }
  [y, z] = turn(y, z, -((placement(part, slim)[3] * Math.PI) / 180) * pose[2]);
  return [x, y, z];
}

function inject(viewer: Viewer): void {
  const ears = active(viewer);
  const t = viewer.track;
  if (!ears || !t.program) return;
  const uniforms = t.uniforms.get(t.program);
  if (!uniforms || !uniforms.overlay) return;
  const P = proto();
  const gl = viewer.gl;
  const gpu = gpuFor(viewer, ears);

  const slim = viewer.canvas.dataset.model === 'slim';
  const moving = playing(viewer);
  const animated = isAnimated(ears.features);
  const time = viewer.clock / 50;
  const elytra = viewer.frame.wings;
  const hasCape = !!ears.features.capeEnabled && !elytra;
  // The sway the viewer gives its own capes: its phase runs at a quarter of the walk cycle's.
  const flip = viewer.canvas.hasAttribute('data-flip');
  const phase = (flip ? 1.5 : 0.5) * Math.PI + (viewer.clock * Math.PI) / 750;
  const capeAngle = 18 - 6 * Math.sin(phase / 4);
  const key = `${slim}|${elytra}|${animated ? `${time}|${moving}` : ''}|${hasCape ? capeAngle.toFixed(2) : ''}`;
  if (key !== gpu.key) {
    gpu.key = key;
    buildBatches(viewer, gpu, buildQuads(ears.features, { slim, time, limbSwing: moving ? 0.6 : 0, elytra, capeAngle, available: ears.textures }), slim);
  }
  if (!gpu.batches.length) return;

  P.bindVertexArray.call(gl, gpu.vao);
  P.activeTexture.call(gl, GL_TEXTURE0);
  P.enable.call(gl, GL_BLEND);
  P.enable.call(gl, GL_CULL_FACE);
  P.cullFace.call(gl, GL_BACK);
  P.frontFace.call(gl, GL_CCW);
  P.uniform1i.call(gl, uniforms.overlay, 1);
  if (uniforms.cape) P.uniform1i.call(gl, uniforms.cape, 0);
  if (uniforms.wing) P.uniform1f.call(gl, uniforms.wing, 0);
  // Fully opaque pixels first, so that soft edges and translucent pixels blend over whatever ends up behind them.
  for (const solidOnly of uniforms.solidOnly ? [1, 0] : [0]) {
    if (uniforms.solidOnly) P.uniform1i.call(gl, uniforms.solidOnly, solidOnly);
    for (const batch of gpu.batches) {
      if (batch.emissive) {
        // One constant normal for the whole batch in place of the per-vertex ones.
        P.disableVertexAttribArray.call(gl, 1);
        P.vertexAttrib3f.call(gl, 1, ...brightNormal(t, batch.part, gpu.slim));
      } else {
        P.enableVertexAttribArray.call(gl, 1);
      }
      if (batch.decal) {
        P.enable.call(gl, GL_POLYGON_OFFSET_FILL);
        P.polygonOffset.call(gl, -1, -2);
      } else {
        P.disable.call(gl, GL_POLYGON_OFFSET_FILL);
      }
      P.bindTexture.call(gl, GL_TEXTURE_2D, batch.texture);
      P.drawElements.call(gl, gl.TRIANGLES, batch.count * 6, gl.UNSIGNED_SHORT, batch.first * 12);
    }
  }
  P.enableVertexAttribArray.call(gl, 1);

  // Put back everything the viewer had set for its next draw.
  const v = t.values;
  for (const name of ['overlay', 'cape', 'solidOnly']) {
    if (uniforms[name]) P.uniform1i.call(gl, uniforms[name], v[name]?.[0] ?? 0);
  }
  if (uniforms.wing) P.uniform1f.call(gl, uniforms.wing, v.wing?.[0] ?? 0);
  for (const cap of [GL_BLEND, GL_CULL_FACE, GL_POLYGON_OFFSET_FILL]) {
    if (t.caps[cap]) P.enable.call(gl, cap);
    else P.disable.call(gl, cap);
  }
  P.cullFace.call(gl, t.cull);
  P.frontFace.call(gl, t.front);
  P.polygonOffset.call(gl, t.offset[0], t.offset[1]);
  P.bindTexture.call(gl, GL_TEXTURE_2D, t.swapped && gpu.body ? gpu.body : t.texture0);
  P.activeTexture.call(gl, t.unit);
  P.bindVertexArray.call(gl, null);
}

// ---------------------------------------------------------------------------
// Page interface: the toggle next to the viewer's own buttons, and the frame

function createButton(): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.earsmc = 'toggle';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '21');
  svg.setAttribute('height', '21');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('fill-rule', 'evenodd');
  path.setAttribute('d', EARS_ICON_PATH);
  svg.appendChild(path);
  button.appendChild(svg);
  button.addEventListener('click', () => {
    enabled = !enabled;
    writeEnabled(enabled);
    for (const viewer of viewers) {
      syncUi(viewer);
      redraw(viewer);
    }
  });
  return button;
}

function syncButton(viewer: Viewer, host: HTMLElement): void {
  // Only for the site's own renderer: another viewer put in its place (NameMC Extras) is left alone.
  const ours = !!viewer.track.program;
  const hasEars = ours && (!!viewer.ears || (viewer.loading && !!viewer.button && !viewer.button.hidden)) && !viewer.canvas.hidden;
  if (!viewer.button) {
    if (!hasEars) return;
    viewer.button = createButton();
  }
  const button = viewer.button;
  const peer = host.querySelector<HTMLElement>('button[data-elytra]') ?? host.querySelector<HTMLElement>('button[data-play]');
  if (!peer || !peer.parentElement) {
    button.remove();
    return;
  }
  if (button.parentElement !== peer.parentElement) {
    // Look like the site's own buttons: same class and the attributes its style sheets key on.
    button.className = peer.className;
    for (const { name, value } of Array.from(peer.attributes)) {
      if (name === 'data-icon' || name.startsWith('data-astro-cid-')) button.setAttribute(name, value);
    }
    peer.parentElement.appendChild(button);
  }
  // The site's pressed look (its elytra button) comes from these two properties.
  if (enabled) {
    button.style.setProperty('--fill', 'var(--primary)');
    button.style.setProperty('--hover', 'var(--primary-hover)');
  } else {
    button.style.removeProperty('--fill');
    button.style.removeProperty('--hover');
  }
  button.hidden = !hasEars;
  button.title = 'Ears';
  button.setAttribute('aria-label', 'Ears');
  button.setAttribute('aria-pressed', String(enabled));
}

/**
 * NameMC's canvas is narrower than the card it sits in. A plain player never
 * reaches its edges, but tails, wings and wide ears do and get cut off, so for
 * Ears skins the canvas takes the card's full width. The height stays as it
 * was, and the viewer adapts its picture to the new shape by itself.
 */
function syncFrame(viewer: Viewer, host: HTMLElement, remeasure = false): void {
  const canvas = viewer.canvas;
  // While the next skin is on its way the frame stays as it is, so it does not jump twice.
  if (viewer.loading && !remeasure) return;
  const widen = !!active(viewer) && !canvas.hidden;
  const applied = canvas.dataset.earsmcWide === '1';
  if (applied && (!widen || remeasure)) {
    canvas.style.removeProperty('width');
    canvas.style.removeProperty('height');
    canvas.style.removeProperty('aspect-ratio');
    delete canvas.dataset.earsmcWide;
  } else if (applied === widen) {
    return;
  }
  if (!widen) return;
  const rect = canvas.getBoundingClientRect();
  // Nothing to gain when the card is no wider than the canvas (narrow screens).
  if (rect.height > 0 && host.clientWidth > rect.width + 1) {
    canvas.style.setProperty('height', `${rect.height}px`);
    canvas.style.setProperty('width', '100%');
    canvas.style.setProperty('aspect-ratio', 'auto');
    canvas.dataset.earsmcWide = '1';
  }
}

function syncUi(viewer: Viewer): void {
  viewer.uiChecked = performance.now();
  const host = hostOf(viewer.canvas);
  if (!host || !viewer.canvas.isConnected) {
    if (!viewer.canvas.isConnected) viewers.delete(viewer);
    return;
  }
  try {
    syncButton(viewer, host);
    syncFrame(viewer, host);
  } catch (e) {
    warn('could not update the page', e);
  }
}

function watchPage(): void {
  window.addEventListener('resize', () => {
    for (const viewer of viewers) {
      const host = hostOf(viewer.canvas);
      if (host) syncFrame(viewer, host, true);
    }
  });
  // Pausing stops the viewer's render loop; draw one more frame so the pose settles.
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-play]') : null;
    if (!target) return;
    setTimeout(() => {
      for (const viewer of viewers) if (hostOf(viewer.canvas)?.contains(target)) redraw(viewer);
    }, 0);
  });
}

// ---------------------------------------------------------------------------

hookCanvas();
watchPage();
