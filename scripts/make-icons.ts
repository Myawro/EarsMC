// Regenerates assets/icons/*.png from the 16x16 pixel art below.
// Run with: node scripts/make-icons.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng } from '../src/core/png.ts';
import { createImage } from '../src/core/image.ts';

const PALETTE: Record<string, [number, number, number, number]> = {
  '.': [0, 0, 0, 0],
  o: [0x4a, 0x2f, 0x1d, 255], // outline
  f: [0xe8, 0x9a, 0x4b, 255], // fur
  d: [0xc9, 0x7b, 0x34, 255], // fur shade
  p: [0xf7, 0xb8, 0xc8, 255], // inner ear
  w: [0xff, 0xf3, 0xe2, 255], // muzzle
  e: [0x2b, 0x2b, 0x3a, 255], // eyes
  n: [0x7a, 0x3b, 0x3b, 255], // nose
};

const ART = [
  '................',
  '.oo..........oo.',
  '.ofo........ofo.',
  '.ofpo......opfo.',
  '.ofpfoooooofpfo.',
  '.offffffffffffo.',
  '.offffffffffffo.',
  '.offeffffffeffo.',
  '.offeffffffeffo.',
  '.offffwwwwffffo.',
  '.offfwwnnwwfffo.',
  '.odffwwwwwwffdo.',
  '.oddffwwwwffddo.',
  '.oddddddddddddo.',
  '..oooooooooooo..',
  '................',
];

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'icons');
mkdirSync(out, { recursive: true });
for (const size of [16, 32, 48, 96, 128]) {
  const img = createImage(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const c = PALETTE[ART[Math.floor((y * 16) / size)][Math.floor((x * 16) / size)]];
      img.data.set(c, (y * size + x) * 4);
    }
  }
  writeFileSync(join(out, `${size}.png`), encodePng(img));
}
