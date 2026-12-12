import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { activeComputer, pair, type Computer } from '../session.js';

/**
 * Shown to a browser the node does not know yet. On a relay's address a code alone is not
 * enough: the link from the QR code also carries the computer's key, which it must prove.
 */
export function Pair({
  initialCode,
  nodeKey,
  onRelay,
  notice,
  onPaired,
}: {
  initialCode: string | null;
  nodeKey: string | null;
  onRelay: boolean;
  notice: string | null;
  onPaired: (computer: Computer) => void;
}) {
  const remote = location.protocol === 'https:' || onRelay;
  const { t } = useTranslation();
  const [code, setCode] = useState(initialCode ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(notice);
  const tried = useRef(false);
  const submit = async (value: string) => {
    if (busy || !value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      onPaired(await pair(value, nodeKey));
    } catch (failure) {
      // The same link opened twice: the other tab used the code and paired this browser.
      const existing = activeComputer(onRelay);
      if (existing) {
        onPaired(existing);
        return;
      }
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  };
  useEffect(() => {
    // Another tab of this browser paired: carry on with that pairing here too.
    const seen = () => {
      const existing = activeComputer(onRelay);
      if (existing) onPaired(existing);
    };
    window.addEventListener('storage', seen);
    return () => window.removeEventListener('storage', seen);
  }, [onPaired, onRelay]);
  useEffect(() => {
    // A link from `warsha open` carries the code, so the person does not type it.
    if (initialCode && !tried.current) {
      tried.current = true;
      void submit(initialCode);
    }
  });
  return (
    <div className="center">
      <form
        className="card raised g"
        style={{ width: 'min(100%, 440px)', gap: 16, padding: 24 }}
        onSubmit={(event) => {
          event.preventDefault();
          void submit(code);
        }}
      >
        <div className="hd" style={{ font: '600 15px/20px "Pixelify Sans", var(--f-mono)' }}>
          <span className="mark" />
          Warsha
        </div>
        <div>
          <div className="t-title">{t('pair.title')}</div>
          <div className="note" style={{ fontSize: 13, lineHeight: '20px' }}>
            {onRelay && !nodeKey ? t('pair.note_relay') : remote ? t('pair.note_remote') : t('pair.note')}
          </div>
        </div>
        {/* A phone cannot run the command; it scans the code shown under Devices instead. */}
        {remote ? null : <div className="mono codebox">warsha open</div>}
        {onRelay && !nodeKey ? null : (
        <label className="lab">
          {t('pair.code')}
          <input className="inp ltr mono" style={{ fontSize: 16, letterSpacing: '.08em' }} value={code} autoFocus autoComplete="off" spellCheck={false} placeholder="XXXX-XXXX" onChange={(event) => setCode(event.target.value)} />
        </label>
        )}
        {error ? (
          <div className="banner bad" role="alert">
            {error}
          </div>
        ) : null}
        {onRelay && !nodeKey ? null : (
        <button className="btn primary lg" disabled={busy || !code.trim()}>
          {busy ? t('pair.pairing') : t('pair.submit')}
        </button>
        )}
      </form>
    </div>
  );
}
