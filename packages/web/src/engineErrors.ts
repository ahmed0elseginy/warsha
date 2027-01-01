/** What went wrong in an engine, in kinds the owner can act on. Anything else is shown as it came. */
export type ProblemKind = 'signin' | 'limit' | 'network' | 'missing' | 'busy';

const PATTERNS: [ProblemKind, RegExp][] = [
  ['signin', /login expired|run \/login|please (run )?\/?login|not logged in|log ?in required|invalid (x-)?api[ -]key|authentication[_ ](error|failed)|oauth token (has )?expired|unauthori[sz]ed|\b401\b|not authenticated|sign in again/i],
  ['limit', /usage (limit|exceeded)|rate[ _-]?limit|limit reached|quota|credit balance|\b429\b|too many requests/i],
  ['busy', /overloaded|\b529\b|\b503\b|service unavailable/i],
  ['network', /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|getaddrinfo|fetch failed|network error|socket hang up|unable to connect/i],
  ['missing', /is not installed on this machine|was not found on this machine|\bENOENT\b|command not found|is not recognized as an internal or external command/i],
];

export function problemOf(text: string | null | undefined): ProblemKind | null {
  if (!text) return null;
  return PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

/** How Claude Code's own error lines begin. An agent's reply about rate limits or a 401 does not begin like this. */
const ENGINE_SAYS = /^(API Error\b|Login expired|Invalid API key|Not logged in|Please run \/login|OAuth token (has )?expired|Credit balance is too low|Claude (AI )?usage limit reached|You['’]ve hit your (usage |session |weekly )?limit)/i;

/**
 * A line that is nothing but an engine's own error, such as Claude Code's "Login expired". Older
 * threads kept these as replies; they are shown as a short error line instead. A reply counts only
 * when it begins as the engine's errors do: an agent may well write about a rate limit or a 401.
 */
export const isErrorLine = (text: string, kind: 'text' | 'notice' = 'notice'): boolean =>
  text.length <= 300 && !text.includes('\n\n') && (kind === 'text' ? ENGINE_SAYS.test(text.trim()) : problemOf(text) !== null);
