/**
 * Takes secrets out of text before it is kept as a note (plan 3.9). A note is read by every
 * agent of the project and exported as markdown, so a key pasted into one would leak far.
 * It errs towards removing: a lost word is cheap, a leaked key is not.
 */

export const REMOVED = '[secret removed]';

const PATTERNS: RegExp[] = [
  // A private key block, whatever its kind.
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  // Keys with a known prefix.
  /\b(?:sk|pk|rk)-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}/g,
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{40,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  // A JSON web token.
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  // Credentials inside an address: scheme://user:password@host
  /(?<=[a-z][a-z0-9+.-]{0,20}:\/\/[^\s:/@]{1,100}:)[^\s@/]{1,200}(?=@)/gi,
  // A bearer token in a header.
  /(?<=\bbearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi,
];

/** A name that says its value is a secret, then that value, quoted or bare. */
// Bounded on both sides, so a long run of name-like characters costs linear time, not quadratic.
const NAME = String.raw`([A-Za-z0-9_.-]{0,40}?(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)[A-Za-z0-9_.-]{0,40})(\s{0,4}[:=]\s{0,4})`;
const QUOTED = new RegExp(`${NAME}(["'])(?!\\[secret removed\\])([^"'\\n]{6,200}?)\\3`, 'gi');
const BARE = new RegExp(`${NAME}(?!["'\\[])([^\\s"',;]{6,200})`, 'gi');

export function redactSecrets(text: string): string {
  let out = text;
  for (const pattern of PATTERNS) out = out.replace(pattern, REMOVED);
  out = out.replace(QUOTED, (_all, name: string, sep: string, quote: string) => `${name}${sep}${quote}${REMOVED}${quote}`);
  out = out.replace(BARE, (_all, name: string, sep: string) => `${name}${sep}${REMOVED}`);
  return out;
}
