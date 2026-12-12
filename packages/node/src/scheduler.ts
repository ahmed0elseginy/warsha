import type { HealthRegistry } from './health.js';

/**
 * Plan 3.7: one scheduler for all timed work. It ticks on a short interval and asks each job
 * what is due at the time it reads, instead of arming one timer per due time: timers do not
 * fire reliably across system sleep, and a clock read after waking does. A gap much longer
 * than the interval means the computer slept; the jobs see that as times that passed late.
 */
export class Scheduler {
  private readonly jobs = new Map<string, (now: Date) => void>();
  private timer: NodeJS.Timeout | null = null;
  private lastTick: number | null = null;

  constructor(
    private readonly health: HealthRegistry,
    private readonly now: () => Date,
    private readonly log: (message: string) => void,
    private readonly intervalMs = 20_000,
  ) {}

  add(name: string, job: (now: Date) => void): void {
    this.jobs.set(name, job);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.intervalMs);
    this.timer.unref();
    // Times that passed while the node was not running are due now, not in one interval.
    setImmediate(() => this.tick());
  }

  /** Runs every job once at the current time. Public so tests can drive it. */
  tick(at: Date = this.now()): void {
    if (this.lastTick !== null && at.getTime() - this.lastTick > this.intervalMs * 3) {
      this.log(`The scheduler woke after ${Math.round((at.getTime() - this.lastTick) / 1000)} s: the computer probably slept.`);
    }
    this.lastTick = at.getTime();
    const failures: string[] = [];
    for (const [name, job] of this.jobs) {
      try {
        job(at);
      } catch (error) {
        failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (failures.length > 0) {
      this.log(`Scheduled work failed. ${failures.join(' ')}`);
      this.health.report('scheduler', { state: 'degraded', reason: failures.join(' ') });
    } else {
      this.health.report('scheduler', { state: 'ok' });
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
