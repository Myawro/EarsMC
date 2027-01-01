// Builds dist/firefox and dist/chrome: bundled content scripts, manifest, icons.
import { build, context } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

const sites = [
  { name: 'namemc', matches: ['*://namemc.com/*', '*://*.namemc.com/*'] },
  { name: 'laby', matches: ['*://laby.net/*', '*://*.laby.net/*'] },
  { name: 'crafty', matches: ['*://crafty.gg/*', '*://*.crafty.gg/*'] },
];

// The Chrome Web Store rejects manifest descriptions longer than 132 characters.
const DESCRIPTION = 'Shows Ears mod ears, tails, wings and more in the 3D skin viewers on NameMC, Crafty.gg and Laby.net. By DocPaint and Avro170.';
if (DESCRIPTION.length > 132) throw new Error(`manifest description is ${DESCRIPTION.length} characters, the limit is 132`);
const AUTHORS = 'DocPaint and Avro170';

function manifest(browser) {
  const m = {
    manifest_version: 3,
    name: 'EarsMC',
    version: pkg.version,
    description: DESCRIPTION,
    homepage_url: 'https://github.com/Myawro/EarsMC',
    icons: { 16: 'icons/16.png', 32: 'icons/32.png', 48: 'icons/48.png', 96: 'icons/96.png', 128: 'icons/128.png' },
    content_scripts: sites.map((s) => ({
      matches: s.matches,
      js: [`content/${s.name}.js`],
      run_at: 'document_start',
      // The viewers live in the page's JavaScript world, so the scripts must too.
      world: 'MAIN',
    })),
  };
  if (browser === 'firefox') {
    // Chrome reserves this key for a publisher e-mail, so it is only set for Firefox.
    m.author = AUTHORS;
    m.browser_specific_settings = {
      gecko: {
        id: 'earsmc@myawro.github.io',
        strict_min_version: '128.0',
        // Required by addons.mozilla.org: the extension sends no user data anywhere.
        data_collection_permissions: { required: ['none'] },
      },
    };
  } else {
    m.minimum_chrome_version = '111';
  }
  return m;
}

const options = (browser) => ({
  entryPoints: Object.fromEntries(sites.map((s) => [s.name, join(root, 'src/sites', s.name, 'index.ts')])),
  outdir: join(root, 'dist', browser, 'content'),
  bundle: true,
  format: 'iife',
  target: browser === 'firefox' ? 'firefox128' : 'chrome111',
  legalComments: 'none',
  logLevel: 'info',
});

for (const browser of ['firefox', 'chrome']) {
  const out = join(root, 'dist', browser);
  await rm(out, { recursive: true, force: true });
  await mkdir(join(out, 'content'), { recursive: true });
  await writeFile(join(out, 'manifest.json'), JSON.stringify(manifest(browser), null, 2) + '\n');
  await cp(join(root, 'assets/icons'), join(out, 'icons'), { recursive: true });
  await cp(join(root, 'LICENSE'), join(out, 'LICENSE'));
  await cp(join(root, 'THIRD_PARTY.md'), join(out, 'THIRD_PARTY.md'));
  if (args.has('--watch')) {
    const ctx = await context(options(browser));
    await ctx.watch();
  } else {
    await build(options(browser));
    if (args.has('--zip')) {
      const zip = join(root, 'dist', `earsmc-${browser}-${pkg.version}.zip`);
      await rm(zip, { force: true });
      execFileSync('zip', ['-r', '-q', zip, '.'], { cwd: out });
      console.log(`packed ${zip}`);
    }
  }
}
