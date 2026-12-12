import type { QueryResult } from '@warsha/contracts';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { timeOf } from '../format.js';
import { useScope, useSession, useWarsha } from '../hooks.js';
import { HOME } from '../session.js';
import { Page } from '../Shell.js';
import { Empty, Icon, Scr } from '../ui.js';
import { AgentBrowserPanel, AgentBrowserView, sameBrowser, useAgentBrowsers, type OpenBrowser } from './AgentBrowser.js';

type Port = QueryResult<'ports.list'>['ports'][number];
type Share = QueryResult<'shares.list'>['shares'][number];
const SHARE_MINUTES = [15, 60, 240, 1440] as const;

/** Share links that someone without a paired device can open, made through the relay. */
function useShares(on: boolean, version: number): Share[] {
  const { client } = useSession();
  const [shares, setShares] = useState<Share[]>([]);
  useEffect(() => {
    if (!on) return setShares([]);
    let live = true;
    const ask = () =>
      void client.query('shares.list', {}).then(
        (result) => live && setShares(result.shares),
        () => undefined,
      );
    ask();
    const timer = setInterval(ask, 10_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client, on, version]);
  return shares;
}

/**
 * Whether a preview's own address answers at all. Through a relay every preview lives on
 * a name under the relay's, and a relay without such names (a quick tunnel, say) gives an
 * address that does not resolve: the frame would sit blank with no word of why. Only the
 * origin is asked, so the one-time exchange in the address is left for the frame.
 */
async function answers(url: string): Promise<boolean> {
  try {
    await fetch(`${new URL(url).origin}/`, { mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(8000) });
    return true;
  } catch {
    return false;
  }
}

export function Previews() {
  const { t } = useTranslation();
  const { client, computer } = useSession();
  // On the computer itself a dev server opens directly; on the Wi-Fi, through its forward;
  // away from home, through the relay.
  const ON_COMPUTER = computer.id === HOME && location.protocol === 'http:';
  const throughRelay = typeof computer.address === 'object';
  const relayUrl = useWarsha((s) => s.node?.relay.url) ?? null;
  const { canOperate } = useScope();
  const [sharesVersion, setSharesVersion] = useState(0);
  const shares = useShares(relayUrl !== null && canOperate, sharesVersion);
  const [shareMinutes, setShareMinutes] = useState<(typeof SHARE_MINUTES)[number]>(60);
  const [made, setMade] = useState<string | null>(null);
  const agentBrowsers = useAgentBrowsers();
  // An agent's browser shown instead of a port, and whether the person holds the controls.
  const [watching, setWatching] = useState<{ browser: OpenBrowser; control: boolean } | null>(null);
  const watched = watching ? (agentBrowsers?.browsers.find((b) => sameBrowser(watching.browser, b)) ?? watching.browser) : null;
  const watch = (browser: OpenBrowser, control: boolean) => {
    setWatching({ browser, control: control && canOperate });
    setChosen(null);
    setSrc(null);
  };
  const lan = useWarsha((s) => s.node?.network.lan) ?? false;
  const [ports, setPorts] = useState<Port[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Kept apart, so the list's own refresh never wipes what opening or sharing reported.
  const [listError, setListError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    const ask = () =>
      void client.query('ports.list', {}).then(
        (result) => live && (setPorts(result.ports), setListError(null)),
        (failure: unknown) => live && setListError(failure instanceof Error ? failure.message : String(failure)),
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
    setWatching(null);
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
      const { url } = throughRelay
        ? await client.query('ports.openRemote', { port: port.port })
        : await client.query('ports.open', {
            port: port.port,
            host: location.hostname,
          });
      if (throughRelay && !(await answers(url))) {
        setSrc(null);
        setError(t('previews.relay_unnamed'));
        return;
      }
      setSrc(url);
    } catch (failure) {
      setSrc(null);
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const share = async (port: number) => {
    setError(null);
    try {
      const result = await client.query('shares.create', {
        port,
        minutes: shareMinutes,
      });
      if (!(await answers(result.url))) {
        await client.query('shares.revoke', { id: result.id }).catch(() => undefined);
        setSharesVersion((n) => n + 1);
        setError(t('previews.relay_unnamed'));
        return;
      }
      setMade(result.url);
      await navigator.clipboard?.writeText(result.url).catch(() => undefined);
      setSharesVersion((n) => n + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const revokeShare = async (id: string) => {
    await client.query('shares.revoke', { id }).catch(() => undefined);
    setMade(null);
    setSharesVersion((n) => n + 1);
  };

  const stop = async (port: number) => {
    await client.query('ports.close', { port }).catch(() => undefined);
    if (chosen === port && !ON_COMPUTER) setSrc(null);
    setReload((n) => n + 1);
  };

  const shown = ports?.find((p) => p.port === chosen) ?? null;
  const usable = (ports ?? []).filter((p) => !p.blocked);
  const statusOf = (p: Port): string => (p.blocked ? t(`previews.never_${p.blocked}`) : p.forwarded ? t('previews.forwarded') : ON_COMPUTER ? t('previews.here') : t('previews.not_forwarded'));

  const sharesPanel =
    relayUrl && canOperate ? (
      <div className="pn">
        <header>
          {t('previews.shares')}
          <span className="num">{shares.length}</span>
        </header>
        {shares.length === 0 ? <div className="li static note">{t('previews.shares_none')}</div> : null}
        {shares.map((item) => (
          <div key={item.id} className="li static">
            <Scr status="working" />
            <span className="grow">
              <span className="ltr">:{item.port}</span>
              <span className="sub">
                {t('previews.share_line', {
                  time: timeOf(item.expiresAt),
                  count: item.opens,
                })}
              </span>
            </span>
            {item.url ? (
              <button className="btn sm" onClick={() => void navigator.clipboard?.writeText(item.url!)}>
                {t('previews.copy')}
              </button>
            ) : null}
            <button className="btn sm danger" onClick={() => void revokeShare(item.id)}>
              {t('previews.revoke')}
            </button>
          </div>
        ))}
      </div>
    ) : null;

  return (
    <Page title={t('nav.previews')} back={{ to: 'more', label: t('nav.more') }}>
      <div
        className="g one previews"
        style={{
          gridTemplateColumns: '300px minmax(0,1fr)',
          alignItems: 'stretch',
        }}
      >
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
          {sharesPanel}
          <AgentBrowserPanel list={agentBrowsers} chosen={watched} canOperate={canOperate} onPick={watch} />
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
            {agentBrowsers?.browsers.map((browser) => (
              <button key={`${browser.projectId}:${browser.agentId}`} className="chip" aria-pressed={sameBrowser(watched, browser)} onClick={() => watch(browser, false)}>
                <Icon name="globe" /> {browser.agentName ?? t('agent_browser.title')}
              </button>
            ))}
          </div>
          {listError ? <div className="banner bad">{listError}</div> : null}
          {error ? (
            <div className="banner bad" role="alert">
              {error}
            </div>
          ) : null}
          {watched ? (
            <AgentBrowserView browser={watched} control={watching?.control ?? false} canOperate={canOperate} onControl={(control) => setWatching((w) => (w ? { ...w, control } : w))} />
          ) : shown && src ? (
            <div className="browser">
              <header>
                <div className="url ltr">
                  <Icon name="lock" />
                  <span className="clip">{ON_COMPUTER ? `localhost:${shown.port}` : throughRelay ? `${t('devices.through_relay')} · :${shown.port}` : `${location.hostname}:${shown.port}`}</span>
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
                {relayUrl && canOperate ? (
                  <>
                    <select
                      className="inp dsk"
                      style={{ width: 'auto' }}
                      value={shareMinutes}
                      onChange={(event) => setShareMinutes(Number(event.target.value) as (typeof SHARE_MINUTES)[number])}
                      aria-label={t('previews.share_for')}
                    >
                      {SHARE_MINUTES.map((minutes) => (
                        <option key={minutes} value={minutes}>
                          {t(`previews.minutes_${minutes}`)}
                        </option>
                      ))}
                    </select>
                    <button className="btn sm primary" onClick={() => void share(shown.port)}>
                      {t('previews.share')}
                    </button>
                  </>
                ) : null}
              </header>
              {made ? (
                <div className="banner" role="status">
                  {t('previews.shared')} <span className="ltr mono clip">{made}</span>
                </div>
              ) : null}
              <iframe key={`${src}:${reload}`} src={src} title={t('previews.frame', { port: shown.port })} referrerPolicy="no-referrer" />
            </div>
          ) : (
            <div className="card">
              <Empty title={usable.length ? t('previews.pick') : t('previews.none')}>{usable.length ? t('previews.pick_note') : t('previews.none_note')}</Empty>
            </div>
          )}
          {/* On a phone the list of ports is hidden, so the share links follow the site. */}
          <div className="mob">{sharesPanel}</div>
        </div>
      </div>
    </Page>
  );
}
