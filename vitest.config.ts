import { defineConfig } from 'vitest/config';

// Starting a process is slow on Windows, and a whole task (worktree, commits, merge, push) runs
// dozens of Git commands: on CI the push test takes 11 to 18 seconds there even when it passes.
// A test that runs out of time leaves its node holding files open, so the ones after it fail too.
const windows = process.platform === 'win32';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    testTimeout: windows ? 60_000 : 20_000,
    hookTimeout: windows ? 30_000 : 10_000,
  },
});
