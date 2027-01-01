# Store listing (English)

**English** | [Русский](listing.ru.md)

Texts and images for the Chrome Web Store and addons.mozilla.org (AMO).
Copy each block into the matching field of the store form.

## Name

```
EarsMC
```

## Summary

Chrome takes this from the manifest (132 characters at most); AMO allows 250.

```
Shows Ears mod ears, tails, wings and more in the 3D skin viewers on NameMC, Crafty.gg and Laby.net. By DocPaint and Avro170.
```

## Description

```
EarsMC shows the parts added by the Ears mod for Minecraft - ears, tails, snouts, wings and more - in the interactive 3D skin viewers on NameMC, Crafty.gg and Laby.net.

These sites draw every skin as a plain player model, so a skin made for Ears looks unfinished there. EarsMC reads the Ears data stored in the skin file and adds the missing parts to the site's own 3D scene. Rotation, zoom, the walking animation, capes and the rest of the interface stay exactly as the site made them.

What it shows
- Ears in every mode and position
- Tails, including multi-segment ones, with animation
- Snouts, horns and halos
- Claws and chest
- Wings, with animation
- The Ears cape
- Ears 2 additions: digitigrade legs, the jacket back and tail swap
- Erased regions and emissive (glowing) pixels
- Alfalfa data

How to use it
Open a profile or a skin page on one of the supported sites. If the skin contains Ears data, the extra parts appear in the 3D viewer right away. An Ears button next to the viewer's own buttons switches them off and on again; the choice is remembered.

Privacy
EarsMC has no settings page, no accounts and no analytics. It collects nothing and sends nothing anywhere. It works only on namemc.com, crafty.gg and laby.net, and only reads the skin image the page already shows.

Good to know
- Only the interactive 3D viewer is changed; flat previews and thumbnails stay as they are.
- NameMC Extras replaces the NameMC viewer on profile pages with its own. EarsMC does not draw into that one, and the two extensions do not get in each other's way.

Open source under the Apache-2.0 licence: https://github.com/Myawro/EarsMC

Made by DocPaint and Avro170.

EarsMC is an unofficial, independent project. It is not affiliated with the supported sites or with the makers of the mod or the game.
```

## Category and tags

Suggestions; pick the closest ones the form offers.

- Chrome Web Store category: Games, or Just for Fun
- AMO categories: Games & Entertainment, Appearance
- AMO tags: `minecraft`, `skin`, `ears`, `namemc`, `3d`

## Links

- Homepage: https://github.com/Myawro/EarsMC
- Support: https://github.com/Myawro/EarsMC/issues
- Licence: Apache-2.0
- Privacy policy: https://github.com/Myawro/EarsMC/blob/main/PRIVACY.md

## Chrome Web Store, "Privacy practices" tab

Single purpose:

```
Shows the extra skin parts of the Ears mod for Minecraft (ears, tails, wings and similar) in the 3D skin viewers of NameMC, Crafty.gg and Laby.net.
```

Host permission justification (the content scripts run on these sites):

```
The extension adds geometry to the 3D skin viewer on namemc.com, crafty.gg and laby.net, so its content scripts have to run on pages of these three sites. It is not active anywhere else.
```

Remote code: No. All code is inside the package.

Data usage: nothing is collected. Tick none of the data types and confirm
the statements at the bottom of the form.

## AMO, notes for reviewers

```
The content scripts are bundled with esbuild from TypeScript and are not minified. The source archive is attached.

Build (Node.js 22.18 or newer, npm):
  npm ci
  npm run build
The result is in dist/firefox.

The scripts run in the page's JavaScript world ("world": "MAIN"), because the 3D viewers and their scenes live there. The extension makes no requests of its own apart from loading the skin image the page already shows, from the site's own servers. The only stored value is the on/off state of the Ears button, kept in the site's localStorage.

To see it working: open https://namemc.com/profile/DocPaint.1 - the skin has ears, a snout and a wing, and an Ears button appears next to the viewer's buttons.
```

## Images

Screenshots, 1280x800, 24-bit PNG without alpha (fits both stores):

1. `screenshots/01-namemc-profile.png` - a NameMC profile with the Ears button
2. `screenshots/02-namemc.png` - NameMC viewer without and with EarsMC
3. `screenshots/03-crafty.png` - Crafty.gg viewer without and with EarsMC
4. `screenshots/04-laby.png` - Laby.net viewer without and with EarsMC

Promotional images for the Chrome Web Store:

- `promo/small-440x280.png` - small promo tile
- `promo/marquee-1400x560.png` - marquee (optional)

The store icon is `assets/icons/128.png`, already inside the package.

The images were made on local copies of the sites' viewers with the skin of
DocPaint. The first screenshot is a saved copy of the profile page with the
advertising slots and the following list hidden.
