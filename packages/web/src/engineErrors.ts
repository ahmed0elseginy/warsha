/** What went wrong in an engine, in kinds the owner can act on. Anything else is shown as it came. */
export type ProblemKind = 'signin' | 'limit' | 'network' | 'missing' | 'busy';

const PATTERNS: [ProblemKind, RegExp][] = [
  ['signin', /login expired|run \/login|please (run )?\/?login|not logged in|log ?in required|invalid (x-)?api[ -]key|authentication[_ ](error|failed)|oauth token (has )?expired|unauthori[sz]ed|\b401\b|not authenticated|sign in again/i],
  ['limit', /usage limit|rate[ _-]?limit|limit reached|quota|credit balance|\b429\b|too many requests/i],
  ['busy', /overloaded|\b529\b|\b503\b|service unavailable/i],
  ['network', /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|getaddrinfo|fetch failed|network error|socket hang up|unable to connect/i],
  ['missing', /is not installed on this machine|was not found on this machine|\bENOENT\b|command not found|is not recognized as an internal or external command/i],
];

export function problemOf(text: string | null | undefined): ProblemKind | null {
  if (!text) return null;
  return PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

/**
 * A line that is nothing but an engine's own error, such as Claude Code's "Login expired". Older
 * threads kept these as replies; they are shown as a short error line instead.
 */
export const isErrorLine = (text: string): boolean => text.length <= 300 && problemOf(text) !== null && !text.includes('\n\n');
