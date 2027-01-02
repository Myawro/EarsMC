# EarsMC

[![CI](https://github.com/Myawro/EarsMC/actions/workflows/ci.yml/badge.svg)](https://github.com/Myawro/EarsMC/actions/workflows/ci.yml)

**English** | [Русский](README.ru.md)

A browser extension that adds the features of the
[Ears](https://ears.y2k.diy/) mod to the interactive 3D skin viewers on
[NameMC](https://namemc.com), [Crafty.gg](https://crafty.gg) and
[Laby.net](https://laby.net).

These sites show a skin as a plain player model, so ears, tails, wings and the
other Ears parts are not visible there. EarsMC reads the Ears data straight
from the skin file and adds the missing geometry to the site's own scene, so
camera controls, animation, capes and the interface stay native.

![The NameMC viewer without and with EarsMC](store/screenshots/02-namemc.png)

Made by DocPaint and Avro170.

## Install

<a href="https://addons.mozilla.org/en-US/firefox/addon/earsmc/"><img src="store/badges/firefox.svg" alt="Get the add-on for Firefox" height="60"></a>
<a href="https://chromewebstore.google.com/detail/earsmc/jgnaidafajijmlnaihjdflidccpfbcpe"><img src="store/badges/chrome-web-store.png" alt="Available in the Chrome Web Store" height="60"></a>

## Features

- Ears data v0 (coloured pixels) and v1 (bit-packed), Alfalfa
- Ears in every mode and anchor, tail (including cross/star), snout, horn,
  halos, claws, chest, wings, Ears cape
- Ears 2: digitigrade legs, jacket back and tail swap
- Erase regions, emissive pixels
- Tail and wing animation in step with the site's walking animation
- An Ears button next to the viewer's own buttons; the choice is remembered

The site's capes are left alone. The Ears cape replaces the native one only
when the skin has it and Ears is switched on; it is hidden in elytra mode.

## Compatibility

[NameMC Extras](https://github.com/NameMC-Extras/NameMC-Extras) replaces the
NameMC viewer on profile pages with its own. EarsMC does not draw into that
one: Ears parts are not shown there, the Ears button is hidden, and the two
extensions do not get in each other's way. Where Extras keeps the native viewer
(skin pages, for example), EarsMC works as usual.

## Building

Node.js 22.18 or newer is required.

```sh
npm install
npm run build      # dist/firefox and dist/chrome
npm test           # unit tests for the core
npm run typecheck
npm run package    # build plus zip archives in dist/
```

## Releases

Ready-made archives are on the
[releases page](https://github.com/Myawro/EarsMC/releases): one for Firefox,
one for Chrome and one with the sources. The Firefox archive is not signed by
Mozilla, so release Firefox only accepts it as a temporary add-on (see below).

The version number lives in `package.json`; the build copies it into the
manifest. To publish a new version:

1. Describe the changes in a new section of [CHANGELOG.md](CHANGELOG.md).
2. Raise the version: `npm version patch --no-git-tag-version` (or `minor`,
   `major`).
3. Commit and push to `main`.

CI builds the extension on every push. When `package.json` carries a version
that has no release yet, CI also creates the `v<version>` tag and a GitHub
release with the three archives and the matching changelog section. Pushes
that leave the version alone only produce build artifacts on the run's page.

## Installing for development

Firefox, Zen and other derivatives: open `about:debugging`, go to
"This Firefox", press "Load Temporary Add-on…" and pick
`dist/firefox/manifest.json`. A temporary add-on lives until the browser is
restarted; after a rebuild press Reload on the same page.

Chrome: open `chrome://extensions`, turn on developer mode, press
"Load unpacked" and pick the `dist/chrome` folder.

## Layout

- `src/core` - PNG and Ears format parsing, geometry building; independent of
  the browser and of any particular site
- `src/sites/shared` - shared binding of the geometry to three.js
- `src/sites/<site>` - one adapter per site
- `scripts` - extension build and icon generation
- `store` - texts, screenshots, promo images and badges for the extension
  stores
- `test` - unit tests for the core

## License

Apache-2.0, see [LICENSE](LICENSE). The format and geometry logic is ported
from the Ears mod (MIT); details are in [THIRD_PARTY.md](THIRD_PARTY.md).

The project is not affiliated with the authors of Ears, NameMC, Crafty.gg,
LabyMod, Mojang or Microsoft.
