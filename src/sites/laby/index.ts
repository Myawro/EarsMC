// Laby.net integration.
//
// Laby.net renders players with its own library on top of a bundled three.js
// (no global `THREE`). Its model is a tree of `Object3D` bones named like a
// Bedrock geometry (`head`, `chest`, `right_arm`, ...), each holding the meshes
// of one cuboid in vanilla model space (+Y down, -Z forward).
//
// three.js announces every scene it creates to `__THREE_DEVTOOLS__`, so we
// provide that hook, find player models by their bone names and parent the
// Ears geometry to the bones. Camera controls, poses, emotes, capes and
// cosmetics stay the site's own. Everything three.js-related is taken from the
// site's live objects, so no second copy of three.js is involved.

import { loadEarsSkin, type EarsSkin } from '../../core/skin.ts';
import { decodePng, isPng } from '../../core/png.ts';
import type { RgbaImage } from '../../core/image.ts';
import type { BodyPart } from '../../core/render.ts';
import { EarsAttachment } from '../shared/three-ears.ts';
import { EARS_ICON_PATH, readEnabled, warn, writeEnabled } from '../shared/util.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
const page = window as Any;

const BONE: Record<BodyPart, string> = {
  head: 'head',
  torso: 'chest',
  leftArm: 'left_arm',
  rightArm: 'right_arm',
  leftLeg: 'left_leg',
  rightLeg: 'right_leg',
};
const PARTS = Object.keys(BONE) as BodyPart[];
const OURS = 'earsmc:';
const FRONT_SIDE = 0;
const NEAREST_FILTER = 1003;

let enabled = readEnabled();

// ---------------------------------------------------------------------------
// Skin sources
//
// The site decodes skins through a canvas and forces the base layer opaque,
// which destroys the data Ears keeps in the alpha channel. So we keep a copy
// of the skin files the page downloads and match them to a model by its
// pixels. The site limits how often its textures may be requested, so we add
// no requests of our own unless a file reached the page in a way we cannot see.

interface Loaded {
  raw: RgbaImage;
  ears: EarsSkin | null;
}

/** A skin file the page has asked for. */
interface Candidate {
  url: string;
  remote: boolean;
  /**
   * The file as the page's own image element decoded it: costs no request, and
   * a canvas keeps the alpha channel exact, which is where Ears keeps its data.
   * Undefined while that element is loading, null when there is nothing to read.
   */
  pixels: RgbaImage | null | undefined;
  /** The pixels come from the file's own bytes rather than from a canvas. */
  exact: boolean;
}

const MAX_CANDIDATES = 24;
/** Requests of our own per shown skin, for files the page's elements cannot give us. */
const MAX_REQUESTS = 3;
const candidates: Candidate[] = [];
const loadedByUrl = new Map<string, Promise<Loaded | null>>();

function isSkinUrl(url: URL): boolean {
  if (url.hostname !== 'laby.net' && !url.hostname.endsWith('.laby.net')) return false;
  if (!/\.png$/i.test(url.pathname)) return false;
  if (url.hostname === 'texture.laby.net') return true;
  return /^\/texture\/(?:profile\/)?skin\//.test(url.pathname);
}

function noteUrl(value: unknown, image?: HTMLImageElement): void {
  if (typeof value !== 'string' || !value) return;
  let url: URL;
  try {
    url = new URL(value, location.href);
  } catch {
    return;
  }
  const remote = isSkinUrl(url);
  // Uploaded files reach the viewer as blob URLs; only the page's element can give us those.
  if (!remote && !(image && url.protocol === 'blob:')) return;
  const href = url.href;
  const at = candidates.findIndex((c) => c.url === href);
  const candidate: Candidate = at >= 0 ? candidates.splice(at, 1)[0] : { url: href, remote, pixels: null, exact: false };
  if (image && !candidate.exact) {
    // Read it as soon as it arrives: the page drops the element right after.
    candidate.pixels = undefined;
    const done = (): void => {
      image.removeEventListener('load', done);
      image.removeEventListener('error', done);
      if (candidate.pixels !== undefined) return;
      const skin = image.complete && image.naturalWidth === 64 && image.naturalHeight === 64 && image.src === href;
      candidate.pixels = skin ? pixelsOf(image) : null;
    };
    image.addEventListener('load', done);
    image.addEventListener('error', done);
  }
  candidates.push(candidate);
  while (candidates.length > MAX_CANDIDATES) loadedByUrl.delete((candidates.shift() as Candidate).url);
}

