// Builds an APK that needs no release key, to see the app builds or to try it on your own phone.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.platform === 'win32';

function run(command, args, options = {}) {
  const done = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (done.error) {
    console.error(`${command} could not be started: ${done.error.message}`);
    process.exit(1);
  }
  if (done.status !== 0) process.exit(done.status ?? 1);
}

run(process.execPath, [join(root, 'scripts', 'stage.mjs')]);
// By its whole path: cmd does not look in the current folder when NoDefaultCurrentDirectoryInExePath is set.
run(windows ? `"${join(root, 'gradlew.bat')}"` : './gradlew', ['assembleDebug'], { shell: windows });
