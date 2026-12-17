import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';

/** What a turn may touch. Everything not listed is read-only or hidden. */
export interface SandboxPolicy {
  /** Folders and files the engine may write: the task's folder and the engine's own state. */
  writable: string[];
  /** Folders and files the engine must not even read, on top of the built-in list. */
  hidden: string[];
  /** Folders that must stay readable even when they sit under a hidden place, such as /tmp. */
  readable: string[];
  /**
   * Folders of the node's, inside its hidden data folder, that the turn may read and never
   * write, such as the skills written for it. Bound after everything is hidden.
   */
  shown?: string[];
}

export interface SandboxInfo {
  available: boolean;
  tool: string | null;
  note: string;
}

const COVERS =
  'An agent can write only inside its task folder and its engine\'s own settings. Your keys and sign-ins (SSH, GPG, cloud and GitHub ' +
  'command-line tools, browser profiles) and the workshop\'s own data are hidden from it. The network stays open, and the rest of your files stay readable.';

/** Places in a home folder that hold keys and sign-ins. Hidden from every sandboxed agent. */
const SECRETS = [
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.password-store',
  '.config/gh', '.config/gcloud', '.config/git/credentials', '.config/op', '.config/google-chrome', '.config/chromium',
  '.config/BraveSoftware', '.config/microsoft-edge', '.mozilla', '.local/share/keyrings', '.pki', '.Xauthority', '.ICEauthority',
  '.vault-token', '.terraform.d', '.cargo/credentials', '.cargo/credentials.toml', '.config/hub', '.config/rclone', '.s3cfg',
  // The person's own Claude Code settings, hooks and history. An agent gets a folder of its own.
  '.claude', '.claude.json',
];

/** Variables that hand a program a credential or a way to another process. Removed inside the sandbox. */
const SECRET_ENV = /^(SSH_AUTH_SOCK|SSH_AGENT_PID|GPG_AGENT_INFO|DBUS_.*|AWS_.*|AZURE_.*|GOOGLE_.*|KUBECONFIG|DOCKER_.*|XAUTHORITY|WAYLAND_DISPLAY|DISPLAY|VAULT_.*)$/;
/** Anything named like a secret goes too, except the engine's own sign-in. */
const SECRET_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|_KEY$|_AUTH$)/i;
const ENGINE_ENV = /^(ANTHROPIC_|CLAUDE_)/;

function run(command: string, args: string[]): Promise<{ ok: boolean; output: string }> {
  return new Promise((done) => {
    execFile(command, args, { timeout: 10_000, windowsHide: true }, (error, stdout, stderr) => {
      done({ ok: !error, output: `${stdout}${stderr}`.trim() });
    });
  });
}

/**
 * Finds out whether this machine can confine a process. It runs the tool once for real,
 * because having the program is not enough: the system may forbid what it needs.
 */
export async function detectSandbox(command = 'bwrap'): Promise<SandboxInfo> {
  if (process.platform !== 'linux') {
    return { available: false, tool: null, note: 'A sandbox is built for Linux only so far. On this system agents run as you, with no confinement.' };
  }
  const tried = await run(command, ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-pid', '--die-with-parent', 'true']);
  if (tried.ok) return { available: true, tool: 'bubblewrap', note: COVERS };
  const missing = /ENOENT|not found/i.test(tried.output) || tried.output === '';
  return {
    available: false,
    tool: null,
    note: missing
      ? 'Bubblewrap (the "bwrap" program) is not installed, so agents run as you, with no confinement. Install the "bubblewrap" package and restart the node.'
      : `Bubblewrap is installed but this system does not let it run, so agents run as you, with no confinement. It said: ${tried.output.slice(0, 300)}`,
  };
}

/**
 * The command line that runs `command` confined by Bubblewrap.
 *
 * The whole file system is mounted read-only, then the readable places, then secrets are
 * covered with empty folders, then the writable places are mounted on top. A later mount
 * wins, so a secret inside a readable folder stays covered, and only a place that is listed
 * as writable on purpose can show through a cover.
 */
export function confine(command: string, args: string[], cwd: string, policy: SandboxPolicy, bwrap = 'bwrap'): { command: string; args: string[] } {
  const home = homedir();
  const out = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp'];
  const cover = (path: string): void => {
    if (!existsSync(path)) return;
    // A folder becomes an empty folder; a file becomes an empty file.
    if (statSync(path).isDirectory()) out.push('--tmpfs', path);
    else out.push('--ro-bind', '/dev/null', path);
  };
  for (const path of policy.readable) {
    const full = resolve(path);
    if (existsSync(full)) out.push('--ro-bind', full, full);
  }
  // The session bus and the keyring live here: both are ways out of a sandbox.
  cover(`/run/user/${userInfo().uid}`);
  for (const name of SECRETS) cover(join(home, name));
  for (const path of policy.hidden) cover(resolve(path));
  for (const path of policy.shown ?? []) {
    const full = resolve(path);
    if (existsSync(full)) out.push('--ro-bind', full, full);
  }
  for (const path of policy.writable) {
    const full = resolve(path);
    if (existsSync(full)) out.push('--bind', full, full);
  }
  // No --new-session: the node starts the sandbox in a session of its own with no terminal,
  // and keeping everything in one process group is what lets a stop reach all of it.
  out.push('--unshare-pid', '--unshare-ipc', '--die-with-parent', '--chdir', resolve(cwd), '--', command, ...args);
  return { command: bwrap, args: out };
}

/** The environment for a confined process: the caller's, without credentials and bus addresses. */
export function confinedEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !SECRET_ENV.test(name) && (ENGINE_ENV.test(name) || !SECRET_NAME.test(name))),
  );
}
