// Copies what the app's own screens share with the web app into the assets: the design
// system and its fonts, and the app icon in each density.
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const repo = join(root, '..', '..');
const out = join(root, 'app', 'src', 'main', 'assets', 'app', 'generated');
const require = createRequire(join(repo, 'packages', 'web', 'package.json'));

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'fonts'), { recursive: true });
copyFileSync(join(repo, 'design', 'system.css'), join(out, 'system.css'));

// Only the faces the screens use, latin and arabic subsets, as woff2.
const faces = [
  ['IBM Plex Sans', '@fontsource/ibm-plex-sans', 'ibm-plex-sans-latin', [400, 500, 600]],
  ['IBM Plex Sans Arabic', '@fontsource/ibm-plex-sans-arabic', 'ibm-plex-sans-arabic-arabic', [400, 500, 600]],
  ['JetBrains Mono', '@fontsource/jetbrains-mono', 'jetbrains-mono-latin', [400, 500]],
  ['Pixelify Sans', '@fontsource/pixelify-sans', 'pixelify-sans-latin', [600]],
];
let css = '';
for (const [family, pkg, prefix, weights] of faces) {
  const dir = join(dirname(require.resolve(`${pkg}/package.json`)), 'files');
  for (const weight of weights) {
    const file = `${prefix}-${weight}-normal.woff2`;
    copyFileSync(join(dir, file), join(out, 'fonts', file));
    css += `@font-face { font-family: '${family}'; font-style: normal; font-weight: ${weight}; font-display: swap; src: url('fonts/${file}') format('woff2'); }\n`;
  }
}
writeFileSync(join(out, 'fonts.css'), css);

// The launcher icon, from the web app's, at each density Android asks for.
const icon = join(repo, 'packages', 'web', 'public', 'icons', '512.png');
const res = join(root, 'app', 'src', 'main', 'res');
for (const density of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
  mkdirSync(join(res, `mipmap-${density}`), { recursive: true });
  copyFileSync(icon, join(res, `mipmap-${density}`, 'ic_launcher.png'));
}
console.log('Staged the design system, fonts and icon.');
