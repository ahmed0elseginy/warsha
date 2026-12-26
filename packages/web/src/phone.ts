/**
 * The Android app's line to the page. The app adds it only on the computer's own address,
 * only in the main frame (never in a preview), so its presence means "inside the app".
 */
interface PhoneBridge {
  postMessage(data: string): void;
  onmessage: ((event: { data: string }) => void) | null;
}

declare global {
  interface Window {
    WarshaPhone?: PhoneBridge;
  }
}

export function inPhoneApp(): boolean {
  return typeof window.WarshaPhone !== 'undefined';
}

const waiting = new Map<string, (result: unknown) => void>();
let next = 0;

/** Asks the app for something and resolves with its answer. Only inside the app. */
export function askPhone<T>(method: string, ...args: unknown[]): Promise<T> {
  const bridge = window.WarshaPhone;
  if (!bridge) return Promise.reject(new Error('Not inside the Android app'));
  bridge.onmessage ??= (event) => {
    let message: { id: string; result: unknown };
    try {
      message = JSON.parse(event.data) as { id: string; result: unknown };
    } catch {
      return;
    }
    const done = waiting.get(message.id);
    waiting.delete(message.id);
    done?.(message.result);
  };
  return new Promise<T>((resolve, reject) => {
    const id = String(++next);
    // An app that never answers must not leave a switch turning for good.
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error('The app did not answer.'));
    }, 15_000);
    waiting.set(id, (result) => {
      clearTimeout(timer);
      resolve(result as T);
    });
    bridge.postMessage(JSON.stringify({ id, method, args }));
  });
}
