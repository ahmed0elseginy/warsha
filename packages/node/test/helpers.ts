import { mkdtempSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import type { TurnOptions } from '../src/engines/types.js';

const cleanups: (() => Promise<void> | void)[] = [];

/** Runs after the current test, last registered first. */
export function onCleanup(fn: () => Promise<void> | void): void {
  cleanups.push(fn);
}

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

export function tempDir(): string {
  // The real path: on macOS the temp folder is behind a link (/var is /private/var), and the
  // node reports the resolved path of a project folder.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'warsha-test-')));
  // On Windows a program that was just stopped holds its folder a moment longer, and rmSync in
  // Node.js 22 does not wait for it. This does.
  onCleanup(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

/** A clock the test moves by hand. */
export function fakeClock(start = '2026-12-12T08:00:00.000Z') {
  let ms = Date.parse(start);
  return {
    now: () => new Date(ms),
    advance(byMs: number) {
      ms += byMs;
    },
  };
}

export async function waitFor(check: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;

/** A plain turn, for tests that only read what an adapter would send. */
export const options: TurnOptions = {
  cwd: '/work/T-1',
  prompt: 'hi',
  systemPrompt: 'You are Naml.',
  resumeRef: null,
  model: null,
  permissionMode: 'supervised',
  home: '/data/agents/p/a',
  context: { agentName: 'Naml', role: 'backend', taskKey: null, stageKey: null },
  tools: null,
  sandbox: null,
};
