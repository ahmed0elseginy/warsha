import type { EngineInfo } from '@warsha/contracts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { desktop } from './desktop.js';
import { useRun, useScope } from './hooks.js';
import { Scr } from './ui.js';

/**
 * True when this page runs on the computer that runs Warsha: the desktop app, or a browser opened
 * at the node's own address. Only there can a window that the node opens be seen.
 */
export function onThisComputer(): boolean {
  return desktop() !== null || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
}

/** One line on how an engine is signed in, as it reports it. */
export function SignInState({ engine }: { engine: EngineInfo }) {
  const { t, i18n } = useTranslation();
  const signIn = engine.signIn;
  if (!signIn) return null;
  if (signIn.providers) {
    // An engine of many providers: which it holds a sign-in for. None is not an error, since
    // some models need no sign-in at all.
    const some = signIn.providers.length > 0;
    return (
      <span className="chip" style={{ cursor: 'default', whiteSpace: 'normal' }}>
        <Scr status={some ? 'done' : null} />
        {some ? t('signin.providers', { list: signIn.providers.join(', ') }) : t('signin.no_providers')}
      </span>
    );
  }
  const ok = signIn.state === 'signed-in';
  const how = signIn.saved ? t(`signin.saved_${signIn.saved}`) : ok && signIn.method ? t(`signin.method_${signIn.method}`) : null;
  const until = ok && signIn.expiresAt && !signIn.saved ? new Date(signIn.expiresAt).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' }) : null;
  return (
    <span className="chip" style={{ cursor: 'default', whiteSpace: 'normal' }}>
      <Scr status={ok ? 'done' : signIn.state === 'signed-out' ? 'failed' : null} />
      {ok ? t('signin.signed_in') : signIn.state === 'signed-out' ? t('signin.signed_out') : t('signin.unknown')}
      {how ? <span style={{ color: 'var(--muted)' }}>· {how}</span> : null}
      {until ? <span style={{ color: 'var(--muted)' }}>· {t('signin.until', { date: until })}</span> : null}
    </span>
  );
}

/** The Sign in button: opens the engine's own sign-in in a terminal window on the computer. */
export function SignInButton({ engine, small }: { engine: EngineInfo; small?: boolean }) {
  // The main action only while it is needed.
  const main = engine.signIn?.state !== 'signed-in' && !engine.signIn?.providers;
  const { t } = useTranslation();
  const run = useRun();
  const { canOperate } = useScope();
  const [opened, setOpened] = useState(false);
  if (!engine.signIn || !engine.installed || !canOperate || !onThisComputer()) return null;
  return (
    <>
      <button
        type="button"
        className={['btn', small ? 'sm' : '', main ? 'primary' : ''].filter(Boolean).join(' ')}
        onClick={() => void run({ type: 'engine.signin_open', payload: { engine: engine.id } }).then((done) => setOpened(done !== null))}
      >
        {t('signin.open')}
      </button>
      {opened ? <span className="note">{t('signin.opened')}</span> : null}
    </>
  );
}

/** Settings: the state, Sign in, and a key or token kept sealed on the computer instead. */
export function SignInPanel({ engine }: { engine: EngineInfo }) {
  const { t } = useTranslation();
  const run = useRun();
  const { canOperate } = useScope();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const signIn = engine.signIn;
  if (!signIn || !engine.installed) return null;
  const set = async (next: string | null) => {
    setBusy(true);
    const done = await run({ type: 'engine.signin_set', payload: { engine: engine.id, value: next } });
    setBusy(false);
    if (done) setValue('');
  };
  return (
    // Indented past the row's icon (16) and gap (10), so it lines up with the engine's name.
    <div className="g" style={{ gap: 12, width: '100%', paddingTop: 4, paddingInlineStart: 26 }}>
      <div className="hd" style={{ flexWrap: 'wrap', gap: 8 }}>
        <SignInState engine={engine} />
        <SignInButton engine={engine} small />
        {canOperate ? (
          <button type="button" className="btn sm" onClick={() => void run({ type: 'engine.check', payload: {} })}>
            {t('signin.check')}
          </button>
        ) : null}
      </div>
      {!onThisComputer() ? <div className="note">{t('signin.elsewhere', { command: signIn.command })}</div> : null}
      {canOperate && signIn.keys ? (
        <form
          className="g"
          style={{ gap: 8 }}
          onSubmit={(event) => {
            event.preventDefault();
            void set(value.trim());
          }}
        >
          <label className="lab">
            {signIn.saved ? t('signin.replace') : t('signin.key')}
            <input
              className="inp mono ltr"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={value}
              minLength={20}
              placeholder={signIn.saved ? '••••••••••••' : 'sk-ant-…'}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <div className="note">{t('signin.key_note')}</div>
          <div className="hd" style={{ flexWrap: 'wrap', gap: 8 }}>
            <button className="btn sm" disabled={busy || value.trim().length < 20}>
              {t('signin.save')}
            </button>
            {signIn.saved ? (
              <button type="button" className="btn sm danger" disabled={busy} onClick={() => void set(null)}>
                {t('signin.forget')}
              </button>
            ) : null}
          </div>
        </form>
      ) : null}
    </div>
  );
}
