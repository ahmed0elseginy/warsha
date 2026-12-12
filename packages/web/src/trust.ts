import { useSyncExternalStore } from 'react';

/**
 * Whether this browser trusts the node's certificate. A phone can tap past the browser's
 * warning and still use the page, but the browser then refuses the service worker, so the
 * app cannot be installed or send notices. That refusal is the only sign the page gets.
 */
let untrusted = false;
const listeners = new Set<() => void>();

export function markUntrusted(): void {
  untrusted = true;
  for (const listener of listeners) listener();
}

export function useUntrusted(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => untrusted,
  );
}

/** The node's setup page, on the same address: plain HTTP on the same port. */
export const setupUrl = (): string => `http://${location.host}/setup`;
