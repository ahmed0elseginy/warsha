// Copies what the desktop app's own pages need next to them: the design system and the icons.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const out = join(here, '..', 'dist', 'static');
mkdirSync(out, { recursive: true });
copyFileSync(join(root, 'design', 'system.css'), join(out, 'system.css'));
for (const name of ['shell.html', 'shell.js']) copyFileSync(join(here, '..', 'static', name), join(out, name));
for (const name of ['favicon-32.png', 'mark-64.png', 'mark-256.png', 'icon-macos-512.png']) {
  copyFileSync(join(root, 'design', 'assets', name), join(out, name));
}
