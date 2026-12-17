import type { InviteInfo } from '@warsha/client-runtime';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { activeComputer, defaultDeviceName, pair, peek, type Computer } from '../session.js';
import { Icon, Pav } from '../ui.js';

/**
 * An invite says who joins and to what before anything is joined; the person names this
 * device and says Join.
 */
function JoinCard({ invite, busy, error, onJoin }: { invite: InviteInfo; busy: boolean; error: string | null; onJoin: (deviceName: string) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(() => defaultDeviceName());
  return (
    <div className="center">
      <form
        className="card raised g"
        style={{ width: 'min(100%, 420px)', gap: 16, padding: 24 }}
        onSubmit={(event) => {
          event.preventDefault();
          onJoin(name);
        }}
      >
        <div className="hd" style={{ font: '600 15px/20px "Pixelify Sans", var(--f-mono)' }}>
          <span className="mark" />
          Warsha
        </div>
        <div style={{ font: '500 18px/26px var(--f-ui)' }}>{t('join.title', { node: invite.node })}</div>
        <div className="pn">
          <div className="li static">
            <Pav name={invite.person} />
            <span className="grow">
              {t('join.as', { name: invite.person })}
              <span className="sub">{t(`join.role_${invite.role}`)}</span>
            </span>
          </div>
          {invite.projects.map((project) => (
            <div key={project} className="li static">
              <Icon name="folder" />
              <span className="grow">
                <bdi>{project}</bdi>
              </span>
            </div>
          ))}
        </div>
        <label className="lab">
          {t('join.device')}
          <input className="inp" value={name} maxLength={64} required onChange={(event) => setName(event.target.value)} />
        </label>
        <div className="note">{t('join.note')}</div>
        {error ? (
          <div className="banner bad" role="alert">
            {error}
          </div>
        ) : null}
        <button className="btn primary lg" disabled={busy || !name.trim()}>
          {busy ? t('pair.pairing') : t('join.join')}
        </button>
      </form>
    </div>
  );
}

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
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const tried = useRef(false);
  const submit = async (value: string, deviceName?: string) => {
    if (busy || !value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      onPaired(await pair(value, nodeKey, deviceName));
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
    // A link carries the code, so the person does not type it. An invite is shown first and
    // joined only when the person says so; a plain pairing link pairs at once.
    if (initialCode && !tried.current) {
      tried.current = true;
      setBusy(true);
      void peek(initialCode, nodeKey).then(
        (found) => {
          setBusy(false);
          if (found) setInvite(found);
          else void submit(initialCode);
        },
        (failure: unknown) => {
          setBusy(false);
          const existing = activeComputer(onRelay);
          if (existing) onPaired(existing);
          else setError(failure instanceof Error ? failure.message : String(failure));
        },
      );
    }
  });
  if (invite && initialCode) return <JoinCard invite={invite} busy={busy} error={error} onJoin={(deviceName) => void submit(initialCode, deviceName)} />;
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