/** The page downloaded a skin file itself: keep a copy of what it received. */
function noteBytes(href: string, buffer: ArrayBuffer): void {
  const bytes = new Uint8Array(buffer);
  if (!isPng(bytes)) return;
  const raw = decodePng(bytes);
  if (raw.width !== 64 || raw.height !== 64) return;
  noteUrl(href);
  const candidate = candidates.find((c) => c.url === href);
  if (!candidate) return;
  candidate.pixels = raw;
  candidate.exact = true;
}

function watchSkinUrls(): void {
  // The site's renderer downloads skins with `fetch`. Reading its responses
  // gives us the untouched files without asking the server a second time.
  const pageFetch = window.fetch;
  if (typeof pageFetch === 'function') {
    window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>): Promise<Response> {
      const promise = pageFetch.apply(this as Any, args);
      try {
        const input = args[0] as Any;
        const address = typeof input === 'string' ? input : input instanceof URL ? input.href : input && typeof input.url === 'string' ? input.url : '';
        const url = address ? new URL(address, location.href) : null;
        if (url && isSkinUrl(url)) {
          promise
            .then((response) => (response.ok ? response.clone().arrayBuffer() : null))
            .then((buffer) => {
              if (buffer) noteBytes(url.href, buffer);
            })
            .catch(() => {
              // The page deals with its own failures.
            });
        }
      } catch {
        // Never let bookkeeping break a request.
      }
      return promise;
    };
  }
  // The site's loader assigns `image.src`; this is the one place every skin passes through.
  const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  if (desc && desc.set && desc.get && desc.configurable) {
    const set = desc.set;
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      ...desc,
      set(this: HTMLImageElement, value: string) {
        try {
          noteUrl(String(value), this);
        } catch {
          // Never let bookkeeping break an image load.
        }
        set.call(this, value);
      },
    });
  }
  // Images loaded in other ways (markup, preloads) still show up here.
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) noteUrl(entry.name);
    }).observe({ type: 'resource', buffered: true });
  } catch {
    // Not essential.
  }
}

function readEars(raw: RgbaImage): Loaded {
  let ears: EarsSkin | null = null;
  try {
    ears = loadEarsSkin(raw);
  } catch (e) {
    warn('could not read skin', e);
  }
  return { raw, ears };
}

/**
 * Read a skin file ourselves, at most once per URL. The page has just loaded
 * the same file, so this is asked from the browser's cache: the site limits
 * how often its textures may be requested.
 */
function loadSkin(url: string, fallback: RgbaImage | null): Promise<Loaded | null> {
  let promise = loadedByUrl.get(url);
  if (!promise) {
    promise = (async (): Promise<Loaded | null> => {
      let raw: RgbaImage | null = null;
      try {
        const response = await fetch(url, { cache: 'force-cache' });
        if (response.ok) {
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (isPng(bytes)) raw = decodePng(bytes);
        }
      } catch {
        // Refused, rate limited or an unusual PNG: the page's copy will do.
      }
      // The file behind a URL can change between the page's request and ours.
      if (raw && fallback && matchScore(raw, fallback) < 0) raw = null;
      raw = raw ?? fallback;
      return raw ? readEars(raw) : null;
    })();
    loadedByUrl.set(url, promise);
  }
  return promise;
}

/** Straight RGBA pixels of whatever a texture was made from. */
function pixelsOf(image: Any): RgbaImage | null {
  try {
    if (!image) return null;
    if (image.data && image.width && image.height && image.data.length === image.width * image.height * 4) {
      return { width: image.width, height: image.height, data: new Uint8Array(image.data) } as RgbaImage;
    }
    const width: number = image.naturalWidth || image.width;
    const height: number = image.naturalHeight || image.height;
    if (!width || !height || width > 1024 || height > 1024) return null;
    let ctx: CanvasRenderingContext2D | null = null;
    if (typeof image.getContext === 'function') ctx = image.getContext('2d');
    if (!ctx) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(image, 0, 0);
    }
    const data = ctx.getImageData(0, 0, width, height);
    return { width, height, data: new Uint8Array(data.data.buffer.slice(0)) } as RgbaImage;
  } catch {
    return null;
  }
}

/**
 * How well a skin file explains a model's texture: the share of the file's
 * opaque pixels found unchanged, or -1 when the head does not even match.
 */
