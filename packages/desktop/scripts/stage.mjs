// Puts everything the installed app needs into packages/desktop/app, which electron-builder
// packs as it is: the desktop app and the node each bundled into a few files, the web app,
// the desktop app's own pages, and the one native module, the database, copied as installed
// here with the binaries it ships. Run `npm run build` first.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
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

// The database module, the one the lockfile pins and the tests ran with. Its binaries are
// Node-API, so the same file serves Node.js and Electron and nothing is compiled: only the ones
// for this system are taken, and none of the C sources.
const fromNode = createRequire(join(packages, 'node', 'package.json'));
const sqlite = dirname(fromNode.resolve('better-sqlite3/package.json'));
const sqliteOut = join(out, 'node_modules', 'better-sqlite3');
for (const part of ['package.json', 'LICENSE', 'lib']) cpSync(join(sqlite, part), join(sqliteOut, part), { recursive: true });
const binaries = readdirSync(join(sqlite, 'prebuilds')).filter((file) => file.startsWith(process.platform));
if (binaries.length === 0) throw new Error(`better-sqlite3 ships no binary for ${process.platform}.`);
for (const file of binaries) cpSync(join(sqlite, 'prebuilds', file), join(sqliteOut, 'prebuilds', file));
const addonApi = dirname(createRequire(join(sqlite, 'package.json')).resolve('node-addon-api/package.json'));
cpSync(addonApi, join(out, 'node_modules', 'node-addon-api'), { recursive: true });

// The app's own package: no dependencies but the database module, which is native.
const desktopPackage = read(join(desktop, 'package.json'));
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
      dependencies: { 'better-sqlite3': read(join(sqlite, 'package.json')).version },
    },
    null,
    2,
  )}\n`,
);
console.log(`Staged the app in ${out}`);
