/**
 * What an agent in Auto mode may run without asking a person. Deliberately small: a
 * handful of read-only commands, each with a short list of flags, on paths inside the
 * folder the agent works in. Everything else asks.
 *
 * Scripts of a package manager are not here, because the agent can change what they run.
 * Neither are `find` and `rg`, which can start other programs through their flags, nor
 * `git`: the agent can edit the files that tell Git which repository and settings to use,
 * and those settings can name programs to run.
 */

/** No quotes, no shell syntax, no escapes: such a command is split on spaces and nothing else. */
const PLAIN = /^[A-Za-z0-9 _./:=@,+%^~-]+$/;

const flags = (pattern: RegExp) => (arg: string) => pattern.test(arg);

const RULES: Record<string, (flag: string) => boolean> = {
  pwd: () => false,
  ls: flags(/^-[alhRt1]+$/),
  cat: () => false,
  head: flags(/^-(n\d+|\d+)$/),
  tail: flags(/^-(n\d+|\d+)$/),
  wc: flags(/^-[lwc]+$/),
  grep: flags(/^-[inrlcEFwvH]+$/),
};

/** A path that cannot point outside the working folder. */
function staysInside(arg: string): boolean {
  if (arg.startsWith('/') || arg.startsWith('~') || /^[A-Za-z]:/.test(arg)) return false;
  return !arg.split('/').includes('..');
}

export function autoAllowed(command: string): boolean {
  const text = command.trim();
  if (!PLAIN.test(text)) return false;
  const [program = '', ...rest] = text.split(/ +/);
  // Only the programs listed: `constructor` and the like are on every object, and are not rules.
  if (!Object.hasOwn(RULES, program)) return false;
  const rule = RULES[program];
  if (!rule) return false;

  let onlyPaths = false;
  for (const arg of rest) {
    if (!onlyPaths && arg === '--') {
      onlyPaths = true;
    } else if (!onlyPaths && arg.startsWith('-')) {
      if (!rule(arg)) return false;
    } else if (!staysInside(arg)) {
      return false;
    }
  }
  return true;
}