function matchScore(raw: RgbaImage, shown: RgbaImage): number {
  if (raw.width !== 64 || raw.height !== 64 || shown.width !== 64 || shown.height !== 64) return -1;
  const a = raw.data;
  const b = shown.data;
  let headTotal = 0;
  let headSame = 0;
  let total = 0;
  let same = 0;
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const i = (y * 64 + x) * 4;
      if (a[i + 3] !== 255) continue;
      const equal = a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2];
      total++;
      if (equal) same++;
      // Base head: top/bottom row and the four sides.
      if ((y < 8 && x >= 8 && x < 24) || (y >= 8 && y < 16 && x < 32)) {
        headTotal++;
        if (equal) headSame++;
      }
    }
  }
  if (headTotal < 64 || headSame < headTotal * 0.98) return -1;
  return same / total;
}

// ---------------------------------------------------------------------------
// Player models

interface Player {
  bones: Record<BodyPart, Any>;
  root: Any;
  map: Any;
  image: Any;
  mapVersion: number;
  /** Bumped whenever the skin changes, to drop stale async results. */
  token: number;
  resolving: boolean;
  ears: EarsSkin | null;
  attachment: EarsAttachment | null;
  slim: boolean;
  /** The site's pixels, saved while the Ears-processed body is painted over them. */
  original: ImageData | null;
  nativeCapes: Any[];
  elytra: boolean;
  swing: number;
}

interface SceneState {
  scene: Any;
  canvas: HTMLCanvasElement | null;
  players: Map<Any, Player>;
  lastScan: number;
}

const scenes = new Map<Any, SceneState>();

function meshOf(bone: Any): Any {
  for (const child of bone.children) if (child.isMesh && child.geometry && child.material) return child;
  return null;
}

function boundsOf(mesh: Any): { min: number[]; max: number[] } | null {
  const position = mesh?.geometry?.attributes?.position;
  if (!position || !position.count) return null;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const array = position.array;
  for (let i = 0; i < position.count * 3; i++) {
    const v = array[i];
    const axis = i % 3;
    if (v < min[axis]) min[axis] = v;
    if (v > max[axis]) max[axis] = v;
  }
  return { min, max };
}

let redrawQueued = false;
/** The site only draws when something of its own changed; a resize makes it draw again. */
function requestRedraw(): void {
  if (redrawQueued) return;
  redrawQueued = true;
  setTimeout(() => {
    redrawQueued = false;
    window.dispatchEvent(new Event('resize'));
  }, 0);
}

function findPlayers(scene: Any): Map<Any, Record<BodyPart, Any>> {
  const found = new Map<Any, Record<BodyPart, Any>>();
  const visit = (object: Any, depth: number): void => {
    if (depth > 24 || (typeof object.name === 'string' && object.name.startsWith(OURS))) return;
    if (object.name === 'body' && !object.isMesh) {
      const bones = {} as Record<BodyPart, Any>;
      let complete = true;
      for (const part of PARTS) {
        const bone = object.children.find((c: Any) => c.name === BONE[part] && !c.isMesh);
        if (bone) bones[part] = bone;
        else complete = false;
      }
      if (complete) found.set(bones.head, bones);
    }
    for (const child of object.children) visit(child, depth + 1);
  };
  visit(scene, 0);
  return found;
}

function inspectExtras(player: Player): void {
  const capes: Any[] = [];
  let elytra = false;
  const visit = (object: Any, depth: number): void => {
    if (depth > 16 || (typeof object.name === 'string' && object.name.startsWith(OURS))) return;
    if (!object.isMesh) {
      if (object.name === 'cape') capes.push(object);
      else if (object.name === 'left_wing' || object.name === 'right_wing') elytra = true;
    }
    for (const child of object.children) visit(child, depth + 1);
  };
  visit(player.root, 0);
  player.nativeCapes = capes;
  player.elytra = elytra;
}

function detach(player: Player): void {
  if (player.attachment) {
    for (const part of PARTS) {
      const group = player.attachment.groups[part];
      group.parent?.remove(group);
    }
    player.attachment.dispose();
    player.attachment = null;
  }
  player.ears = null;
}

function restoreBody(player: Player): void {
  if (!player.original) return;
  const original = player.original;
  player.original = null;
  try {
    const ctx = player.image?.getContext?.('2d');
    if (!ctx || !player.map) return;
    ctx.putImageData(original, 0, 0);
    player.map.needsUpdate = true;
    player.mapVersion = player.map.version;
    requestRedraw();
  } catch (e) {
    warn('could not restore skin', e);
  }
}

