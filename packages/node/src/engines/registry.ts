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

  /** The key or token the owner saved for an engine. The node sets this to read its sealed store. */
  savedSignIn: (engineId: string) => string | null = () => null;

  /** Looks for every engine and for a sandbox. Called at start; safe to call again. */
  async detect(): Promise<void> {
    this.sandboxInfo = await this.findSandbox();
    this.info = await Promise.all(
      [...this.adapters.values()].map(async (a) => {
        const found = await a.detect();
        const info: EngineInfo = { id: a.id, name: a.name, capabilities: a.capabilities, ...found, ...(a.efforts ? { efforts: a.efforts } : {}) };
        return found.installed ? { ...info, ...(await this.signInOf(a)), ...(await this.modelsOf(a)) } : info;
      }),
    );
    this.detected = true;
    this.changed();
  }

  /** Looks again at one engine's sign-in only. Resolves with the new state. */
  async checkSignIn(id: string): Promise<EngineInfo['signIn']> {
    const adapter = this.adapters.get(id);
    const index = this.info.findIndex((e) => e.id === id);
    if (!adapter || index === -1 || !this.info[index]!.installed) return undefined;
    const { signIn } = await this.signInOf(adapter);
    const current = this.info.findIndex((e) => e.id === id);
    if (current !== -1 && JSON.stringify(this.info[current]!.signIn) !== JSON.stringify(signIn)) {
      // A new sign-in can bring a provider's models with it.
      const models = await this.modelsOf(adapter);
      const now = this.info.findIndex((e) => e.id === id);
      if (now !== -1) {
        this.info = this.info.map((e, i) => (i === now ? { ...e, signIn, ...models } : e));
        this.changed();
      }
    }
    return signIn;
  }

  private async modelsOf(adapter: EngineAdapter): Promise<Pick<EngineInfo, 'models'>> {
    return adapter.models ? { models: await adapter.models() } : {};
  }

  private async signInOf(adapter: EngineAdapter): Promise<Pick<EngineInfo, 'signIn'>> {
    if (!adapter.signIn) return {};
    const saved = adapter.signIn.kindOf ? this.savedSignIn(adapter.id) : null;
    const kind = saved ? (adapter.signIn.kindOf?.(saved) ?? null) : null;
    const status = await adapter.signIn.status(kind ? saved : null);
    return { signIn: { ...status, saved: kind, command: adapter.signIn.login.join(' '), keys: adapter.signIn.kindOf !== undefined } };
  }

  private changed(): void {
    for (const listener of this.listeners) listener(this.snapshot());
  }
}
