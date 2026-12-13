import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where the node keeps its databases and config when no folder is given. */
export function defaultDataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.WARSHA_HOME) return env.WARSHA_HOME;
  if (platform === 'win32') return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Warsha');
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Warsha');
  return join(env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'warsha');
}

export const files = {
  config: (dataDir: string) => join(dataDir, 'config.json'),
  nodeDb: (dataDir: string) => join(dataDir, 'node.db'),
  projectsDir: (dataDir: string) => join(dataDir, 'projects'),
  projectDb: (dataDir: string, projectId: string) => join(dataDir, 'projects', `${projectId}.db`),
  localClient: (dataDir: string) => join(dataDir, 'local-client.json'),
  /** Agents' browser profiles, deleted when each browser closes. */
  browsersDir: (dataDir: string) => join(dataDir, 'browsers'),
  lock: (dataDir: string) => join(dataDir, 'node.lock'),
  /** The secret this start of the node proves itself with to the owner's other programs. */
  localProof: (dataDir: string) => join(dataDir, 'local-proof.key'),
  /** Sealed values (stage 11), apart from the event log, and the key that opens them. */
  sealedDb: (dataDir: string) => join(dataDir, 'sealed.db'),
  storeKey: (dataDir: string) => join(dataDir, 'keys', 'store.key'),
  /** Each task's own copy of its project. */
  worktreesDir: (dataDir: string) => join(dataDir, 'worktrees'),
};
