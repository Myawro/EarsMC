// Crafty.gg integration.
//
// Crafty.gg draws players with its own Rust/WebAssembly viewer on WebGL2. There
// is no scene graph to add objects to, but the viewer draws every body part
// with one shader program and a separate model-view matrix, in units of skin
// pixels centred on the part. So we:
//
//  * wrap the viewer's WebAssembly exports to learn which skin file each viewer
//    was given (and to hand it the Ears-processed body when a skin needs it);
//  * watch the viewer's WebGL calls to learn the matrix of every body part;
//  * draw the Ears geometry with the viewer's own program, in the same frame,
//    right after the solid body and before the translucent outer layers.
//
// Camera, poses, lighting, capes and the page interface stay the site's own.

import { loadEarsSkin, type EarsSkin, type TexSource } from '../../core/skin.ts';
import { decodePng, encodePng, isPng } from '../../core/png.ts';
import { buildQuads, isAnimated, type BodyPart, type Quad } from '../../core/render.ts';
import { EARS_ICON_PATH, readEnabled, warn, writeEnabled } from '../shared/util.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
type GL = WebGL2RenderingContext;

let enabled = readEnabled();

// The viewer keeps all boxes in one index buffer, 36 indices (144 bytes) each.
const BOX_BYTES = 144;
const BASE_BOX: Record<number, BodyPart> = { 0: 'head', 2: 'torso', 4: 'rightArm', 6: 'leftArm', 8: 'rightLeg', 10: 'leftLeg' };
const CAPE_BOX = 12;
const ELYTRA_BOXES = [13, 14];

const GL_BLEND = 3042;
const GL_CULL_FACE = 2884;
const GL_POLYGON_OFFSET_FILL = 32823;
const GL_BACK = 1029;
const GL_CCW = 2305;
const GL_TEXTURE_2D = 3553;
const GL_TEXTURE0 = 33984;

// ---------------------------------------------------------------------------
// Viewers (one per canvas), known through the WebAssembly exports

interface Wasm {
  memory: WebAssembly.Memory;
  viewer_set_skin: (ptr: number, bytes: number, len: number, model: number, modelLen: number) => unknown;
  viewer_model?: (ptr: number) => [number, number];
  __wbindgen_malloc: (size: number, align: number) => number;
  __wbindgen_free: (ptr: number, size: number, align: number) => void;
}

interface Viewer {
  ptr: number;
  wasm: Wasm;
  /** Draw a frame now (through our wrapper), for pages that only draw on demand. */
  redraw: ((now: number) => void) | null;
  canvas: HTMLCanvasElement | null;
  /** The skin file the page gave the viewer, and the model it asked for (null = detect). */
  original: Uint8Array | null;
  model: string | null;
  ears: EarsSkin | null;
  /** The page-visible skin is currently our Ears-processed one. */
  bodyApplied: boolean;
  gpu: Gpu | null;
  button: HTMLButtonElement | null;
  /** When the button's place and look were last checked against the page. */
  buttonChecked: number;
  elytraSeen: boolean;
}

const viewers = new Map<number, Viewer>();
/** The viewer whose `render` is running right now. */
let rendering: Viewer | null = null;
let frame: Frame | null = null;

function utf8(wasm: Wasm, ptr: number, len: number): string {
  return new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, ptr, len).slice());
}

function toWasm(wasm: Wasm, bytes: Uint8Array): number {
  const ptr = wasm.__wbindgen_malloc(bytes.length, 1) >>> 0;
  new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
  return ptr;
}

/** Give the viewer a skin file. The viewer takes ownership of both buffers. */
function setSkin(viewer: Viewer, bytes: Uint8Array, model: string | null): unknown {
  const wasm = viewer.wasm;
  const modelBytes = model ? new TextEncoder().encode(model) : null;
  const bytesPtr = toWasm(wasm, bytes);
  const modelPtr = modelBytes ? toWasm(wasm, modelBytes) : 0;
  return wasm.viewer_set_skin(viewer.ptr, bytesPtr, bytes.length, modelPtr, modelBytes ? modelBytes.length : 0);
}

