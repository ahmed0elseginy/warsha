import { fileURLToPath } from 'node:url';
import { ThreadItem, TurnOutcome, Usage } from '@warsha/contracts';
import { z } from 'zod';
import { runLineProcess } from './process.js';
import type { EngineAdapter } from './types.js';

const script = fileURLToPath(new URL('./demoScript.js', import.meta.url));

const Line = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session'), ref: z.string() }),
  z.object({ type: z.literal('item'), item: ThreadItem }),
  z.object({ type: z.literal('typing'), add: z.string() }),
  z.object({ type: z.literal('result'), outcome: TurnOutcome, error: z.string().nullable(), usage: Usage.nullable() }),
]);

/** The scripted engine. `fast` removes its pauses, for tests. */
export function demoAdapter(options: { fast?: boolean; script?: string } = {}): EngineAdapter {
  return {
    id: 'demo',
    name: 'Demo (scripted, no AI)',
    capabilities: { resume: true, usage: true, permissionRequests: false, sandbox: true, tools: true },
    statePaths: () => [],
    detect: () =>
      Promise.resolve({
        installed: true,
        version: null,
        note: 'Follows a fixed script. Use it to try the workshop without an AI engine.',
      }),
    startTurn(turn) {
      return runLineProcess({
        command: process.execPath,
        args: [options.script ?? script],
        cwd: turn.cwd,
        env: {
          // Inside the desktop app, the Node.js that runs the node is Electron's own.
          ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
          WARSHA_DEMO_FAST: options.fast ? '1' : '0',
          WARSHA_DEMO_ROLE: turn.context.role,
          WARSHA_DEMO_TASK: turn.context.taskKey ?? '',
          WARSHA_DEMO_STAGE: turn.context.stageKey ?? '',
          WARSHA_DEMO_RESUME: turn.resumeRef ?? '',
          WARSHA_TOOL_URL: turn.tools?.url ?? '',
          WARSHA_AGENT_TOKEN: turn.tools?.token ?? '',
        },
        stdin: turn.prompt,
        sandbox: turn.sandbox,
        onLine(raw, emit) {
          const line = Line.parse(raw);
          if (line.type === 'result') return { outcome: line.outcome, error: line.error, usage: line.usage };
          emit(line);
        },
      });
    },
  };
}
