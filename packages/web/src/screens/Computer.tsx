import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { desktop, type Computer, type Updates } from '../desktop.js';
import { ago, dateOf } from '../format.js';
import { useToasts } from '../toast.js';
import { Toggle } from '../ui.js';

/** Settings, This computer: only in the desktop app, which can start Warsha and keep it running. */
export function ThisComputer() {
  const { t } = useTranslation();
  const push = useToasts((s) => s.push);
  const app = desktop();
  const [computer, setComputer] = useState<Computer | null>(null);
  const [port, setPort] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!app) return;
    app.computer().then(
      (c) => {
        setComputer(c);
        setPort(String(c.port));
      },
      (error: unknown) => push(String(error)),
    );
  }, [app, push]);

  if (!app || !computer) return null;
  const wanted = Number(port);
  const portValid = Number.isInteger(wanted) && wanted >= 1024 && wanted <= 65535;

  const toggleLogin = (on: boolean) => {
    setBusy(true);
    app
      .setOpenAtLogin(on)
      .then(setComputer, (error: unknown) => push(String(error)))
      .finally(() => setBusy(false));
  };
  const movePort = () => {
    if (!window.confirm(t('computer.port_confirm', { port: wanted }))) return;
    setBusy(true);
    // The window moves to the new address by itself once the node answers there.
    app.setPort(wanted).catch((error: unknown) => {
      push(String(error));
      setBusy(false);
    });
  };

  return (
    <div className="g">
      <div>
        <div style={{ font: '500 16px/24px var(--f-ui)' }}>{t('computer.title')}</div>
        <div className="note">{t('computer.note')}</div>
      </div>
      <div className="pn">
        <div className="li static">
          <span className="grow">
            {t('computer.login')}
            <span className="sub">{t('computer.login_note')}</span>
          </span>
          <Toggle on={computer.openAtLogin} label={t('computer.login')} disabled={busy} onChange={toggleLogin} />
        </div>
        <div className="li static">
          <span className="grow">
            {t('computer.closing')}
            <span className="sub" style={{ whiteSpace: 'normal' }}>
              {t('computer.closing_note')}
            </span>
          </span>
          <span className="note">{t('computer.keeps_running')}</span>
        </div>
        <div className="li static">
          <span className="grow">
            {t('computer.data')}
            <span className="sub">{t('computer.data_note')}</span>
          </span>
          <span className="mono ltr" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 260 }} title={computer.dataDir}>
            {computer.dataDir}
          </span>
        </div>
        <div className="li static">
          <span className="grow">
            {t('computer.port')}
            <span className="sub" style={{ whiteSpace: 'normal' }}>
              {computer.ownNode ? t('computer.port_note') : t('computer.port_other')}
            </span>
          </span>
          <input
            className="inp mono ltr"
            style={{ width: 88 }}
            inputMode="numeric"
            value={port}
            disabled={busy || !computer.ownNode}
            aria-label={t('computer.port')}
            onChange={(event) => setPort(event.target.value.replace(/\D/g, '').slice(0, 5))}
          />
          {String(computer.port) !== port ? (
            <button className="btn sm" disabled={busy || !portValid} onClick={movePort}>
              {t('computer.use')}
            </button>
          ) : null}
        </div>
        <div className="li static">
          <span className="grow">
            {t('computer.logs')}
            <span className="sub">{t('computer.logs_note')}</span>
          </span>
          <button className="btn sm" onClick={() => void app.showLogs()}>
            {t('computer.show')}
          </button>
        </div>
        <div className="li static">
          <span className="grow">
            {t('computer.cache')}
            <span className="sub" style={{ whiteSpace: 'normal' }}>
              {t('computer.cache_note')}
            </span>
          </span>
          <button className="btn sm" disabled={busy} onClick={() => void app.clearCache().catch((error: unknown) => push(String(error)))}>
            {t('computer.cache_clear')}
          </button>
        </div>
        <div className="li static">
          <span className="grow">
            {t('computer.reset')}
            <span className="sub" style={{ whiteSpace: 'normal' }}>
              {computer.ownNode ? t('computer.reset_note') : t('computer.reset_other')}
            </span>
          </span>
          <button
            className="btn sm danger"
            disabled={busy || !computer.ownNode}
            onClick={() => {
              setBusy(true);
              // The desktop app asks in its own dialog; when it goes ahead, this page is replaced.
              app.resetData().then(
                () => setBusy(false),
                (error: unknown) => {
                  push(String(error));
                  setBusy(false);
                },
              );
            }}
          >
            {t('computer.reset_button')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Settings, About, Updates: only in the desktop app, which can replace itself. */
export function DesktopUpdates() {
  const { t } = useTranslation();
  const push = useToasts((s) => s.push);
  const app = desktop();
  const [updates, setUpdates] = useState<Updates | null>(null);

  useEffect(() => {
    if (!app) return;
    app.updates().then(setUpdates, (error: unknown) => push(String(error)));
    return app.onUpdates(setUpdates);
  }, [app, push]);

  if (!app || !updates) return null;
  const { status } = updates;
  const failed = (error: unknown) => push(String(error));
  const check = () => app.checkUpdates().then(setUpdates, failed);
  const mac = navigator.userAgent.includes('Mac');

  let row: { title: string; note: string; action: ReactNode };
  switch (status.state) {
    case 'unavailable':
      row = { title: t('updates.source'), note: t('updates.source_note'), action: null };
      break;
    case 'checking':
      row = { title: t('updates.checking'), note: '', action: <button className="btn sm" disabled>{t('updates.check')}</button> };
      break;
    case 'downloading':
      row = { title: t('updates.downloading', { version: status.version }), note: t('updates.downloading_note', { percent: status.percent }), action: null };
      break;
    case 'ready':
      row = {
        title: t('updates.ready', { version: status.version }),
        note: t('updates.ready_note'),
        action: (
          <button className="btn sm primary" onClick={() => void app.installUpdate().catch(failed)}>
            {t('updates.restart')}
          </button>
        ),
      };
      break;
    case 'manual':
      row = {
        title: t('updates.out', { version: status.version }),
        note: mac ? t('updates.out_mac') : t('updates.out_other'),
        action: (
          <button className="btn sm" onClick={() => void app.openReleases(status.version).catch(failed)}>
            {t('updates.download')}
          </button>
        ),
      };
      break;
    case 'failed':
      row = {
        title: t('updates.failed'),
        note: status.message,
        action: (
          <button className="btn sm" onClick={() => void check()}>
            {t('updates.retry')}
          </button>
        ),
      };
      break;
    default:
      row = {
        // Never "up to date" before a check has said so.
        title: status.state === 'current' ? t('updates.current') : t('updates.not_checked'),
        note: status.state === 'current' ? t('updates.checked', { when: ago(status.checkedAt) }) : '',
        action: (
          <button className="btn sm" onClick={() => void check()}>
            {t('updates.check')}
          </button>
        ),
      };
  }

  return (
    <div className="g">
      <div>
        <div style={{ font: '500 16px/24px var(--f-ui)' }}>{t('updates.title')}</div>
        <div className="note">{t('updates.note')}</div>
      </div>
      <div className="pn">
        <div className="li static">
          <span className="grow">
            {row.title}
            {row.note ? (
              <span className="sub" style={{ whiteSpace: 'normal' }}>
                {row.note}
              </span>
            ) : null}
          </span>
          {row.action}
        </div>
        <div className="li static">
          <span className="grow">
            {t('updates.installed')}
            <span className="sub">{updates.installedAt ? t('updates.installed_note', { version: updates.installed, date: dateOf(updates.installedAt) }) : updates.installed}</span>
          </span>
          <button className="btn sm" onClick={() => void app.openReleases(updates.installed).catch(failed)}>
            {t('updates.changes')}
          </button>
        </div>
      </div>
    </div>
  );
}