/** Erase regions, digitigrade legs and the jacket/tail swap change the body itself: repaint the site's texture. */
function applyBody(player: Player): void {
  const ears = player.ears;
  if (!ears || !ears.bodyModified || player.original) return;
  try {
    const ctx = player.image?.getContext?.('2d');
    if (!ctx || player.image.width !== 64 || player.image.height !== 64) return;
    player.original = ctx.getImageData(0, 0, 64, 64);
    const data = ctx.createImageData(64, 64);
    data.data.set(ears.bodySkin.data);
    ctx.putImageData(data, 0, 0);
    player.map.needsUpdate = true;
    player.mapVersion = player.map.version;
    requestRedraw();
  } catch (e) {
    player.original = null;
    warn('could not repaint skin', e);
  }
}

function attach(player: Player, ears: EarsSkin): void {
  const headMesh = meshOf(player.bones.head);
  if (!headMesh) return;
  const baseMaterial = headMesh.material;
  const baseMap = player.map;
  const three = {
    Object3D: player.bones.head.constructor,
    Mesh: headMesh.constructor,
    BufferGeometry: headMesh.geometry.constructor,
    BufferAttribute: headMesh.geometry.attributes.position.constructor,
  };
  const attachment = new EarsAttachment(three, ears, {
    texture: (_three, img) => {
      const texture = new baseMap.constructor(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height));
      texture.magFilter = NEAREST_FILTER;
      texture.minFilter = NEAREST_FILTER;
      texture.generateMipmaps = false;
      texture.flipY = false;
      texture.premultiplyAlpha = false;
      if ('colorSpace' in baseMap) texture.colorSpace = baseMap.colorSpace;
      texture.needsUpdate = true;
      return texture;
    },
    material: (_three, req) => {
      // A copy of the site's own material keeps its shading model and render path.
      const material = baseMaterial.clone();
      material.map = req.texture;
      material.side = FRONT_SIDE;
      material.vertexColors = true;
      material.depthWrite = true;
      material.alphaTest = req.translucent ? 1 / 255 : baseMaterial.alphaTest || 0.2;
      if (req.decal) {
        material.polygonOffset = true;
        material.polygonOffsetFactor = -1;
        material.polygonOffsetUnits = -2;
      }
      material.needsUpdate = true;
      return material;
    },
    // The site bakes its face shading into vertex colours: sides full, top and front 0.8, bottom and back 0.6.
    shade: ([x, y, z]) => x * x + y * y * (y > 0 ? 0.8 : 0.6) + z * z * (z > 0 ? 0.8 : 0.6),
    // The site's renderer is multisampled.
    uvInset: 1 / 32,
  });

  const armBounds = boundsOf(meshOf(player.bones.rightArm));
  player.slim = !!armBounds && armBounds.max[0] - armBounds.min[0] < 3.75;
  for (const part of PARTS) {
    const group = attachment.groups[part];
    const bounds = boundsOf(meshOf(player.bones[part]));
    if (bounds) group.position.set((bounds.min[0] + bounds.max[0]) / 2, (bounds.min[1] + bounds.max[1]) / 2, (bounds.min[2] + bounds.max[2]) / 2);
    // Our quads are +Y up, +Z forward; the bones are +Y down, -Z forward.
    group.rotation.x = Math.PI;
  }
  player.ears = ears;
  player.attachment = attachment;
}

