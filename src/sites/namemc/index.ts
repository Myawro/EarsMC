// NameMC integration.
//
// NameMC draws skins with a global three.js and a handful of global functions
// (script.js). We run in the page's own world, wrap `buildSkinModel` and add
// the Ears geometry to the body-part groups of the model it returns, so the
// site's camera, drag rotation, animation, capes and elytra keep working as is.

import { loadEarsSkinFromPng, type EarsSkin } from '../../core/skin.ts';
import { isPng } from '../../core/png.ts';
import type { BodyPart } from '../../core/render.ts';
import { EarsAttachment } from '../shared/three-ears.ts';
import { EARS_ICON_PATH, dataUrlToBytes, imageToCanvas, readEnabled, warn, writeEnabled } from '../shared/util.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
const page = window as Any;
declare const skin3d: Any;

/** Index of each body part's group inside the model NameMC builds, and where its base cuboid is centred. */
const PARTS: [BodyPart, number, number][] = [
  ['head', 0, 0],
  ['torso', 1, 0],
  ['rightArm', 2, -4],
  ['leftArm', 3, -4],
  ['rightLeg', 4, -6],
  ['leftLeg', 5, -6],
];

interface ModelInfo {
  attachment: EarsAttachment;
  slim: boolean;
  elytra: boolean;
  /** The site's own cape group, hidden while the Ears cape replaces it. */
  nativeCape: Any;
}

let enabled = readEnabled();
let installed = false;
const earsByImage = new WeakMap<object, EarsSkin | null>();
const pendingImages = new WeakSet<object>();
const imageByCanvas = new WeakMap<object, Any>();
const infoByModel = new WeakMap<object, ModelInfo>();
/** Animation clock per viewer canvas, advanced by the site's own `data-time`. */
const clocks = new WeakMap<object, { last: number; ticks: number }>();

function viewerCanvas(): HTMLCanvasElement | null {
  return document.querySelector<HTMLCanvasElement>('canvas.skin-3d');
}

/**
 * The site's viewer state. `skin3d` is a top-level `const` of the site's
 * script: not a window property, but visible by name to scripts running in the
 * page's world.
 */
function siteState(): Any {
  try {
    return typeof skin3d === 'object' && skin3d ? skin3d : null;
  } catch {
    // Still in its temporal dead zone: the site's script has not got that far.
    return null;
  }
}

/** Drop NameMC's cached models and redraw, so our hook sees every model again. */
function rebuildModels(): void {
  const cache = siteState()?.modelCache;
  // Without the cache we can only affect models built from now on.
  if (cache) for (const key of Object.keys(cache)) delete cache[key];
  try {
    if (viewerCanvas() && typeof page.renderSkin === 'function') page.renderSkin();
  } catch (e) {
    warn('redraw failed', e);
  }
}

/** Ears data for a skin image, or null. Images that are not data: URLs are fetched and trigger a rebuild. */
function earsForImage(image: Any): EarsSkin | null {
  if (!image || typeof image !== 'object') return null;
  const cached = earsByImage.get(image);
  if (cached !== undefined) return cached;
  const src: string = typeof image.src === 'string' ? image.src : '';
  const bytes = dataUrlToBytes(src);
  if (bytes) {
    const ears = isPng(bytes) ? loadEarsSkinFromPng(bytes) : null;
    earsByImage.set(image, ears);
    return ears;
  }
  if (src && !pendingImages.has(image)) {
    pendingImages.add(image);
    fetch(src)
      .then((r) => r.arrayBuffer())
      .then((buf) => {
        const png = new Uint8Array(buf);
        const ears = isPng(png) ? loadEarsSkinFromPng(png) : null;
        earsByImage.set(image, ears);
        if (ears) rebuildModels();
      })
      .catch(() => earsByImage.set(image, null));
  }
  return null;
}

function currentEars(): EarsSkin | null {
  const id = viewerCanvas()?.getAttribute('data-id');
  const image = id && page.namemc && page.namemc.images ? page.namemc.images[id] : null;
  return earsForImage(image);
}

function poseOptions(canvas: Element | null, info: ModelInfo): { time: number; limbSwing: number; capeAngle: number } {
  const time = parseFloat(canvas?.getAttribute('data-time') ?? '') || 0;
  let ticks = 0;
  if (canvas) {
    let clock = clocks.get(canvas);
    if (!clock) clocks.set(canvas, (clock = { last: time, ticks: 0 }));
    // data-time runs 0..1440 degrees, 360 per 1.5 s; a tick is 50 ms, i.e. 12 degrees.
    let delta = (time - clock.last + 1440) % 1440;
    if (delta > 720) delta -= 1440;
    clock.ticks += delta / 12;
    clock.last = time;
    ticks = clock.ticks;
  }
  const playing = !!document.querySelector('#play-pause-btn .fa-pause');
  return {
    time: ticks,
    limbSwing: playing && info.attachment.animated ? 0.6 : 0,
    // Follow the sway NameMC gives its own capes.
    capeAngle: 18 - 6 * Math.sin((time / 4) * (Math.PI / 180)),
  };
}

