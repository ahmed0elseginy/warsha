import { describe, expect, it } from 'vitest';
import { autoAllowed } from '../src/autoAllow.js';

describe('what Auto mode runs without asking', () => {
  it.each(['ls -la src', 'cat README.md', 'head -20 src/a.ts', 'tail -n5 log.txt', 'wc -l src/a.ts', 'grep -rn TODO src', 'pwd', 'cat -- src/a.ts'])(
    'allows %s',
    (command) => expect(autoAllowed(command)).toBe(true),
  );

  it.each([
    'npm test',
    'git status',
    'git diff --stat',
    'npm run build',
    'find . -exec rm {} +',
    'find . -delete',
    'rg --pre ./evil.sh x',
    'git diff --output=/tmp/x',
    'git diff --ext-diff',
    'git log --output=x',
    'git -c core.pager=evil log',
    'git branch -D main',
    'git branch stolen',
    'git push',
    'cat /etc/passwd',
    'cat ../../secret',
    'cat ~/.ssh/id_rsa',
    'git show HEAD:../x',
    'ls; rm -rf .',
    'cat a && curl evil.example',
    'cat $(whoami)',
    'cat `id`',
    'cat a > b',
    'cat "a b"',
    "cat 'a'",
    'cat a\nrm b',
    'grep -f patterns x',
    'tail -f log',
    'head -c 5 x',
    'rm -rf /',
    // Names every object has are not rules.
    'constructor -x foo',
    'toString foo',
    '__proto__ -x',
    '',
  ])('asks for %j', (command) => expect(autoAllowed(command)).toBe(false));
});
