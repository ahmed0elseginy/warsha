import type { EventType } from '@warsha/contracts';
import { errorMessage, type HealthRegistry } from './health.js';
import type { EventStore, Tx } from './store/eventStore.js';

/**
 * Does the side effect. It may run more than once for the same row (a crash can land
 * between the effect and the row being marked done), so it must be safe to repeat.
 * It may return a function that writes events in the same transaction that marks it done.
 */
export type EffectHandler<T extends EventType, S = null> = (
  payload: unknown,
) => Promise<((tx: Tx<T, S>) => void) | void> | ((tx: Tx<T, S>) => void) | void;

const BACKOFF_MS = [1_000, 5_000, 30_000, 120_000, 600_000];

/** Runs queued side effects after the commit, and again after a restart (plan 3.2). */
export class OutboxRunner<T extends EventType, S = null> {
  private readonly handlers = new Map<string, EffectHandler<T, S>>();
  private chain: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly store: EventStore<T, S>,
    private readonly health: HealthRegistry,
    private readonly service: string,
  ) {
    store.onEffectsQueued(() => this.kick());
    health.report(service, { state: 'ok' });
  }

  register(kind: string, handler: EffectHandler<T, S>): void {
    this.handlers.set(kind, handler);
  }

  /** Starts a drain without waiting for it. Failures are reported to health, never dropped. */
  kick(): void {
    this.chain = this.chain
      .then(() => this.drainOnce())
      .catch((error: unknown) => {
        this.health.report(this.service, { state: 'degraded', reason: errorMessage(error) });
      });
  }

  /** Resolves when every effect that is due has been tried. */
  async idle(): Promise<void> {
    this.kick();
    await this.chain;
  }

  private async drainOnce(): Promise<void> {
    if (this.stopped) return;
    for (const effect of this.store.pendingEffects()) {
      if (this.stopped) return;
      try {
        const handler = this.handlers.get(effect.kind);
        if (!handler) throw new Error(`No handler for effect "${effect.kind}"`);
        const complete = await handler(effect.payload);
        if (this.stopped) return;
        this.store.transact((tx) => {
          if (complete) complete(tx);
          tx.completeEffect(effect.id);
        });
      } catch (error) {
        const delay = BACKOFF_MS[Math.min(effect.attempts, BACKOFF_MS.length - 1)] ?? 600_000;
        const next = new Date(Date.parse(this.store.nowIso()) + delay).toISOString();
        this.store.failEffect(effect.id, errorMessage(error), next);
      }
    }
    const failing = this.store.failingEffect();
    this.health.report(
      this.service,
      failing === null
        ? { state: 'ok' }
        : { state: 'degraded', reason: `Effect "${failing.kind}" failed and will be tried again: ${failing.error}` },
    );
    this.scheduleNext();
  }

  private scheduleNext(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const next = this.store.nextEffectTime();
    if (next === null || this.stopped) return;
    const wait = Math.max(0, Date.parse(next) - Date.parse(this.store.nowIso()));
    this.timer = setTimeout(() => this.kick(), Math.min(wait, 2 ** 31 - 1));
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.chain;
  }
}