function currentModel(viewer: Viewer): string | null {
  const wasm = viewer.wasm;
  if (!wasm.viewer_model) return viewer.model;
  try {
    const [ptr, len] = wasm.viewer_model(viewer.ptr);
    const model = utf8(wasm, ptr >>> 0, len);
    wasm.__wbindgen_free(ptr, len, 1);
    return model || viewer.model;
  } catch {
    return viewer.model;
  }
}

/**
 * Erase regions, digitigrade legs and the jacket/tail swap change the body
 * itself, so the viewer gets an edited copy of the skin while Ears is on.
 */
function syncBody(viewer: Viewer): void {
  const want = enabled && !!viewer.ears && viewer.ears.bodyModified;
  if (want === viewer.bodyApplied || !viewer.original) return;
  try {
    // Fix the arm model first: detection must not look at the edited pixels.
    const model = viewer.model ?? currentModel(viewer);
    setSkin(viewer, want && viewer.ears ? encodePng(viewer.ears.bodySkin) : viewer.original, model);
    viewer.bodyApplied = want;
  } catch (e) {
    warn('could not update the skin', e);
  }
}

function onSetSkin(wasm: Wasm, original: Wasm['viewer_set_skin'], args: [number, number, number, number, number]): unknown {
  const [ptr, bytesPtr, len, modelPtr, modelLen] = args;
  let viewer = viewers.get(ptr);
  if (!viewer) {
    viewer = { ptr, wasm, redraw: null, canvas: null, original: null, model: null, ears: null, bodyApplied: false, gpu: null, button: null, buttonChecked: 0, elytraSeen: false };
    viewers.set(ptr, viewer);
  }
  try {
    viewer.original = new Uint8Array(wasm.memory.buffer, bytesPtr >>> 0, len).slice();
    viewer.model = modelPtr ? utf8(wasm, modelPtr >>> 0, modelLen) : null;
    viewer.ears = null;
    viewer.bodyApplied = false;
    if (viewer.gpu) viewer.gpu.stale = true;
    if (isPng(viewer.original)) viewer.ears = loadEarsSkin(decodePng(viewer.original));
  } catch (e) {
    viewer.ears = null;
    warn('could not read skin', e);
  }
  const result = original(ptr, bytesPtr, len, modelPtr, modelLen);
  syncBody(viewer);
  syncButton(viewer);
  return result;
}

function wrapExports(exports: Any): Any {
  if (typeof exports.viewer_set_skin !== 'function' || typeof exports.viewer_render !== 'function') return exports;
  const wasm = exports as Wasm;
  const wrapped: Record<string, unknown> = {};
  for (const key of Object.keys(exports)) wrapped[key] = exports[key];

  wrapped.viewer_new = (canvas: Any, ...rest: unknown[]) => {
    const result = exports.viewer_new(canvas, ...rest);
    try {
      const ptr = Array.isArray(result) ? result[0] : result;
      const failed = Array.isArray(result) && result[2];
      if (!failed && typeof ptr === 'number') {
        const old = viewers.get(ptr);
        if (old) forget(old);
        viewers.set(ptr, { ptr, wasm, redraw: null, canvas: canvas instanceof HTMLCanvasElement ? canvas : null, original: null, model: null, ears: null, bodyApplied: false, gpu: null, button: null, buttonChecked: 0, elytraSeen: false });
      }
    } catch (e) {
      warn('could not track viewer', e);
    }
    return result;
  };
  wrapped.viewer_set_skin = (...args: [number, number, number, number, number]) => onSetSkin(wasm, exports.viewer_set_skin, args);
  wrapped.viewer_clear_skin = (ptr: number, ...rest: unknown[]) => {
    const viewer = viewers.get(ptr);
    if (viewer) {
      viewer.original = null;
      viewer.ears = null;
      viewer.bodyApplied = false;
      syncButton(viewer);
    }
    return exports.viewer_clear_skin(ptr, ...rest);
  };
  wrapped.viewer_render = (ptr: number, now: number, ...rest: unknown[]) => {
    const viewer = viewers.get(ptr) ?? null;
    if (viewer && !viewer.redraw) viewer.redraw = (at) => void (wrapped.viewer_render as Any)(ptr, at);
    rendering = viewer;
    frame = viewer ? newFrame(now) : null;
    try {
      const result = exports.viewer_render(ptr, now, ...rest);
      // Nothing translucent was drawn, so the usual moment never came.
      if (viewer && frame && !frame.injected && frame.gl) inject(viewer, frame, frame.gl);
      if (viewer && frame) viewer.elytraSeen = frame.elytra;
      if (viewer && viewer.ears && performance.now() - viewer.buttonChecked > 500) syncButton(viewer);
      return result;
    } finally {
      rendering = null;
      frame = null;
    }
  };
  for (const name of ['viewer_dispose', '__wbg_viewer_free']) {
    if (typeof exports[name] !== 'function') continue;
    wrapped[name] = (ptr: number, ...rest: unknown[]) => {
      const viewer = viewers.get(ptr);
      if (viewer) forget(viewer);
      return exports[name](ptr, ...rest);
    };
  }
  return wrapped;
}

