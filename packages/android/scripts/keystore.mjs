// Makes the key that signs every release of the Android app, once.
//
// The key file goes outside the repository (by default ~/.warsha-release/android.jks), with
// a password made here that is never shown. keystore.properties, which Git ignores, tells
// the build where both are. The key's fingerprint, which is public, is written to
// signing.sha256 so every later build can be checked against it.
//
// Android installs an update only when it is signed with the same key as the app already on
// the phone. A lost key means everyone has to remove the app and pair again, so keep a copy
// of the key file and of keystore.properties somewhere safe.
//
// Usage: npm run keystore -w @warsha/android [-- <folder for the key file>]
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const folder = resolve(process.argv[2] ?? join(homedir(), '.warsha-release'));
const store = join(folder, 'android.jks');
const properties = join(root, 'keystore.properties');
const alias = 'warsha';

function stop(message) {
  console.error(message);
  process.exit(1);
}

// Never replace a key: the one in use is the only one that can sign an update.
if (existsSync(store)) stop(`A key is already at ${store}. Nothing was changed.`);
if (existsSync(properties)) stop(`${properties} already names a key. Nothing was changed.`);
if (existsSync(join(root, 'signing.sha256'))) {
  stop('signing.sha256 says a release key was already made. Bring that key back instead of making a new one:\nan app signed with another key cannot update the one on a phone.');
}

mkdirSync(folder, { recursive: true, mode: 0o700 });
const password = randomBytes(24).toString('base64url');
// The password goes to keytool through the environment, so it is in no command line.
const env = { ...process.env, WARSHA_NEW_KEY_PASSWORD: password };

const made = spawnSync('keytool', [
  '-genkeypair', '-keystore', store, '-storetype', 'PKCS12', '-alias', alias,
  '-keyalg', 'RSA', '-keysize', '4096', '-validity', '10950', '-dname', 'CN=Warsha',
  '-storepass:env', 'WARSHA_NEW_KEY_PASSWORD',
], { env, stdio: ['ignore', 'ignore', 'inherit'] });
if (made.error) stop('keytool was not found. It comes with Java (a JDK); install one and run this again.');
if (made.status !== 0) stop('keytool could not make the key.');
chmodSync(store, 0o600);

const escaped = (value) => value.replaceAll('\\', '\\\\');
writeFileSync(
  properties,
  `storeFile=${escaped(store)}\nstorePassword=${password}\nkeyAlias=${alias}\nkeyPassword=${password}\n`,
  { mode: 0o600 },
);

const listed = spawnSync('keytool', ['-list', '-v', '-keystore', store, '-alias', alias, '-storepass:env', 'WARSHA_NEW_KEY_PASSWORD'], { env, encoding: 'utf8' });
const found = /SHA-?256:\s*([0-9A-F:]{95})/i.exec(listed.stdout ?? '');
if (!found) stop('The key was made, but its fingerprint could not be read.');
const fingerprint = found[1].replaceAll(':', '').toLowerCase();
writeFileSync(join(root, 'signing.sha256'), `${fingerprint}\n`);

console.log(`The release key is at ${store}.`);
console.log(`Its password is in ${properties}, which Git ignores.`);
console.log(`Fingerprint (SHA-256), written to signing.sha256 to commit:\n  ${fingerprint}`);
console.log('Keep a copy of both files somewhere safe. Without them no update can be installed over the app.');
