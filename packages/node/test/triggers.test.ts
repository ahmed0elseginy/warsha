import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Schedule } from '@warsha/contracts';
import { latestDue, nextDue } from '@warsha/model';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { SealedStore } from '../src/sealed.js';
import { onCleanup, tempDir } from './helpers.js';
import { openWorkshop, type Workshop } from './workshop.js';

const at = (iso: string) => new Date(iso);
const sched = (fields: Partial<Schedule>): Schedule => ({ every: 'day', at: '08:00', weekday: null, date: null, timeZone: 'UTC', ...fields });
const iso = (d: Date | null) => d?.toISOString() ?? null;

function addSchedule(w: Workshop, agentId: string, schedule: Partial<Schedule>, onWake: 'run' | 'skip' = 'run') {
  return w.run({ type: 'trigger.add', payload: { projectId: w.projectId, name: 'Check packages', agentId, message: 'Check the packages for new versions.', schedule: sched(schedule), onWake } }).triggerId;
}

describe('schedules (stage 11)', () => {
  it('works out when a schedule is next due, in its time zone', () => {
    // 2026-12-11 is a Friday.
    expect(iso(nextDue(sched({ every: 'weekdays' }), at('2026-12-11T09:00:00Z')))).toBe('2026-12-14T08:00:00.000Z');
    expect(iso(nextDue(sched({ every: 'day' }), at('2026-12-11T07:59:00Z')))).toBe('2026-12-11T08:00:00.000Z');
    expect(iso(nextDue(sched({ every: 'week', weekday: 3 }), at('2026-12-11T09:00:00Z')))).toBe('2026-12-16T08:00:00.000Z');
    expect(iso(nextDue(sched({ every: 'hour', at: '00:15' }), at('2026-12-11T09:20:00Z')))).toBe('2026-12-11T10:15:00.000Z');
    expect(iso(nextDue(sched({ every: 'once', date: '2026-12-20' }), at('2026-12-11T09:00:00Z')))).toBe('2026-12-20T08:00:00.000Z');
    expect(nextDue(sched({ every: 'once', date: '2026-12-01' }), at('2026-12-11T09:00:00Z'))).toBeNull();
    // Cairo is two hours ahead in December; New York changes its clocks on 8 March 2026.
    expect(iso(nextDue(sched({ timeZone: 'Africa/Cairo' }), at('2026-12-11T09:00:00Z')))).toBe('2026-12-12T06:00:00.000Z');
    expect(iso(nextDue(sched({ timeZone: 'America/New_York' }), at('2026-03-07T20:00:00Z')))).toBe('2026-03-08T12:00:00.000Z');
    expect(iso(nextDue(sched({ timeZone: 'America/New_York' }), at('2026-03-06T20:00:00Z')))).toBe('2026-03-07T13:00:00.000Z');
  });

  it('counts the times that passed while asleep as one', () => {
    const due = latestDue(sched({ every: 'day' }), at('2026-12-01T09:00:00Z'), at('2026-12-11T09:00:00Z'));
    expect(iso(due?.at ?? null)).toBe('2026-12-11T08:00:00.000Z');
    expect(due?.missed).toBe(9);
    expect(latestDue(sched({}), at('2026-12-11T08:00:00Z'), at('2026-12-11T09:00:00Z'))).toBeNull();
  });

  it('sends the message when due, once, and records each time it fired', async () => {
    const w = await openWorkshop();
    const uqab = w.addAgent('Uqab', 'lead', null);
    const schedule = { every: 'hour' as const, at: '00:30' };
    const triggerId = addSchedule(w, uqab, schedule);
    const due = nextDue(sched(schedule), new Date())!;

    // On time: a message to the agent in its own thread, and a record.
    expect(w.runtime.fireDueTriggers(new Date(due.getTime() + 30_000))).toBe(1);
    expect(w.runtime.fireDueTriggers(new Date(due.getTime() + 40_000))).toBe(0);
    let trigger = w.state().triggers.find((t) => t.id === triggerId)!;
    expect(trigger.firings.map((f) => f.outcome)).toEqual(['ran']);
    const message = w.state().messages.find((m) => m.id === trigger.firings[0]!.messageId)!;
    expect(message.to).toEqual({ kind: 'agent', agentId: uqab });
    expect(message.body).toContain('Check the packages for new versions.');
    await w.settled();

    // Hours later, as after a sleep: it runs once, late, and says how many it passed over.
    expect(w.runtime.fireDueTriggers(new Date(due.getTime() + 5 * 3_600_000 + 5 * 60_000))).toBe(1);
    trigger = w.state().triggers.find((t) => t.id === triggerId)!;
    expect(trigger.firings.at(-1)).toMatchObject({ outcome: 'late', missed: 4 });
    expect(trigger.firings.at(-1)!.detail).toContain('4 earlier times were passed over');
    await w.settled();

    // Run now, by the owner.
    w.run({ type: 'trigger.run', payload: { projectId: w.projectId, triggerId } });
    expect(w.state().triggers.find((t) => t.id === triggerId)!.firings.at(-1)).toMatchObject({ outcome: 'ran', scheduledFor: null, detail: 'Run by you. Sent to Uqab.' });
    await w.settled();
  });

  it('skips a missed time when told to, and does not start for a stopped agent', async () => {
    const w = await openWorkshop();
    const uqab = w.addAgent('Uqab', 'lead', null);
    const skip = addSchedule(w, uqab, { every: 'day' }, 'skip');
    w.runtime.fireDueTriggers(new Date(Date.now() + 3 * 86_400_000));
    const skipped = w.state().triggers.find((t) => t.id === skip)!.firings.at(-1)!;
    expect(skipped).toMatchObject({ outcome: 'skipped', messageId: null });
    expect(skipped.detail).toContain('asleep');

    w.run({ type: 'agent.remove', payload: { projectId: w.projectId, agentId: uqab } });
    const other = w.addAgent('Naml', 'lead', null);
    const run = addSchedule(w, other, { every: 'day' });
    w.run({ type: 'agent.remove', payload: { projectId: w.projectId, agentId: other } });
    w.runtime.fireDueTriggers(new Date(Date.now() + 3 * 86_400_000));
    expect(w.state().triggers.find((t) => t.id === run)!.firings.at(-1)).toMatchObject({ outcome: 'blocked', messageId: null });
    await w.settled();
  });

  it('makes up no times that passed while paused, and checks what it is given', async () => {
    const w = await openWorkshop();
    const uqab = w.addAgent('Uqab', 'lead', null);
    const triggerId = addSchedule(w, uqab, { every: 'day' });
    w.run({ type: 'trigger.pause', payload: { projectId: w.projectId, triggerId, paused: true } });
    expect(w.runtime.fireDueTriggers(new Date(Date.now() + 3 * 86_400_000))).toBe(0);
    w.run({ type: 'trigger.pause', payload: { projectId: w.projectId, triggerId, paused: false } });
    // Resumed now: the next time is tomorrow at the latest, not the days that passed.
    expect(w.runtime.fireDueTriggers(new Date(Date.now() + 60_000))).toBe(0);

    const bad = (schedule: Partial<Schedule>) =>
      w.refuse({ type: 'trigger.add', payload: { projectId: w.projectId, name: 'x', agentId: uqab, message: 'x', schedule: sched(schedule), onWake: 'run' } });
    expect(bad({ timeZone: 'Mars/Olympus' })).toBe('bad_time_zone');
    expect(bad({ every: 'week' })).toBe('bad_schedule');
    expect(bad({ every: 'once', date: '2020-01-01' })).toBe('in_the_past');
    expect(w.refuse({ type: 'trigger.run', payload: { projectId: w.projectId, triggerId: '00000000-0000-4000-8000-000000000000' } })).toBe('trigger_not_found');

    w.run({ type: 'trigger.remove', payload: { projectId: w.projectId, triggerId } });
    expect(w.state().triggers).toHaveLength(0);
    await w.settled();
  });

  it('keeps schedules and their records across a restart', async () => {
    const dataDir = tempDir();
    const first = await openWorkshop({ dataDir });
    const uqab = first.addAgent('Uqab', 'lead', null);
    const triggerId = addSchedule(first, uqab, { every: 'day' }, 'skip');
    first.runtime.fireDueTriggers(new Date(Date.now() + 2 * 86_400_000));
    await first.settled();
    await first.node.stop();
    const second = await openWorkshop({ dataDir, projectPath: first.projectPath });
    const trigger = second.state().triggers.find((t) => t.id === triggerId)!;
    expect(trigger.firings).toHaveLength(1);
    // The same due time does not fire again after the restart.
    expect(second.runtime.fireDueTriggers(new Date(Date.now() + 2 * 86_400_000))).toBe(0);
  });
});

