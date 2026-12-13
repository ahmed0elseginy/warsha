// Puts everything the installed app needs into packages/desktop/app, which electron-builder
// packs as it is: the desktop app and the node each bundled into a few files, the web app,
// the desktop app's own pages, and the one native module, the database, which electron-builder
// rebuilds for Electron. Run `npm run build` first.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = join(here, '..');
const packages = join(desktop, '..');
const out = join(desktop, 'app');
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
execFileSync(process.execPath, [join(here, 'static.mjs')], { stdio: 'inherit' });

// The bundles are ES modules; what they bundle from CommonJS packages still calls require.
const banner = { js: "import { createRequire as __warshaRequire } from 'node:module'; const require = __warshaRequire(import.meta.url);" };
const common = { bundle: true, platform: 'node', format: 'esm', target: 'node22', banner, legalComments: 'none', logLevel: 'warning' };

// The desktop app's main process. Electron is the app itself, not a module to bundle.
await build({ ...common, entryPoints: [join(desktop, 'dist', 'main.js')], outfile: join(out, 'main.js'), external: ['electron'] });
cpSync(join(desktop, 'dist', 'preload.cjs'), join(out, 'preload.cjs'));
cpSync(join(desktop, 'dist', 'static'), join(out, 'static'), { recursive: true });

// The node, run by Electron's own Node.js. The web app sits where the node looks for it
// (`../../web/dist` from its own file), and the demo engine's script next to it.
const nodeOut = join(out, 'node', 'dist');
await build({
  ...common,
  entryPoints: { cli: join(packages, 'node', 'dist', 'cli.js'), demoScript: join(packages, 'node', 'dist', 'engines', 'demoScript.js') },
  outdir: nodeOut,
  external: ['better-sqlite3'],
});
cpSync(join(packages, 'web', 'dist'), join(out, 'web', 'dist'), { recursive: true });

// The app's own package: no dependencies but the database module, which is native.
const desktopPackage = read(join(desktop, 'package.json'));
const nodePackage = read(join(packages, 'node', 'package.json'));
writeFileSync(
  join(out, 'package.json'),
  `${JSON.stringify(
    {
      name: 'warsha',
      productName: desktopPackage.productName,
      version: desktopPackage.version,
      description: desktopPackage.description,
      license: desktopPackage.license,
      author: desktopPackage.author,
      homepage: desktopPackage.homepage,
      type: 'module',
      main: 'main.js',
      dependencies: { 'better-sqlite3': nodePackage.dependencies['better-sqlite3'] },
    },
    null,
    2,
  )}\n`,
);
// Installed without its build step: electron-builder builds it for Electron, not this Node.js.
execFileSync('npm', ['install', '--omit=dev', '--no-package-lock', '--no-audit', '--no-fund', '--ignore-scripts'], { cwd: out, stdio: 'inherit', shell: process.platform === 'win32' });
console.log(`Staged the app in ${out}`);
