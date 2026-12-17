import type { CommandInput, CommandResult, CommandType, ProjectState, ClientScope } from '@warsha/contracts';
import type { WarshaState } from '@warsha/client-runtime';
import { createContext, useCallback, useContext } from 'react';
import { useTranslation } from 'react-i18next';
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

/**
 * What this browser may do. A teammate's browser has their role, in their projects only;
 * `isOwner` is false for them, and the node-wide settings are the owner's alone.
 */
export function useScope(): { canAnswer: boolean; canOperate: boolean; isOwner: boolean } {
  const { identity } = useSession();
  const scope = useWarsha((s) => s.node?.clients.find((c) => c.id === identity.clientId)?.scope ?? 'view');
  const isOwner = useWarsha((s) => (s.node ? s.node.you.personId === null : true));
  return { canAnswer: RANK[scope] >= 1, canOperate: RANK[scope] >= 2, isOwner };
}

/**
 * Who a person id names, for messages and decisions: the owner is null. Returns `you` for
 * this browser's own person.
 */
export function usePersonName(): (personId: string | null | undefined) => { name: string; you: boolean } {
  const people = useWarsha((s) => s.node?.people);
  const me = useWarsha((s) => s.node?.you.personId ?? null);
  return useCallback(
    (personId) => {
      const id = personId ?? null;
      const you = id === me;
      if (id === null) return { name: '', you };
      return { name: people?.find((p) => p.id === id)?.name ?? '?', you };
    },
    [people, me],
  );
}

/** How a person is named on screen: "You" for this browser's person, "Owner" for the owner. */
export function useWho(): (personId: string | null | undefined) => string {
  const { t } = useTranslation();
  const person = usePersonName();
  return useCallback(
    (personId) => {
      const p = person(personId);
      return p.you ? t('people.you') : p.name || t('people.owner');
    },
    [person, t],
  );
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