function forget(viewer: Viewer): void {
  viewers.delete(viewer.ptr);
  viewer.button?.remove();
  viewer.button = null;
  // The context goes away with the viewer; its objects need no cleanup.
  viewer.gpu = null;
}

function hookWebAssembly(): void {
  const wrapResult = (result: Any): Any => {
    try {
      const instance = result instanceof WebAssembly.Instance ? result : result?.instance;
      if (!(instance instanceof WebAssembly.Instance)) return result;
      const wrapped = wrapExports(instance.exports);
      if (wrapped === instance.exports) return result;
      // `exports` lives on the prototype; an own property takes its place.
      const proxy = Object.create(WebAssembly.Instance.prototype);
      Object.defineProperty(proxy, 'exports', { value: wrapped, enumerable: true });
      return result instanceof WebAssembly.Instance ? proxy : { ...result, instance: proxy };
    } catch (e) {
      warn('could not hook the viewer', e);
      return result;
    }
  };
  for (const name of ['instantiate', 'instantiateStreaming'] as const) {
    const original = (WebAssembly as Any)[name];
    if (typeof original !== 'function') continue;
    (WebAssembly as Any)[name] = function (this: unknown, ...args: unknown[]) {
      return original.apply(WebAssembly, args).then(wrapResult);
    };
  }
}

// ---------------------------------------------------------------------------
// WebGL: what the viewer does in a frame

interface Frame {
  now: number;
  gl: GL | null;
  injected: boolean;
  /** Model-view matrix of each body part's solid box, as drawn this frame. */
  parts: Partial<Record<BodyPart, Float32Array>>;
  elytra: boolean;
}

function newFrame(now: number): Frame {
  return { now, gl: null, injected: false, parts: {}, elytra: false };
}

/** What we know about one context: the viewer's program and the state we disturb. */
interface Track {
  program: WebGLProgram | null;
  current: WebGLProgram | null;
  locations: WeakMap<WebGLUniformLocation, string>;
  uniforms: Map<WebGLProgram, Record<string, WebGLUniformLocation>>;
  /** Last values the viewer set, by uniform name. */
  values: Record<string, Any>;
  caps: Record<number, boolean>;
  cull: number;
  /** Winding the viewer treats as front-facing; it flips this for the mirrored elytra wing. */
  front: number;
  offset: [number, number];
  vao: WebGLVertexArrayObject | null;
  unit: number;
  texture0: WebGLTexture | null;
}

const tracks = new WeakMap<GL, Track>();
const proto = (): Any => WebGL2RenderingContext.prototype;

