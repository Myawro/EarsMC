import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EAR_MODES, TAIL_MODES } from '../src/core/features.ts';
import { buildQuads, type Quad } from '../src/core/render.ts';
import { loadEarsSkin } from '../src/core/skin.ts';
import { MAGIC, makeV0Skin } from './helpers.ts';

const byName = (lk: Record<string, number>): Record<string, number> => lk;
const EAR_PIXEL = byName({ none: MAGIC.red, above: MAGIC.blue, sides: MAGIC.green, behind: MAGIC.purple, around: MAGIC.cyan,
  floppy: MAGIC.orange, cross: MAGIC.pink, out: MAGIC.purple2, tall: MAGIC.white, tallCross: MAGIC.gray });
const TAIL_PIXEL = byName({ none: MAGIC.red, down: MAGIC.blue, back: MAGIC.green, up: MAGIC.purple, vertical: MAGIC.orange,
  cross: MAGIC.pink, crossOverlap: MAGIC.purple2, star: MAGIC.white, starOverlap: MAGIC.gray });

function checkQuads(quads: Quad[], label: string): void {
  for (const q of quads) {
    for (const v of q.positions) assert.ok(Number.isFinite(v), `${label}: finite position`);
    for (const v of q.uvs) assert.ok(v >= -1e-6 && v <= 1 + 1e-6, `${label}: uv in range (${v})`);
    // The stated normal must agree with the winding order.
    const p = q.positions;
    const ax = p[3] - p[0], ay = p[4] - p[1], az = p[5] - p[2];
    const bx = p[6] - p[0], by = p[7] - p[1], bz = p[8] - p[2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const len = Math.hypot(nx, ny, nz);
    assert.ok(len > 1e-9, `${label}: quad ${q.tag} is not degenerate`);
    const dot = (nx * q.normal[0] + ny * q.normal[1] + nz * q.normal[2]) / len;
    // Skewed quads (digitigrade legs) keep the flat lighting normal the mod gives them.
    const limit = q.tag === 'legs' ? 0.3 : 0.999;
    assert.ok(dot > limit, `${label}: quad ${q.tag} normal matches winding (dot ${dot})`);
  }
}

test('every ear mode produces well-formed quads on the head', () => {
  for (const mode of EAR_MODES) {
    const ears = loadEarsSkin(makeV0Skin({ 1: EAR_PIXEL[mode], 4: MAGIC.red }));
    assert.ok(ears);
    assert.equal(ears.features.earMode, mode);
    const quads = buildQuads(ears.features, { slim: false }).filter((q) => q.tag === 'ears');
    if (mode === 'none') assert.equal(quads.length, 0);
    else assert.ok(quads.length >= 2, `${mode}: has quads`);
    for (const q of quads) assert.equal(q.part, 'head');
    checkQuads(quads, `ears ${mode}`);
  }
});

test('every tail mode produces well-formed quads on the torso', () => {
  for (const mode of TAIL_MODES) {
    const ears = loadEarsSkin(makeV0Skin({ 1: MAGIC.red, 4: TAIL_PIXEL[mode], 5: 0x40c080 }));
    assert.ok(ears);
    assert.equal(ears.features.tailMode, mode);
    const quads = buildQuads(ears.features, { slim: false, time: 13 }).filter((q) => q.tag === 'tail');
    if (mode === 'none') assert.equal(quads.length, 0);
    else assert.ok(quads.length >= 2, `${mode}: has quads`);
    for (const q of quads) assert.equal(q.part, 'torso');
    checkQuads(quads, `tail ${mode}`);
  }
});

test('snout, chest, claws, horn and digitigrade legs are well-formed for both arm models', () => {
  for (const slim of [false, true]) {
    for (const leg of [MAGIC.blue, MAGIC.green, MAGIC.pink]) {
      const ears = loadEarsSkin(makeV0Skin({ 1: MAGIC.red, 3: MAGIC.cyan, 4: MAGIC.red, 6: 0x040201, 7: 0x600000, 11: leg }));
      assert.ok(ears);
      const quads = buildQuads(ears.features, { slim, available: ears.textures });
      const tags = new Set(quads.map((q) => q.tag));
      for (const tag of ['snout', 'chest', 'claws', 'horn'] as const) assert.ok(tags.has(tag), `has ${tag}`);
      assert.equal(tags.has('legs'), leg !== MAGIC.blue);
      checkQuads(quads, `slim=${slim} leg=${leg.toString(16)}`);
    }
  }
});

test('the snout sits on the front of the head', () => {
  const ears = loadEarsSkin(makeV0Skin({ 1: MAGIC.red, 4: MAGIC.red, 6: 0x040201 }));
  assert.ok(ears);
  const snout = buildQuads(ears.features, { slim: false }).filter((q) => q.tag === 'snout');
  const zs = snout.flatMap((q) => [q.positions[2], q.positions[5], q.positions[8], q.positions[11]]);
  assert.equal(Math.min(...zs), 4);
  assert.equal(Math.max(...zs), 5);
});