function updateModel(model: Any, canvas: Element | null): void {
  const info = infoByModel.get(model);
  if (!info) return;
  const ears = info.attachment;
  for (const part of Object.values(ears.groups)) part.visible = enabled;
  if (info.nativeCape) info.nativeCape.visible = !enabled;
  if (!enabled) return;
  ears.update({ slim: info.slim, elytra: info.elytra, ...poseOptions(canvas, info) });
}

function install(): boolean {
  if (installed) return true;
  const THREE = page.THREE;
  const original = page.buildSkinModel;
  if (!THREE || typeof original !== 'function' || typeof page.toCanvas !== 'function') return false;
  installed = true;

  // Remember which image each skin canvas was painted from: canvas pixels are
  // premultiplied and lose the data Ears stores in low-alpha pixels.
  const toCanvas = page.toCanvas;
  page.toCanvas = function (this: unknown, image: Any, ...rest: unknown[]) {
    const canvas = toCanvas.call(this, image, ...rest);
    if (canvas && image && rest.length === 0) imageByCanvas.set(canvas, image);
    return canvas;
  };

  page.buildSkinModel = function (this: unknown, skin: Any, cape: Any, slim: Any, flip: Any, elytra: Any) {
    let ears: EarsSkin | null = null;
    try {
      ears = skin ? earsForImage(imageByCanvas.get(skin)) ?? null : null;
      if (!ears && skin && !imageByCanvas.has(skin)) ears = currentEars();
    } catch (e) {
      warn('could not read skin', e);
    }
    if (!ears) return original.call(this, skin, cape, slim, flip, elytra);

    // The body itself only changes for erase regions, digitigrade legs and the
    // jacket/tail swap. NameMC forces the base layer opaque, which would turn
    // the removed leg pixels into black boxes, so that step is skipped for the
    // already-processed skin (its base layer is opaque wherever it should be).
    const useBody = enabled && ears.bodyModified;
    const makeOpaque = page.makeOpaque;
    let model: Any;
    try {
      if (useBody) page.makeOpaque = (bitmap: unknown) => bitmap;
      model = original.call(this, useBody ? imageToCanvas(ears.bodySkin) : skin, cape, slim, flip, elytra);
    } finally {
      page.makeOpaque = makeOpaque;
    }
    if (!model || !model.children || model.children.length < 6) return model;

    try {
      // The site's renderer is multisampled and would show the texels next to each quad as thin lines.
      const attachment = new EarsAttachment(THREE, ears, { pad: 2 });
      for (const [part, index, centreY] of PARTS) {
        const group = attachment.groups[part];
        group.position.set(0, centreY, 0);
        model.children[index].add(group);
      }
      const info: ModelInfo = {
        attachment,
        slim: !!slim,
        elytra: !!elytra,
        nativeCape: ears.features.capeEnabled && !elytra && model.children[6] ? model.children[6] : null,
      };
      infoByModel.set(model, info);
      model.userData.earsmc = true;
      model.userData.earsmcBody = useBody;
      updateModel(model, viewerCanvas());
    } catch (e) {
      warn('could not build Ears geometry', e);
    }
    return model;
  };

  // Refresh animated parts right before each frame is drawn. The site's
  // animation loop and drag handler both go through renderSkin().
  const renderSkin = page.renderSkin;
  if (typeof renderSkin === 'function') {
    page.renderSkin = function (this: unknown, ...args: unknown[]) {
      try {
        const state = siteState();
        if (state && state.model) updateModel(state.model, state.canvas ?? viewerCanvas());
      } catch (e) {
        warn('update failed', e);
      }
      const result = renderSkin.apply(this, args);
      try {
        // The site creates its camera during the first frame; redraw once if its shape was off.
        if (fitCamera()) renderSkin.apply(this, args);
      } catch (e) {
        warn('update failed', e);
      }
      return result;
    };
  }

  rebuildModels();
  setupButton();
  return true;
}