async function resolveSkin(player: Player): Promise<void> {
  const token = ++player.token;
  player.resolving = true;
  detach(player);
  player.original = null;
  const shown = pixelsOf(player.image);
  let ears: EarsSkin | null = null;
  if (shown && shown.width === 64 && shown.height === 64) {
    let matched = false;
    let requests = 0;
    // The file's URL can be reported slightly after the texture shows up.
    for (let attempt = 0; attempt < 8 && !matched; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 250));
      if (token !== player.token) return;
      // First the files the page itself holds: comparing those costs nothing.
      let best = -1;
      let source: Candidate | null = null;
      let pending = false;
      const unread: Candidate[] = [];
      for (let i = candidates.length - 1; i >= 0; i--) {
        const candidate = candidates[i];
        const pixels = candidate.pixels;
        if (pixels === undefined) pending = true;
        else if (pixels === null) unread.push(candidate);
        else {
          const score = matchScore(pixels, shown);
          if (score > best) {
            best = score;
            source = candidate;
          }
        }
      }
      if (source) {
        const pixels = source.pixels as RgbaImage;
        // A copy that went through a canvas: one request for the exact bytes of the file on screen.
        const loaded = source.remote && !source.exact ? await loadSkin(source.url, pixels) : readEars(pixels);
        if (token !== player.token) return;
        ears = loaded ? loaded.ears : null;
        matched = true;
        break;
      }
      // Then files we only know by address, newest first and only a few.
      if (pending || attempt === 0) continue;
      for (const candidate of unread) {
        if (!candidate.remote) continue;
        const known = loadedByUrl.has(candidate.url);
        if (!known && requests >= MAX_REQUESTS) continue;
        if (!known) requests++;
        const loaded = await loadSkin(candidate.url, null);
        if (token !== player.token) return;
        if (loaded && matchScore(loaded.raw, shown) >= 0) {
          ears = loaded.ears;
          matched = true;
          break;
        }
      }
    }
    if (!matched) {
      // Uploaded or otherwise untraceable skin: the texture itself still carries the plain Ears data.
      try {
        ears = loadEarsSkin(shown);
      } catch {
        ears = null;
      }
    }
  }
  if (token !== player.token) return;
  player.resolving = false;
  if (ears) {
    try {
      attach(player, ears);
    } catch (e) {
      warn('could not build Ears geometry', e);
      detach(player);
    }
  }
  syncButtons();
  requestRedraw();
}

function updatePlayer(player: Player, now: number): void {
  const headMesh = meshOf(player.bones.head);
  // Mid-rebuild: the bones are empty for a moment.
  if (!headMesh) return;
  const map = headMesh.material.map;
  if (!map) return;
  if (map !== player.map || map.image !== player.image) {
    player.map = map;
    player.image = map.image;
    player.mapVersion = map.version;
    void resolveSkin(player);
    return;
  }
  if (map.version !== player.mapVersion) {
    player.mapVersion = map.version;
    // The site redrew the same canvas. If those are not the pixels we painted, it is a new skin.
    const ours = player.original && player.ears ? player.ears.bodySkin : null;
    const shown = ours ? pixelsOf(player.image) : null;
    const untouched = !!ours && !!shown && shown.data.length === ours.data.length && shown.data.every((v, i) => v === ours.data[i] || ours.data[i | 3] === 0);
    if (!untouched) {
      void resolveSkin(player);
      return;
    }
  }

  const attachment = player.attachment;
  if (!attachment || !player.ears) return;
  let reattached = false;
  for (const part of PARTS) {
    const group = attachment.groups[part];
    const bone = player.bones[part];
    // The site empties its bones when it rebuilds a model.
    if (group.parent !== bone) {
      bone.add(group);
      reattached = true;
    }
    group.visible = enabled;
  }

  const replaceCape = enabled && !!player.ears.features.capeEnabled && !player.elytra;
  for (const cape of player.nativeCapes) {
    if (replaceCape && cape.visible) {
      cape.visible = false;
      cape.userData.earsmcHidden = true;
    } else if (!replaceCape && cape.userData.earsmcHidden) {
      cape.visible = true;
      delete cape.userData.earsmcHidden;
    }
  }

  if (enabled) applyBody(player);
  else restoreBody(player);
  if (!enabled) return;

  // Vanilla swings the legs by 1.4 rad at full walking speed.
  const legAngle = Math.abs(player.bones.rightLeg.rotation.x) || 0;
  player.swing = Math.max(legAngle, player.swing * 0.96);
  const seconds = now / 1000;
  attachment.update({
    slim: player.slim,
    elytra: player.elytra,
    time: now / 50,
    limbSwing: Math.min(1, player.swing / 1.4),
    capeAngle: 14 - 5 * Math.sin((seconds * Math.PI) / 3),
  });
  if (reattached) requestRedraw();
}

function scan(state: SceneState): void {
  const found = findPlayers(state.scene);
  for (const [head, player] of state.players) {
    if (!found.has(head)) {
      player.token++;
      detach(player);
      state.players.delete(head);
    }
  }
  for (const [head, bones] of found) {
    let player = state.players.get(head);
    if (!player) {
      player = {
        bones,
        root: bones.head.parent.parent ?? bones.head.parent,
        map: null,
        image: null,
        mapVersion: -1,
        token: 0,
        resolving: false,
        ears: null,
        attachment: null,
        slim: false,
        original: null,
        nativeCapes: [],
        elytra: false,
        swing: 0,
      };
      state.players.set(head, player);
    }
    inspectExtras(player);
  }
  syncButtons();
}

