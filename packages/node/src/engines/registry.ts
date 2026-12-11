import type { EngineInfo, EnginesState } from '@warsha/contracts';
import { claudeAdapter } from './claude.js';
import { codexAdapter } from './codex.js';
import { demoAdapter } from './demo.js';
import type { EngineAdapter } from './types.js';

export function defaultEngines(): EngineAdapter[] {
  return [claudeAdapter(), codexAdapter(), demoAdapter()];
}

/** The engines this node knows, and what was found of each on this machine. */
export class EngineRegistry {
  private readonly adapters = new Map<string, EngineAdapter>();
  private info: EngineInfo[] = [];
  private readonly listeners = new Set<(state: EnginesState) => void>();

  constructor(adapters: EngineAdapter[] = defaultEngines()) {
    for (const adapter of adapters) this.adapters.set(adapter.id, adapter);
    this.info = adapters.map((a) => ({
      id: a.id,
      name: a.name,
      installed: false,
      version: null,
      note: 'Looking for it on this machine.',
      capabilities: a.capabilities,
    }));
  }

  get(id: string): EngineAdapter | undefined {
    return this.adapters.get(id);
  }

  infoOf(id: string): EngineInfo | undefined {
    return this.info.find((e) => e.id === id);
  }

  snapshot(): EnginesState {
    return { engines: this.info };
  }

  onChange(listener: (state: EnginesState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Looks for every engine. Called at start; safe to call again. */
  async detect(): Promise<void> {
    this.info = await Promise.all(
      [...this.adapters.values()].map(async (a) => {
        const found = await a.detect();
        return { id: a.id, name: a.name, capabilities: a.capabilities, ...found };
      }),
    );
    for (const listener of this.listeners) listener(this.snapshot());
  }
}
