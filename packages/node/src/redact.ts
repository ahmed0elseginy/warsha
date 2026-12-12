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
  // A bearer token in a header.
  /(?<=\bbearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi,
];

// The patterns below start only where a run of their characters starts, and nothing in them
// is capped: each run is scanned once, so long input costs linear time, and a long secret is
// removed whole instead of in part or not at all.

/** Credentials inside an address: scheme://user:password@host, found by its `://`. */
const ADDRESS = /(:\/\/[^\s:/@]+:)([^\s@/]+)@/g;

/** `name: value` or `name="value"`; whether the name says secret is decided after. */
const PAIR = /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)([ \t]*[:=][ \t]*)(?:(["'])([^"'\n]+)\3?|([^\s"',;]+))/g;
const SECRET_NAME = /password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret/i;

/**
 * Removes the values of pairs whose name says secret. A pair whose name does not is passed
 * over only up to its value, and the search goes on inside that value, so `URL=x?token=…`
 * and `env: API_KEY=…` lose their secrets too. Every step moves forward, so this is linear.
 */
function redactPairs(text: string): string {
  let out = '';
  let copied = 0;
  PAIR.lastIndex = 0;
  for (let match = PAIR.exec(text); match !== null; match = PAIR.exec(text)) {
    const [all, name = '', sep = '', quote, quoted, bare] = match;
    const value = quoted ?? bare ?? '';
    if (!SECRET_NAME.test(name) || value.length < 6 || value.startsWith(REMOVED)) {
      // Look again from where the value starts.
      PAIR.lastIndex = match.index + name.length + sep.length + (quote ? 1 : 0);
      continue;
    }
    // An unclosed quote runs to the end of the line, and all of it goes.
    const close = quote && all.length > name.length + sep.length + 1 + value.length ? quote : '';
    out += text.slice(copied, match.index) + `${name}${sep}${quote ?? ''}${REMOVED}${close}`;
    copied = match.index + all.length;
  }
  return out + text.slice(copied);
}

export function redactSecrets(text: string): string {
  let out = text;
  for (const pattern of PATTERNS) out = out.replace(pattern, REMOVED);
  out = out.replace(ADDRESS, (_all, head: string) => `${head}${REMOVED}@`);
  return redactPairs(out);
}
