/**
 * What an agent in Auto mode may run without asking a person. Deliberately small: a
 * handful of read-only commands, each with a short list of flags, on paths inside the
 * folder the agent works in. Everything else asks.
 *
 * Scripts of a package manager are not here, because the agent can change what they run.
 * Neither are `find` and `rg`, which can start other programs through their flags.
 */

/** No quotes, no shell syntax, no escapes: such a command is split on spaces and nothing else. */
const PLAIN = /^[A-Za-z0-9 _./:=@,+%^~-]+$/;

const flags = (pattern: RegExp) => (arg: string) => pattern.test(arg);

const GIT_READ_FLAGS = flags(
  /^(--(stat|shortstat|numstat|name-only|name-status|oneline|cached|staged|no-color|graph|all|patch|decorate|format=[\w%:.-]+|pretty=[\w%:.-]+|max-count=\d+)|-(p|\d+|n\d+|U\d+))$/,
);

const RULES: Record<string, (flag: string, sub: string | null) => boolean> = {
  pwd: () => false,
  ls: flags(/^-[alhRt1]+$/),
  cat: () => false,
  head: flags(/^-(n\d+|\d+)$/),
  tail: flags(/^-(n\d+|\d+)$/),
  wc: flags(/^-[lwc]+$/),
  grep: flags(/^-[inrlcEFwvH]+$/),
  git: (flag, sub) => {
    if (sub === 'status') return /^(--short|--porcelain|--branch|-s|-sb|-b)$/.test(flag);
    if (sub === 'branch') return /^(--list|--show-current|-a|-v|-vv|-r)$/.test(flag);
    return GIT_READ_FLAGS(flag);
  },
};

const GIT_SUBCOMMANDS = new Set(['status', 'diff', 'log', 'show', 'branch']);

/** A path or a revision that cannot point outside the working folder. */
function staysInside(arg: string): boolean {
  if (arg.startsWith('/') || arg.startsWith('~') || /^[A-Za-z]:/.test(arg)) return false;
  return !arg.split(/[/:]/).includes('..');
}

export function autoAllowed(command: string): boolean {
  const text = command.trim();
  if (!PLAIN.test(text)) return false;
  const [program = '', ...rest] = text.split(/ +/);
  const rule = RULES[program];
  if (!rule) return false;

  let sub: string | null = null;
  let args = rest;
  if (program === 'git') {
    sub = rest[0] ?? '';
    if (!GIT_SUBCOMMANDS.has(sub)) return false;
    args = rest.slice(1);
    // `git branch <name>` creates a branch: only flags are let through.
    if (sub === 'branch' && args.some((arg) => !arg.startsWith('-'))) return false;
  }

  let onlyPaths = false;
  for (const arg of args) {
    if (!onlyPaths && arg === '--') {
      onlyPaths = true;
    } else if (!onlyPaths && arg.startsWith('-')) {
      if (!rule(arg, sub)) return false;
    } else if (!staysInside(arg)) {
      return false;
    }
  }
  return true;
}
