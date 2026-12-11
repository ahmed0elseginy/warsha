import type { HealthState, ServiceHealth } from '@warsha/contracts';

export type HealthStatus =
  | { state: 'ok' }
  | { state: 'degraded'; reason: string }
  | { state: 'off'; reason: string };

/**
 * Every background service reports here (plan 3.7), so a part that stopped working is
 * shown instead of being silently dead.
 */
export class HealthRegistry {
  private readonly services = new Map<string, ServiceHealth>();
  private readonly listeners = new Set<(state: HealthState) => void>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  report(service: string, status: HealthStatus): void {
    const reason = status.state === 'ok' ? null : status.reason;
    const previous = this.services.get(service);
    if (previous && previous.state === status.state && previous.reason === reason) return;
    this.services.set(service, { service, state: status.state, reason, since: this.now().toISOString() });
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(snapshot);
  }

  snapshot(): HealthState {
    return { services: [...this.services.values()].sort((a, b) => a.service.localeCompare(b.service)) };
  }

  onChange(listener: (state: HealthState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