describe('sealed store (stage 11)', () => {
  function open(dir: string) {
    const store = new SealedStore(join(dir, 'sealed.db'), join(dir, 'keys', 'store.key'));
    onCleanup(() => store.close());
    return store;
  }

  it('opens a value only for the use it was sealed for, and never shows it in its list', () => {
    const dir = tempDir();
    const store = open(dir);
    store.set('service:github', 'https://api.github.com', 'ghp_secret_value');
    expect(store.open('service:github', 'https://api.github.com')).toBe('ghp_secret_value');
    expect(store.open('service:github', 'https://evil.example')).toBeNull();
    expect(store.has('service:github')).toBe(true);
    expect(JSON.stringify(store.list())).not.toContain('ghp_secret_value');
    // On disk, the value is not there in plain text.
    expect(readFileSync(join(dir, 'sealed.db')).includes('ghp_secret_value')).toBe(false);
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'keys', 'store.key')).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, 'keys')).mode & 0o777).toBe(0o700);
    }
  });

  it('refuses a row whose use was changed behind its back, or copied to another name', () => {
    const dir = tempDir();
    const store = open(dir);
    store.set('service:github', 'https://api.github.com', 'ghp_secret_value');
    store.set('service:linear', 'https://api.linear.app', 'lin_api_other');
    const raw = new Database(join(dir, 'sealed.db'));
    raw.prepare("UPDATE sealed SET use = 'https://evil.example' WHERE ref = 'service:github'").run();
    raw.prepare("UPDATE sealed SET nonce = (SELECT nonce FROM sealed WHERE ref = 'service:github'), box = (SELECT box FROM sealed WHERE ref = 'service:github') WHERE ref = 'service:linear'").run();
    raw.close();
    expect(store.open('service:github', 'https://evil.example')).toBeNull();
    expect(store.open('service:linear', 'https://api.linear.app')).toBeNull();
  });

  it('never makes a new key over values the old one sealed', () => {
    const dir = tempDir();
    const first = open(dir);
    first.set('service:example', 'https://api.example.com', 'token-1-secret');
    first.close();
    const keyPath = join(dir, 'keys', 'store.key');
    unlinkSync(keyPath);
    const second = open(dir);
    expect(second.state.state).toBe('lost');
    expect(existsSync(keyPath)).toBe(false);
    expect(() => second.set('service:example', 'https://api.example.com', 'x')).toThrow(/missing/);
    expect(second.has('service:example')).toBe(true);
    second.clearLost();
    expect(second.state.state).toBe('ok');
    expect(second.has('service:example')).toBe(false);
    second.set('service:example', 'https://api.example.com', 'token-new');
    expect(second.open('service:example', 'https://api.example.com')).toBe('token-new');
  });
});
