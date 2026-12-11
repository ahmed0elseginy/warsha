import { z } from 'zod';

/** What a paired client may do. Enforced in the node (plan 3.6). */
export const ClientScope = z.enum(['view', 'answer', 'operate']);
export type ClientScope = z.infer<typeof ClientScope>;

const rank: Record<ClientScope, number> = { view: 0, answer: 1, operate: 2 };

/** True when a client holding `held` may do something that needs `needed`. */
export function scopeAllows(held: ClientScope, needed: ClientScope): boolean {
  return rank[held] >= rank[needed];
}
