import type { CommandInput, CommandResult, CommandType, ProjectState, ClientScope } from '@warsha/contracts';
import type { WarshaState } from '@warsha/client-runtime';
import { createContext, useCallback, useContext } from 'react';
import { useStore } from 'zustand';
import type { Session } from './session.js';
import { useToasts } from './toast.js';

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('No session');
  return session;
}

/** Reads from the state the node keeps for this client. Select a stored value, not a new object. */
export function useWarsha<T>(selector: (state: WarshaState) => T): T {
  return useStore(useSession().warsha.store, selector);
}

export const ProjectContext = createContext<{ id: string; name: string; state: ProjectState } | null>(null);

export function useProject(): { id: string; name: string; state: ProjectState } {
  const project = useContext(ProjectContext);
  if (!project) throw new Error('No project');
  return project;
}

const RANK: Record<ClientScope, number> = { view: 0, answer: 1, operate: 2 };

/** What this browser was allowed to do when it was paired. */
export function useScope(): { canAnswer: boolean; canOperate: boolean } {
  const { identity } = useSession();
  const scope = useWarsha((s) => s.node?.clients.find((c) => c.id === identity.clientId)?.scope ?? 'view');
  return { canAnswer: RANK[scope] >= 1, canOperate: RANK[scope] >= 2 };
}

/**
 * Sends a command to the node. A refusal is shown to the person and returned as null, so
 * a screen never has to guess whether something happened.
 */
export function useRun(): <K extends CommandType>(command: CommandInput<K>) => Promise<CommandResult<K> | null> {
  const { client } = useSession();
  const push = useToasts((s) => s.push);
  return useCallback(
    async <K extends CommandType>(command: CommandInput<K>) => {
      try {
        return await client.command(command);
      } catch (error) {
        push(error instanceof Error ? error.message : String(error));
        return null;
      }
    },
    [client, push],
  );
}