function frame(state: SceneState): void {
  const now = performance.now();
  if (now - state.lastScan > 250) {
    state.lastScan = now;
    scan(state);
  }
  for (const player of state.players.values()) updatePlayer(player, now);
}

function hookScene(scene: Any): void {
  if (scenes.has(scene)) return;
  const state: SceneState = { scene, canvas: null, players: new Map(), lastScan: -Infinity };
  scenes.set(scene, state);

  // Runs right before the site collects what to draw, so new parts make it into the same frame.
  const updateMatrixWorld = scene.updateMatrixWorld;
  scene.updateMatrixWorld = function (this: Any, ...args: unknown[]) {
    try {
      frame(state);
    } catch (e) {
      warn('update failed', e);
    }
    return updateMatrixWorld.apply(this, args);
  };

  // Tells us which canvas this scene is drawn to, for placing the toggle.
  const onBeforeRender = scene.onBeforeRender;
  scene.onBeforeRender = function (this: Any, renderer: Any, ...rest: unknown[]) {
    const canvas = renderer?.domElement;
    if (canvas && canvas !== state.canvas && typeof canvas.closest === 'function') {
      state.canvas = canvas;
      syncButtons();
    }
    return onBeforeRender.call(this, renderer, ...rest);
  };
}

// ---------------------------------------------------------------------------
// Toggle button, styled like the site's own viewer controls

const BUTTON_CLASS = 'relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl transition-colors duration-200';
const BUTTON_ON = 'text-white';
const BUTTON_OFF = 'text-white/50 hover:text-white/80';
const INDICATOR_CLASS = 'bg-surface-3 ring-edge-2 absolute inset-0 rounded-xl ring-1 ring-inset';

function controlsOf(canvas: HTMLCanvasElement): Element | null {
  const holder = canvas.parentElement;
  if (!holder) return null;
  for (const child of holder.children) {
    if (child !== canvas && child.querySelector(':scope > button[aria-pressed]')) return child;
  }
  return null;
}

function createButton(): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.earsmc = 'toggle';
  button.title = 'Ears';
  button.setAttribute('aria-label', 'Ears');
  const indicator = document.createElement('div');
  indicator.className = INDICATOR_CLASS;
  const holder = document.createElement('span');
  holder.className = 'relative z-10';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('fill-rule', 'evenodd');
  path.setAttribute('d', EARS_ICON_PATH);
  svg.appendChild(path);
  holder.appendChild(svg);
  button.append(indicator, holder);
  button.addEventListener('click', () => {
    enabled = !enabled;
    writeEnabled(enabled);
    syncButtons();
    requestRedraw();
  });
  return button;
}

function syncButtons(): void {
  for (const state of scenes.values()) {
    const canvas = state.canvas;
    if (!canvas || !canvas.isConnected) continue;
    const controls = controlsOf(canvas);
    if (!controls) continue;
    let hasEars = false;
    for (const player of state.players.values()) if (player.ears) hasEars = true;
    let button = controls.querySelector<HTMLButtonElement>(':scope > button[data-earsmc]');
    if (!button) {
      if (!hasEars) continue;
      button = createButton();
      controls.appendChild(button);
    }
    button.hidden = !hasEars;
    button.className = `${BUTTON_CLASS} ${enabled ? BUTTON_ON : BUTTON_OFF}`;
    button.setAttribute('aria-pressed', String(enabled));
    const indicator = button.firstElementChild as HTMLElement | null;
    if (indicator) indicator.hidden = !enabled;
  }
}

// ---------------------------------------------------------------------------

function start(): void {
  watchSkinUrls();
  // Reuse an existing hook (the three.js developer tools define the same one).
  let hook = page.__THREE_DEVTOOLS__;
  if (!hook || typeof hook.addEventListener !== 'function') {
    hook = new EventTarget();
    page.__THREE_DEVTOOLS__ = hook;
  }
  hook.addEventListener('observe', (event: Any) => {
    try {
      const object = event?.detail;
      if (object && object.isScene) hookScene(object);
    } catch (e) {
      warn('could not hook scene', e);
    }
  });
}

start();
