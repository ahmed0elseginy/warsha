// Starts the app electron-builder just made (from release/, unpacked) with a fresh data folder,
// lets it picture its screens, and fails unless the bundled node started, the database module
// loaded and the window paired itself. The release workflow runs it on every system before
// anything is published.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const release = join(dirname(fileURLToPath(import.meta.url)), '..', 'release');
const folders = readdirSync(release);
const binary = (() => {
  if (process.platform === 'win32') return join(release, 'win-unpacked', 'Warsha.exe');
  if (process.platform === 'linux') return join(release, 'linux-unpacked', 'warsha');
  const mac = folders.find((name) => name.startsWith('mac'));
  return mac ? join(release, mac, 'Warsha.app', 'Contents', 'MacOS', 'Warsha') : '';
})();
if (!existsSync(binary)) {
  console.error(`No unpacked app in ${release}: ${folders.join(', ')}`);
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), 'warsha-smoke-'));
const shots = join(scratch, 'shots');
const args = [`--user-data-dir=${join(scratch, 'user')}`, `--smoke=${shots}`];
// A CI machine has no set-up sandbox helper; the check is about Warsha, not Chromium's sandbox.
if (process.platform === 'linux') args.push('--no-sandbox');
const run = spawnSync(binary, args, { env: { ...process.env, WARSHA_HOME: join(scratch, 'data') }, stdio: 'inherit', timeout: 180_000 });
if (run.error) throw run.error;

const reportFile = join(shots, 'report.json');
if (!existsSync(reportFile)) {
  console.error('The app wrote no report.');
  process.exit(1);
}
const report = JSON.parse(readFileSync(reportFile, 'utf8'));
console.log(JSON.stringify(report, null, 2));
const ok = report.state === 'ready' && report.ownNode === true && report.app === true && report.quit === true && !report.error;
if (!ok) {
  console.error('The installed app did not start as it should.');
  process.exit(1);
}
console.log(`The installed app works. Pictures: ${shots}`);
