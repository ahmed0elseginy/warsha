/**
 * What another program on this computer needs to find and reach the node, without starting
 * it: the desktop app imports this, never the node itself, so it loads no database.
 */
export { Config, DEFAULT_PORT, setConfigPort } from './config.js';
export { readLocalIdentity } from './localClient.js';
export { defaultDataDir, files } from './paths.js';
export { LOCAL_PROOF_PATH, proofMatches, readLocalProofSecret } from './localProof.js';