function hookContext(gl: GL): void {
  if (tracks.has(gl)) return;
  const P = proto();
  const t: Track = {
    program: null, current: null, locations: new WeakMap(), uniforms: new Map(), values: {},
    caps: {}, cull: GL_BACK, front: GL_CCW, offset: [0, 0], vao: null, unit: GL_TEXTURE0, texture0: null,
  };
  tracks.set(gl, t);
  const g = gl as Any;
  const viewerProgram = (): boolean => t.current !== null && t.current === t.program;
  const nameOf = (location: WebGLUniformLocation | null): string | undefined => (location ? t.locations.get(location) : undefined);

  g.getUniformLocation = function (program: WebGLProgram, name: string) {
    const location = P.getUniformLocation.call(this, program, name);
    if (location) {
      t.locations.set(location, name);
      let map = t.uniforms.get(program);
      if (!map) t.uniforms.set(program, (map = {}));
      map[name] = location;
      if (name === 'u_model_view' || name === 'u_fullbright') {
        if (map.u_model_view && map.u_fullbright) t.program = program;
      }
    }
    return location;
  };
  g.useProgram = function (program: WebGLProgram | null) {
    t.current = program;
    return P.useProgram.call(this, program);
  };
  for (const method of ['uniformMatrix4fv', 'uniformMatrix3fv']) {
    g[method] = function (location: WebGLUniformLocation | null, transpose: boolean, data: Any, ...rest: unknown[]) {
      const name = nameOf(location);
      if (name === 'u_model_view' || name === 'u_normal_matrix') t.values[name] = new Float32Array(data);
      return P[method].call(this, location, transpose, data, ...rest);
    };
  }
  for (const method of ['uniform1f', 'uniform3f', 'uniform4f']) {
    g[method] = function (location: WebGLUniformLocation | null, ...values: number[]) {
      const name = nameOf(location);
      // The viewer draws the base layer fully opaque; pixels Ears erased must stay empty instead.
      if (name === 'u_alpha_test' && values[0] === 0 && rendering && rendering.bodyApplied) values = [0.5];
      if (name) t.values[name] = values;
      return P[method].call(this, location, ...values);
    };
  }
  g.enable = function (cap: number) {
    t.caps[cap] = true;
    return P.enable.call(this, cap);
  };
  g.disable = function (cap: number) {
    t.caps[cap] = false;
    return P.disable.call(this, cap);
  };
  g.cullFace = function (mode: number) {
    t.cull = mode;
    return P.cullFace.call(this, mode);
  };
  g.frontFace = function (mode: number) {
    t.front = mode;
    return P.frontFace.call(this, mode);
  };
  g.polygonOffset = function (factor: number, units: number) {
    t.offset = [factor, units];
    return P.polygonOffset.call(this, factor, units);
  };
  g.bindVertexArray = function (vao: WebGLVertexArrayObject | null) {
    t.vao = vao;
    return P.bindVertexArray.call(this, vao);
  };
  g.activeTexture = function (unit: number) {
    t.unit = unit;
    return P.activeTexture.call(this, unit);
  };
  g.bindTexture = function (target: number, texture: WebGLTexture | null) {
    if (target === GL_TEXTURE_2D && t.unit === GL_TEXTURE0) t.texture0 = texture;
    return P.bindTexture.call(this, target, texture);
  };
  g.bindFramebuffer = function (...args: unknown[]) {
    // Leaving the scene's render target (post-processing): last chance to draw into it.
    const viewer = rendering;
    const f = frame;
    if (viewer && f && !f.injected && f.gl === this && Object.keys(f.parts).length) {
      try {
        inject(viewer, f, this);
      } catch (e) {
        warn('draw failed', e);
      }
    }
    return P.bindFramebuffer.apply(this, args);
  };
  g.drawElements = function (mode: number, count: number, type: number, offset: number) {
    const viewer = rendering;
    const f = frame;
    if (viewer && f && viewerProgram()) {
      f.gl = this;
      const box = offset / BOX_BYTES;
      const part = BASE_BOX[box];
      if (part && !t.caps[GL_BLEND] && t.values.u_model_view) f.parts[part] = t.values.u_model_view;
      if (ELYTRA_BOXES.includes(box)) f.elytra = true;
      // The translucent outer layers come last: our parts go right before them.
      if (!f.injected && t.caps[GL_BLEND]) {
        try {
          inject(viewer, f, this);
        } catch (e) {
          warn('draw failed', e);
        }
      }
      if (box === CAPE_BOX && enabled && viewer.ears && viewer.ears.features.capeEnabled && viewer.ears.textures.cape) return undefined;
    }
    return P.drawElements.call(this, mode, count, type, offset);
  };
}

