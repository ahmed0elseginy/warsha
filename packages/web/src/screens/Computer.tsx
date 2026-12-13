import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { desktop, type Computer } from '../desktop.js';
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
      </div>
    </div>
  );
}