/** Keep the camera's shape in step with the canvas's on-screen shape. Returns true if it changed. */
function fitCamera(): boolean {
  const state = siteState();
  const canvas = state?.canvas ?? viewerCanvas();
  const camera = state?.camera;
  if (!canvas || !camera || !canvas.clientWidth || !canvas.clientHeight) return false;
  const aspect = canvas.clientWidth / canvas.clientHeight;
  // The site's own 3:4 canvas lands within this tolerance, so nothing changes until we widen it.
  if (Math.abs(camera.aspect - aspect) < 0.004) return false;
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
  return true;
}

/**
 * NameMC's canvas is narrower than the card it sits in. A plain player never
 * reaches its edges, but tails, wings and wide ears do and get cut off, so for
 * Ears skins the canvas takes the card's full width. The height and the size
 * of the player stay as they were.
 */
function syncFrame(remeasure = false): void {
  const canvas = viewerCanvas();
  const holder = canvas?.parentElement;
  if (!canvas || !holder) return;
  const widen = enabled && !!currentEars();
  const applied = canvas.dataset.earsmcWide === '1';
  if (applied && (!widen || remeasure)) {
    canvas.style.removeProperty('width');
    canvas.style.removeProperty('height');
    delete canvas.dataset.earsmcWide;
  } else if (applied === widen) {
    return;
  }
  if (widen) {
    const rect = canvas.getBoundingClientRect();
    // Nothing to gain when the card is no wider than the canvas (narrow screens).
    if (rect.height > 0 && holder.clientWidth > rect.width + 1) {
      canvas.style.setProperty('height', `${rect.height}px`);
      canvas.style.setProperty('width', '100%');
      canvas.dataset.earsmcWide = '1';
    }
  }
  if (fitCamera()) {
    try {
      page.renderSkin?.();
    } catch {
      // The site's renderer is not ready; the next frame picks the new shape up.
    }
  }
}

function setupButton(): void {
  const sync = (): void => {
    const canvas = viewerCanvas();
    let button = document.getElementById('earsmc-btn') as HTMLButtonElement | null;
    if (!canvas) {
      // Another extension (NameMC Extras) swapped the site's viewer for its own, which we do not
      // draw into: a toggle left over from before the swap would do nothing.
      if (button) button.hidden = true;
      return;
    }
    const anchor = document.getElementById('elytra-btn') ?? document.getElementById('play-pause-btn');
    if (!anchor || !anchor.parentElement) return;
    if (!button) {
      button = document.createElement('button');
      button.id = 'earsmc-btn';
      button.type = 'button';
      button.title = 'Ears';
      button.setAttribute('aria-label', 'Ears');
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('width', '20');
      svg.setAttribute('height', '20');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'currentColor');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('fill-rule', 'evenodd');
      path.setAttribute('d', EARS_ICON_PATH);
      svg.appendChild(path);
      button.appendChild(svg);
      button.addEventListener('click', () => {
        enabled = !enabled;
        writeEnabled(enabled);
        // Body changes (legs, erase) are baked into the model, so rebuild.
        rebuildModels();
        sync();
      });
      anchor.insertAdjacentElement('afterend', button);
    }
    // Mirror how the site styles its own toggle (the elytra button).
    button.className = `btn m-1 btn-icon ${enabled ? 'btn-primary active' : 'btn-secondary'}`;
    button.setAttribute('aria-pressed', String(enabled));
    button.hidden = !currentEars();
    syncFrame();
  };

  sync();
  const canvas = viewerCanvas();
  if (canvas) {
    // Hovering the skin history swaps the viewer's skin; show the toggle only for Ears skins.
    // The class goes away when the canvas stops being the site's viewer.
    new MutationObserver(sync).observe(canvas, { attributes: true, attributeFilter: ['data-id', 'class'] });
  }
  window.addEventListener('resize', () => syncFrame(true));
  // Pausing stops the site's render loop; draw one more frame so the pose settles.
  document.getElementById('play-pause-btn')?.addEventListener('click', () => {
    setTimeout(() => {
      try {
        page.renderSkin?.();
      } catch {
        // The site's renderer is not ready; nothing to refresh.
      }
    }, 0);
  });
  // Skins are registered asynchronously (window.namemc.images); catch late arrivals.
  let tries = 0;
  const timer = setInterval(() => {
    sync();
    if (++tries > 20) clearInterval(timer);
  }, 500);
}

function start(): void {
  if (install()) return;
  // The site's script may load after us; retry at the usual milestones.
  const retry = (): void => {
    if (install()) {
      document.removeEventListener('readystatechange', retry);
      window.removeEventListener('load', retry);
      clearInterval(timer);
    }
  };
  document.addEventListener('readystatechange', retry);
  window.addEventListener('load', retry);
  let tries = 0;
  const timer = setInterval(() => {
    retry();
    if (++tries > 100) clearInterval(timer);
  }, 100);
}

start();
