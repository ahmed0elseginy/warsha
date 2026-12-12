import { browserTopic, BrowserView, type QueryResult } from '@warsha/contracts';
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type WheelEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../hooks.js';
import { Empty, Icon, Mini, Scr } from '../ui.js';

export type OpenBrowser = QueryResult<'browser.list'>['browsers'][number];
export interface BrowserList {
  available: string | null;
  browsers: OpenBrowser[];
}

/** Keys passed to the page as keys; any other single character is typed as text. */
const KEYS = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']);

/** The browsers agents have open now. */
export function useAgentBrowsers(): BrowserList | null {
  const { client } = useSession();
  const [list, setList] = useState<BrowserList | null>(null);
  useEffect(() => {
    let live = true;
    const ask = () => void client.query('browser.list', {}).then((result) => live && setList(result), () => undefined);
    ask();
    const timer = setInterval(ask, 4000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client]);
  return list;
}

export const sameBrowser = (a: Pick<OpenBrowser, 'projectId' | 'agentId'> | null, b: Pick<OpenBrowser, 'projectId' | 'agentId'>): boolean =>
  a !== null && a.projectId === b.projectId && a.agentId === b.agentId;

export function AgentBrowserPanel({
  list,
  chosen,
  canOperate,
  onPick,
}: {
  list: BrowserList | null;
  chosen: OpenBrowser | null;
  canOperate: boolean;
  onPick: (browser: OpenBrowser, control: boolean) => void;
}) {
  const { t } = useTranslation();
  if (!list) return null;
  return (
    <div className="pn">
      <header>
        {t('agent_browser.title')}
        <span className="num">{list.browsers.length || ''}</span>
      </header>
      {list.browsers.length === 0 ? <div className="li static note">{list.available ? t('agent_browser.none', { browser: list.available }) : t('agent_browser.unavailable')}</div> : null}
      {list.browsers.map((browser) => (
        <div key={`${browser.projectId}:${browser.agentId}`} className="li" aria-current={sameBrowser(chosen, browser) ? 'true' : undefined} onClick={() => onPick(browser, false)}>
          {browser.agentRole ? <Mini role={browser.agentRole} /> : <Scr status="working" />}
          <span className="grow">
            {t('agent_browser.using', { name: browser.agentName ?? t('agent_browser.an_agent'), page: browser.title || hostOf(browser.url) })}
            <span className="sub">{t('agent_browser.live')}</span>
          </span>
          {canOperate ? (
            <button
              className="btn sm"
              onClick={(event) => {
                event.stopPropagation();
                onPick(browser, true);
              }}
            >
              {t('agent_browser.take_over')}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/**
 * The live picture of an agent's browser. With the controls taken, a click, a scroll or a
 * key goes to the page as the person's own, while the agent keeps working in it too.
 */
export function AgentBrowserView({ browser, control, canOperate, onControl }: { browser: OpenBrowser; control: boolean; canOperate: boolean; onControl: (on: boolean) => void }) {
  const { t } = useTranslation();
  const { client } = useSession();
  const [view, setView] = useState<BrowserView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const surface = useRef<HTMLDivElement>(null);
  const wheel = useRef({ dy: 0, timer: 0 });

  useEffect(() => {
    setView(null);
    return client.subscribe(browserTopic(browser.projectId, browser.agentId), {
      onSnapshot: (state) => {
        const parsed = BrowserView.safeParse(state);
        if (parsed.success) setView(parsed.data);
      },
      onEvent: () => undefined,
    });
  }, [client, browser.projectId, browser.agentId]);

  useEffect(() => {
    if (control) surface.current?.focus();
  }, [control]);

  const send = (input: Record<string, unknown>) =>
    void client.query('browser.input', { projectId: browser.projectId, agentId: browser.agentId, input }).then(
      () => setError(null),
      (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)),
    );

  const at = (event: MouseEvent<HTMLElement> | WheelEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: Math.min(Math.max((event.clientX - box.left) / box.width, 0), 1), y: Math.min(Math.max((event.clientY - box.top) / box.height, 0), 1) };
  };

  const onClick = (event: MouseEvent<HTMLImageElement>) => {
    if (!control) return;
    send({ kind: 'click', ...at(event) });
  };

  const onWheel = (event: WheelEvent<HTMLImageElement>) => {
    if (!control) return;
    // Many small wheel steps go as one, a few times a second.
    wheel.current.dy += event.deltaY;
    if (wheel.current.timer) return;
    const point = at(event);
    wheel.current.timer = window.setTimeout(() => {
      const dy = Math.max(-5000, Math.min(5000, wheel.current.dy));
      wheel.current = { dy: 0, timer: 0 };
      send({ kind: 'wheel', ...point, dy });
    }, 120);
  };

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!control || event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) return;
    if (KEYS.has(event.key)) send({ kind: 'key', key: event.key });
    else if (event.key === ' ') send({ kind: 'key', key: 'Space' });
    else if (event.key.length === 1) send({ kind: 'text', text: event.key });
    else return;
    event.preventDefault();
  };

  const name = browser.agentName ?? t('agent_browser.an_agent');
  const url = view?.url ?? browser.url;

  return (
    <div className="browser agent-browser">
      <header>
        <div className="url ltr">
          <Icon name="globe" />
          <span className="clip">{url}</span>
          <span className="tag" style={{ marginInlineStart: 'auto' }}>
            {control ? t('agent_browser.you_and', { name }) : t('agent_browser.watching')}
          </span>
        </div>
        {control ? (
          <button className="btn sm" onClick={() => send({ kind: 'back' })}>
            {t('agent_browser.back')}
          </button>
        ) : null}
        {canOperate ? (
          <button className={control ? 'btn sm' : 'btn sm primary'} onClick={() => onControl(!control)} aria-pressed={control}>
            {control ? t('agent_browser.hand_back') : t('agent_browser.take_over')}
          </button>
        ) : null}
      </header>
      {error ? <div className="banner bad">{error}</div> : null}
      {view && !view.open ? (
        <div className="card">
          <Empty title={t('agent_browser.closed')}>{t('agent_browser.closed_note', { name })}</Empty>
        </div>
      ) : (
        <div
          ref={surface}
          className="screen"
          tabIndex={control ? 0 : -1}
          onKeyDown={onKey}
          aria-label={control ? t('agent_browser.surface_control', { name }) : t('agent_browser.surface', { name })}
          data-control={control || undefined}
        >
          {view?.frame ? (
            <img
              src={`data:image/jpeg;base64,${view.frame}`}
              width={view.width}
              height={view.height}
              alt={t('agent_browser.picture', { name, page: view.title || hostOf(url) })}
              draggable={false}
              onClick={onClick}
              onWheel={onWheel}
            />
          ) : (
            <div className="note" style={{ padding: 16 }}>
              {t('agent_browser.waiting')}
            </div>
          )}
        </div>
      )}
      {control ? (
        <form
          className="hd row"
          onSubmit={(event) => {
            event.preventDefault();
            if (typed) send({ kind: 'text', text: typed });
            setTyped('');
          }}
        >
          <input className="inp grow" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder={t('agent_browser.type_here')} aria-label={t('agent_browser.type_here')} maxLength={2000} />
          <button className="btn sm" type="submit">
            {t('agent_browser.type')}
          </button>
          <button className="btn sm" type="button" onClick={() => send({ kind: 'key', key: 'Enter' })}>
            {t('agent_browser.enter')}
          </button>
        </form>
      ) : (
        <div className="hd note" style={{ padding: '6px 10px', fontSize: 12 }}>
          <Scr status="working" /> {t('agent_browser.footer', { name })}
        </div>
      )}
    </div>
  );
}
