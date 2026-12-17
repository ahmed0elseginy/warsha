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
  // The build for this machine's own processor: electron-builder puts the Intel app in mac/ and
  // the Apple silicon one in mac-arm64/. An Intel app on Apple silicon would run under Rosetta,
  // which a CI machine may not have.
  const mac = process.arch === 'arm64' ? 'mac-arm64' : 'mac';
  return folders.includes(mac) ? join(release, mac, 'Warsha.app', 'Contents', 'MacOS', 'Warsha') : '';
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
if (run.error) {
  // Whatever the app managed to log says where it stopped.
  const logs = join(scratch, 'user', 'logs');
  for (const file of existsSync(logs) ? readdirSync(logs) : []) console.error(`--- ${file}\n${readFileSync(join(logs, file), 'utf8')}`);
  throw run.error;
}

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
