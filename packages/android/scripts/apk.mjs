// Builds the signed APK for a release and checks it before anyone can download it:
// the signature must verify, and it must be made with the key whose fingerprint is in
// signing.sha256. The result is release/Warsha-<version>.apk.
//
// The key comes from keystore.properties or from WARSHA_KEYSTORE_* in the environment
// (see app/build.gradle.kts). Without a key this stops; `npm run apk:debug` needs none.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.platform === 'win32';

function stop(message) {
  console.error(message);
  process.exit(1);
}

function run(command, args, options = {}) {
  const done = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (done.error) stop(`${command} could not be started: ${done.error.message}`);
  if (done.status !== 0) process.exit(done.status ?? 1);
  return done;
}

// apksigner comes with the Android SDK's build tools; the newest installed one is used.
function apksigner() {
  let sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
  const local = join(root, 'local.properties');
  if (!sdk && existsSync(local)) {
    sdk = /^sdk\.dir=(.+)$/m.exec(readFileSync(local, 'utf8'))?.[1].trim().replaceAll('\\\\', '\\').replaceAll('\\:', ':');
  }
  const tools = sdk ? join(sdk, 'build-tools') : null;
  if (!tools || !existsSync(tools)) stop('The Android SDK build tools were not found, so the signature cannot be checked. Set ANDROID_HOME.');
  const versions = readdirSync(tools).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (const version of versions.reverse()) {
    const file = join(tools, version, windows ? 'apksigner.bat' : 'apksigner');
    if (existsSync(file)) return file;
  }
  return stop(`No apksigner under ${tools}.`);
}

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const outputs = join(root, 'app', 'build', 'outputs', 'apk', 'release');
// An APK left from an earlier build must not pass for this one.
rmSync(outputs, { recursive: true, force: true });

run(process.execPath, [join(root, 'scripts', 'stage.mjs')]);
// By its whole path: cmd does not look in the current folder when NoDefaultCurrentDirectoryInExePath is set.
run(windows ? `"${join(root, 'gradlew.bat')}"` : './gradlew', ['assembleRelease'], { shell: windows });

const built = join(outputs, 'app-release.apk');
if (!existsSync(built)) {
  stop('The build made no signed APK: no release key was given.\nMake one with `npm run keystore -w @warsha/android`, or give WARSHA_KEYSTORE_FILE, WARSHA_KEYSTORE_PASSWORD, WARSHA_KEY_ALIAS and WARSHA_KEY_PASSWORD.');
}

// Through a shell on Windows (apksigner is a .bat there), so paths with a space are quoted.
const quoted = (path) => (windows ? `"${path}"` : path);
const checked = spawnSync(quoted(apksigner()), ['verify', '--print-certs', quoted(built)], { encoding: 'utf8', shell: windows });
if (checked.status !== 0) stop(`The APK's signature does not verify:\n${checked.stdout}${checked.stderr}`);
const signer = /Signer #1 certificate SHA-256 digest: ([0-9a-f]{64})/.exec(checked.stdout)?.[1];
if (!signer) stop('The signer of the APK could not be read.');

const pinned = join(root, 'signing.sha256');
if (!existsSync(pinned)) stop('signing.sha256 is missing, so the key cannot be checked. `npm run keystore` writes it; commit it.');
const expected = readFileSync(pinned, 'utf8').trim().toLowerCase();
if (signer !== expected) {
  stop(`This APK is signed with another key.\n  signed with: ${signer}\n  expected:    ${expected}\nIt would not install over the app people already have. Nothing was put in release/.`);
}

const release = join(root, 'release');
mkdirSync(release, { recursive: true });
const file = join(release, `Warsha-${version}.apk`);
copyFileSync(built, file);
console.log(`${file}\nSigned with ${signer}`);
