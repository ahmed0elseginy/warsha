import type { EngineInfo, EnginesState } from '@warsha/contracts';
import { claudeAdapter } from './claude.js';
import { codexAdapter } from './codex.js';
import { demoAdapter } from './demo.js';
import { openCodeAdapter } from './opencode.js';
import { detectSandbox, type SandboxInfo } from '../sandbox.js';
import type { EngineAdapter } from './types.js';

export function defaultEngines(): EngineAdapter[] {
  return [claudeAdapter(), codexAdapter(), openCodeAdapter(), demoAdapter()];
}

/** The engines this node knows, and what was found of each on this machine. */
export class EngineRegistry {
  private readonly adapters = new Map<string, EngineAdapter>();
  private info: EngineInfo[] = [];
  private readonly listeners = new Set<(state: EnginesState) => void>();
  private sandboxInfo: SandboxInfo = { available: false, tool: null, note: 'Looking for a sandbox on this machine.' };

  /** `sandbox` replaces the check of this machine, for tests. */
  constructor(
    adapters: EngineAdapter[] = defaultEngines(),
    private readonly findSandbox: () => Promise<SandboxInfo> = detectSandbox,
  ) {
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
    return { engines: this.info, sandbox: this.sandboxInfo };
  }

  onChange(listener: (state: EnginesState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** False until the first look at this machine has finished. No turn starts before then. */
  detected = false;

  get sandbox(): SandboxInfo {
    return this.sandboxInfo;
  }

  /** Looks for every engine and for a sandbox. Called at start; safe to call again. */
  async detect(): Promise<void> {
    this.sandboxInfo = await this.findSandbox();
    this.info = await Promise.all(
      [...this.adapters.values()].map(async (a) => {
        const found = await a.detect();
        return { id: a.id, name: a.name, capabilities: a.capabilities, ...found };
      }),
    );
    this.detected = true;
    for (const listener of this.listeners) listener(this.snapshot());
  }
}
