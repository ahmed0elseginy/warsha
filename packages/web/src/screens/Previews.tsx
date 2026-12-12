import type { QueryResult } from '@warsha/contracts';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useScope, useSession, useWarsha } from '../hooks.js';
import { Page } from '../Shell.js';
import { Empty, Icon, Scr } from '../ui.js';

type Port = QueryResult<'ports.list'>['ports'][number];

/** On the computer itself a dev server opens directly; from the network, through its forward. */
const ON_COMPUTER = location.protocol === 'http:';

export function Previews() {
  const { t } = useTranslation();
  const { client } = useSession();
  const { canOperate } = useScope();
  const lan = useWarsha((s) => s.node?.network.lan) ?? false;
  const [ports, setPorts] = useState<Port[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    const ask = () =>
      void client.query('ports.list', {}).then(
        (result) => live && (setPorts(result.ports), setError(null)),
        (failure: unknown) => live && setError(failure instanceof Error ? failure.message : String(failure)),
      );
    ask();
    // Dev servers come and go while agents work.
    const timer = setInterval(ask, 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client, reload]);

  const open = async (port: Port) => {
    setChosen(port.port);
    setError(null);
    if (ON_COMPUTER) {
      setSrc(`http://localhost:${port.port}/`);
      return;
    }
    if (!canOperate) {
      setSrc(null);
      setError(t('previews.operate_only'));
      return;
    }
    try {
      const { url } = await client.query('ports.open', { port: port.port, host: location.hostname });
      setSrc(url);
    } catch (failure) {
      setSrc(null);
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const stop = async (port: number) => {
    await client.query('ports.close', { port }).catch(() => undefined);
    if (chosen === port && !ON_COMPUTER) setSrc(null);
    setReload((n) => n + 1);
  };

  const shown = ports?.find((p) => p.port === chosen) ?? null;
  const usable = (ports ?? []).filter((p) => !p.blocked);
  const statusOf = (p: Port): string =>
    p.blocked ? t(`previews.never_${p.blocked}`) : p.forwarded ? t('previews.forwarded') : ON_COMPUTER ? t('previews.here') : t('previews.not_forwarded');

  return (
    <Page title={t('nav.previews')} back={{ to: 'more', label: t('nav.more') }}>
      <div className="g one previews" style={{ gridTemplateColumns: '300px minmax(0,1fr)', alignItems: 'stretch' }}>
        <div className="g dsk" style={{ alignContent: 'start' }}>
          <div className="pn">
            <header>
              {t('previews.ports')}
              <span className="num">{ports?.length ?? ''}</span>
            </header>
            {ports?.length === 0 ? <div className="li static note">{t('previews.none_note')}</div> : null}
            {ports?.map((p) => (
              <div key={p.port} className={p.blocked ? 'li static' : 'li'} aria-current={p.port === chosen ? 'true' : undefined} onClick={p.blocked ? undefined : () => void open(p)}>
                <Scr status={p.forwarded ? 'done' : null} />
                <span className="grow">
                  <span className="ltr">:{p.port}</span> {p.process ? <span className="tag">{p.process}</span> : null}
                  <span className="sub">{statusOf(p)}</span>
                </span>
                {p.forwarded && canOperate ? (
                  <button
                    className="btn sm"
                    onClick={(event) => {
                      event.stopPropagation();
                      void stop(p.port);
                    }}
                  >
                    {t('previews.stop')}
                  </button>
                ) : null}
              </div>
            ))}
          </div>
          {!ON_COMPUTER && !canOperate ? <div className="note">{t('previews.operate_only')}</div> : null}
          <div className="note">{ON_COMPUTER ? (lan ? t('previews.note_computer_lan') : t('previews.note_computer')) : t('previews.note_phone')}</div>
        </div>
        <div className="g" style={{ gridTemplateRows: 'auto minmax(0,1fr)', minHeight: 0 }}>
          <div className="mob row" style={{ flexWrap: 'nowrap', overflowX: 'auto' }}>
            {usable.map((p) => (
              <button key={p.port} className="chip" aria-pressed={p.port === chosen} onClick={() => void open(p)}>
                <span className="ltr">:{p.port}</span> {p.process ?? ''}
              </button>
            ))}
          </div>
          {error ? <div className="banner bad">{error}</div> : null}
          {shown && src ? (
            <div className="browser">
              <header>
                <div className="url ltr">
                  <Icon name="lock" />
                  <span className="clip">{ON_COMPUTER ? `localhost:${shown.port}` : `${location.hostname}:${shown.port}`}</span>
                  <span className="tag" style={{ marginInlineStart: 'auto' }}>
                    {t('previews.private')}
                  </span>
                </div>
                <button className="btn sm" onClick={() => (ON_COMPUTER ? setReload((n) => n + 1) : void open(shown))}>
                  {t('preview.reload')}
                </button>
                <a className="btn sm dsk" href={src} target="_blank" rel="noopener noreferrer">
                  {t('preview.open')}
                </a>
              </header>
              <iframe key={`${src}:${reload}`} src={src} title={t('previews.frame', { port: shown.port })} referrerPolicy="no-referrer" />
            </div>
          ) : (
            <div className="card">
              <Empty title={usable.length ? t('previews.pick') : t('previews.none')}>{usable.length ? t('previews.pick_note') : t('previews.none_note')}</Empty>
            </div>
          )}
        </div>
      </div>
    </Page>
  );
}