function hookCanvas(): void {
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    const context = (original as Any).call(this, type, ...rest);
    try {
      if (context && type === 'webgl2') hookContext(context as GL);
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
  translucent: boolean;
  emissive: boolean;
  decal: boolean;
  first: number;
  count: number;
}

interface Gpu {
  gl: GL;
  ears: EarsSkin;
  vao: WebGLVertexArrayObject;
  vertices: WebGLBuffer;
  indices: WebGLBuffer;
  indexCapacity: number;
  textures: Map<TexSource, { texture: WebGLTexture; translucent: boolean }>;
  batches: Batch[];
  key: string;
  stale: boolean;
}

function createGpu(gl: GL, ears: EarsSkin): Gpu {
  const P = proto();
  const vao = P.createVertexArray.call(gl);
  const vertices = P.createBuffer.call(gl);
  const indices = P.createBuffer.call(gl);
  const previous = P.getParameter.call(gl, gl.ARRAY_BUFFER_BINDING);
  P.bindVertexArray.call(gl, vao);
  P.bindBuffer.call(gl, gl.ARRAY_BUFFER, vertices);
  P.bindBuffer.call(gl, gl.ELEMENT_ARRAY_BUFFER, indices);
  // Same layout as the viewer's program expects: position, normal, uv.
  for (const [index, size, offset] of [[0, 3, 0], [1, 3, 12], [2, 2, 24]]) {
    P.enableVertexAttribArray.call(gl, index);
    P.vertexAttribPointer.call(gl, index, size, gl.FLOAT, false, 32, offset);
  }
  P.bindVertexArray.call(gl, null);
  P.bindBuffer.call(gl, gl.ARRAY_BUFFER, previous);
  return { gl, ears, vao, vertices, indices, indexCapacity: 0, textures: new Map(), batches: [], key: '', stale: false };
}

function disposeGpu(gpu: Gpu): void {
  const P = proto();
  const gl = gpu.gl;
  P.deleteVertexArray.call(gl, gpu.vao);
  P.deleteBuffer.call(gl, gpu.vertices);
  P.deleteBuffer.call(gl, gpu.indices);
  for (const { texture } of gpu.textures.values()) P.deleteTexture.call(gl, texture);
}

function textureOf(gpu: Gpu, source: TexSource, t: Track): { texture: WebGLTexture; translucent: boolean } | undefined {
  let entry = gpu.textures.get(source);
  if (entry) return entry;
  const img = gpu.ears.textures[source];
  if (!img) return undefined;
  const P = proto();
  const gl = gpu.gl;
  const texture = P.createTexture.call(gl);
  const flip = P.getParameter.call(gl, gl.UNPACK_FLIP_Y_WEBGL);
  const premultiply = P.getParameter.call(gl, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
  const alignment = P.getParameter.call(gl, gl.UNPACK_ALIGNMENT);
  P.activeTexture.call(gl, GL_TEXTURE0);
  P.bindTexture.call(gl, GL_TEXTURE_2D, texture);
  P.pixelStorei.call(gl, gl.UNPACK_FLIP_Y_WEBGL, false);
  P.pixelStorei.call(gl, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  P.pixelStorei.call(gl, gl.UNPACK_ALIGNMENT, 4);
  P.texImage2D.call(gl, GL_TEXTURE_2D, 0, gl.RGBA, img.width, img.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, img.data);
  P.texParameteri.call(gl, GL_TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  P.texParameteri.call(gl, GL_TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  P.texParameteri.call(gl, GL_TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  P.texParameteri.call(gl, GL_TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  P.pixelStorei.call(gl, gl.UNPACK_FLIP_Y_WEBGL, flip);
  P.pixelStorei.call(gl, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
  P.pixelStorei.call(gl, gl.UNPACK_ALIGNMENT, alignment);
  P.bindTexture.call(gl, GL_TEXTURE_2D, t.texture0);
  P.activeTexture.call(gl, t.unit);
  let translucent = false;
  for (let i = 3; i < img.data.length; i += 4) {
    if (img.data[i] !== 0 && img.data[i] !== 255) {
      translucent = true;
      break;
    }
  }
  entry = { texture, translucent };
  gpu.textures.set(source, entry);
  return entry;
}

/** Upload the quads for a pose, grouped into draws that share a part and material. */
function buildBatches(gpu: Gpu, quads: Quad[], t: Track): void {
  const P = proto();
  const gl = gpu.gl;
  const groups = new Map<string, Quad[]>();
  for (const q of quads) {
    const decal = q.tag === 'body' || q.tag === 'bodyOverlay';
    const key = `${q.pass}|${q.emissive ? 1 : 0}|${q.part}|${q.tex}|${decal ? 1 : 0}`;
    let list = groups.get(key);
    if (!list) groups.set(key, (list = []));
    list.push(q);
  }
  // Solid parts first, then the translucent jacket layer, then the glowing copies.
  const order = [...groups.keys()].sort();
  const data = new Float32Array(quads.length * 4 * 8);
  gpu.batches = [];
  let quad = 0;
  for (const key of order) {
    const list = groups.get(key) as Quad[];
    const head = list[0];
    const tex = textureOf(gpu, head.tex, t);
    if (!tex) continue;
    const first = quad;
    for (const q of list) {
      for (let v = 0; v < 4; v++) {
        const at = (quad * 4 + v) * 8;
        data[at] = q.positions[v * 3];
        data[at + 1] = q.positions[v * 3 + 1];
        data[at + 2] = q.positions[v * 3 + 2];
        data[at + 3] = q.normal[0];
        data[at + 4] = q.normal[1];
        data[at + 5] = q.normal[2];
        data[at + 6] = q.uvs[v * 2];
        data[at + 7] = q.uvs[v * 2 + 1];
      }
      quad++;
    }
    gpu.batches.push({
      part: head.part, texture: tex.texture, translucent: tex.translucent || head.pass === 1, emissive: head.emissive,
      decal: head.tag === 'body' || head.tag === 'bodyOverlay', first, count: quad - first,
    });
  }
  const previous = P.getParameter.call(gl, gl.ARRAY_BUFFER_BINDING);
  P.bindBuffer.call(gl, gl.ARRAY_BUFFER, gpu.vertices);
  P.bufferData.call(gl, gl.ARRAY_BUFFER, data.subarray(0, quad * 32), gl.DYNAMIC_DRAW);
  P.bindBuffer.call(gl, gl.ARRAY_BUFFER, previous);
  if (quad > gpu.indexCapacity) {
    const index = new Uint16Array(quad * 6);
    for (let i = 0; i < quad; i++) index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    P.bindVertexArray.call(gl, gpu.vao);
    P.bufferData.call(gl, gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    P.bindVertexArray.call(gl, t.vao);
    gpu.indexCapacity = quad;
  }
}

const columnLength = (m: Float32Array, c: number): number => Math.hypot(m[c * 4], m[c * 4 + 1], m[c * 4 + 2]);

/** A part's matrix with the box scale removed: our geometry is already in skin pixels. */
function unscaled(m: Float32Array): Float32Array {
  const out = new Float32Array(m);
  for (let c = 0; c < 3; c++) {
    const length = columnLength(m, c) || 1;
    for (let r = 0; r < 3; r++) out[c * 4 + r] /= length;
  }
  return out;
}

function inject(viewer: Viewer, f: Frame, gl: GL): void {
  f.injected = true;
  const ears = viewer.ears;
  const t = tracks.get(gl);
  if (!enabled || !ears || !t || !t.program) return;
  const uniforms = t.uniforms.get(t.program);
  const torso = f.parts.torso;
  if (!uniforms || !uniforms.u_model_view || !torso) return;
  const P = proto();

  if (viewer.gpu && (viewer.gpu.gl !== gl || viewer.gpu.ears !== ears || viewer.gpu.stale)) {
    if (viewer.gpu.gl === gl) disposeGpu(viewer.gpu);
    viewer.gpu = null;
  }
  const gpu = viewer.gpu ?? (viewer.gpu = createGpu(gl, ears));

  const arm = f.parts.rightArm ?? f.parts.leftArm;
  const slim = !!arm && columnLength(arm, 0) < 3.6;
  // Vanilla swings the legs by 1.4 rad at full walking speed.
  let swing = 0;
  const leg = f.parts.rightLeg;
  if (leg) {
    const dot = (leg[4] * torso[4] + leg[5] * torso[5] + leg[6] * torso[6]) / ((columnLength(leg, 1) || 1) * (columnLength(torso, 1) || 1));
    swing = Math.min(1, Math.acos(Math.max(-1, Math.min(1, dot))) / 1.4);
  }
  const animated = isAnimated(ears.features);
  const time = f.now / 50;
  const capeAngle = 14 - 5 * Math.sin((f.now / 1000) * (Math.PI / 3));
  const elytra = f.elytra || viewer.elytraSeen;
  const hasCape = !!ears.features.capeEnabled && !elytra;
  const key = `${slim}|${elytra}|${animated ? `${time}|${swing.toFixed(3)}` : ''}|${hasCape ? capeAngle.toFixed(2) : ''}`;
  if (key !== gpu.key) {
    gpu.key = key;
    buildBatches(gpu, buildQuads(ears.features, { slim, time, limbSwing: swing, elytra, capeAngle, available: ears.textures }), t);
  }
  if (!gpu.batches.length) return;

  P.bindVertexArray.call(gl, gpu.vao);
  P.activeTexture.call(gl, GL_TEXTURE0);
  P.enable.call(gl, GL_CULL_FACE);
  P.cullFace.call(gl, GL_BACK);
  // Translucent parts are depth-sorted, so the mirrored elytra wing (drawn clockwise) can be up next.
  P.frontFace.call(gl, GL_CCW);
  if (uniforms.u_uv) P.uniform4f.call(gl, uniforms.u_uv, 1, 1, 0, 0);
  if (uniforms.u_tint) P.uniform3f.call(gl, uniforms.u_tint, 1, 1, 1);
  if (uniforms.u_has_glint) P.uniform1f.call(gl, uniforms.u_has_glint, 0);
  const matrices: Partial<Record<BodyPart, Float32Array>> = {};
  const normal = new Float32Array(9);
  let bound: BodyPart | null = null;
  for (const batch of gpu.batches) {
    const source = f.parts[batch.part];
    // A part the page has hidden takes its Ears parts with it.
    if (!source) continue;
    if (bound !== batch.part) {
      const m = matrices[batch.part] ?? (matrices[batch.part] = unscaled(source));
      normal.set([m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]]);
      P.uniformMatrix4fv.call(gl, uniforms.u_model_view, false, m);
      if (uniforms.u_normal_matrix) P.uniformMatrix3fv.call(gl, uniforms.u_normal_matrix, false, normal);
      bound = batch.part;
    }
    if (batch.translucent) P.enable.call(gl, GL_BLEND);
    else P.disable.call(gl, GL_BLEND);
    if (uniforms.u_alpha_test) P.uniform1f.call(gl, uniforms.u_alpha_test, batch.translucent ? 1 / 255 : 0.5);
    if (uniforms.u_opaque) P.uniform1f.call(gl, uniforms.u_opaque, batch.translucent ? 0 : 1);
    if (uniforms.u_fullbright) P.uniform1f.call(gl, uniforms.u_fullbright, batch.emissive ? 1 : 0);
    if (batch.decal) {
      P.enable.call(gl, GL_POLYGON_OFFSET_FILL);
      P.polygonOffset.call(gl, -1, -2);
    } else {
      P.disable.call(gl, GL_POLYGON_OFFSET_FILL);
    }
    P.bindTexture.call(gl, GL_TEXTURE_2D, batch.texture);
    P.drawElements.call(gl, gl.TRIANGLES, batch.count * 6, gl.UNSIGNED_SHORT, batch.first * 12);
  }

  // Put back everything the viewer had set for its next draw.
  const v = t.values;
  if (v.u_model_view) P.uniformMatrix4fv.call(gl, uniforms.u_model_view, false, v.u_model_view);
  if (v.u_normal_matrix && uniforms.u_normal_matrix) P.uniformMatrix3fv.call(gl, uniforms.u_normal_matrix, false, v.u_normal_matrix);
  for (const name of ['u_alpha_test', 'u_opaque', 'u_fullbright', 'u_has_glint']) {
    if (v[name] && uniforms[name]) P.uniform1f.call(gl, uniforms[name], v[name][0]);
  }
  if (v.u_uv && uniforms.u_uv) P.uniform4f.call(gl, uniforms.u_uv, ...v.u_uv);
  if (v.u_tint && uniforms.u_tint) P.uniform3f.call(gl, uniforms.u_tint, ...v.u_tint);
  for (const cap of [GL_BLEND, GL_CULL_FACE, GL_POLYGON_OFFSET_FILL]) {
    if (t.caps[cap]) P.enable.call(gl, cap);
    else P.disable.call(gl, cap);
  }
  P.cullFace.call(gl, t.cull);
  P.frontFace.call(gl, t.front);
  P.polygonOffset.call(gl, t.offset[0], t.offset[1]);
  P.bindTexture.call(gl, GL_TEXTURE_2D, t.texture0);
  P.activeTexture.call(gl, t.unit);
  P.bindVertexArray.call(gl, t.vao);
}

// ---------------------------------------------------------------------------
// Toggle button over the viewer

// The page's own viewer buttons (outer layer, elytra, settings) and their two looks.
const SITE_PEERS = 'button[aria-label="Toggle outer layer"], button[aria-label="Preview Settings"], button[aria-label="Toggle Elytra"]';
const SITE_BUTTON = 'flex items-center justify-center rounded-lg transition-colors h-9 w-9 border border-white/10 backdrop-blur-sm hover:bg-black/60';
const SITE_BUTTON_ON = 'text-emerald-400 bg-emerald-500/20';
const SITE_BUTTON_OFF = 'bg-black/40 text-zinc-500 hover:text-zinc-300';
/** Used when the page's button column is not there (other layouts, embeds). */
const OWN_BUTTON = 'position:absolute;top:8px;right:8px;z-index:5;width:32px;height:32px;padding:0;align-items:center;justify-content:center;border:0;border-radius:8px;cursor:pointer;background:rgba(0,0,0,.45);transition:color .15s,background .15s';

/** The column of round buttons the page puts over this viewer, if any. */
function findToolbar(canvas: HTMLCanvasElement): HTMLElement | null {
  let node = canvas.parentElement;
  for (let depth = 0; node && depth < 5; depth++, node = node.parentElement) {
    const peer = node.querySelector(SITE_PEERS);
    if (peer && peer.parentElement) return peer.parentElement;
  }
  return null;
}

function createButton(): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.earsmc = 'toggle';
  button.setAttribute('aria-label', 'Toggle Ears');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('fill-rule', 'evenodd');
  path.setAttribute('d', EARS_ICON_PATH);
  svg.appendChild(path);
  button.appendChild(svg);
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    enabled = !enabled;
    writeEnabled(enabled);
    for (const other of viewers.values()) {
      syncBody(other);
      syncButton(other);
      try {
        other.redraw?.(performance.now());
      } catch (e) {
        warn('redraw failed', e);
      }
    }
  });
  return button;
}

function syncButton(viewer: Viewer): void {
  viewer.buttonChecked = performance.now();
  const canvas = viewer.canvas;
  if (!canvas || !canvas.isConnected || !canvas.parentElement) return;
  const hasEars = !!viewer.ears;
  if (!viewer.button) {
    if (!hasEars) return;
    viewer.button = createButton();
  }
  const button = viewer.button;
  // The page may build its buttons after the viewer, or rebuild them: follow them.
  const toolbar = findToolbar(canvas);
  const home = toolbar ?? canvas.parentElement;
  if (button.parentElement !== home) {
    if (!toolbar && getComputedStyle(home).position === 'static') home.style.position = 'relative';
    home.appendChild(button);
  }
  if (toolbar) {
    const look = `${SITE_BUTTON} ${enabled ? SITE_BUTTON_ON : SITE_BUTTON_OFF}`;
    if (button.className !== look) button.className = look;
    if (button.style.cssText) button.style.cssText = '';
  } else {
    if (button.className) button.className = '';
    button.style.cssText = OWN_BUTTON;
    button.style.color = enabled ? '#fff' : 'rgba(255,255,255,.5)';
  }
  button.hidden = !hasEars;
  button.style.display = hasEars ? (toolbar ? '' : 'flex') : 'none';
  button.title = enabled ? 'Hide Ears' : 'Show Ears';
  button.setAttribute('aria-pressed', String(enabled));
}

// ---------------------------------------------------------------------------

hookCanvas();
hookWebAssembly();
