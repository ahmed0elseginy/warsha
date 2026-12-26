import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { gateTasks, liveAgents, waitingCount } from './derive.js';
import { useProject, useScope, useWarsha } from './hooks.js';
import { setupUrl, useUntrusted } from './trust.js';
import { Icon, Scr, type IconName } from './ui.js';

type Section = 'home' | 'chat' | 'agents' | 'tasks' | 'review' | 'questions' | 'previews' | 'files' | 'memory' | 'triggers' | 'devices' | 'settings' | 'more';

const PATHS = {
  home: '/p/$projectId',
  chat: '/p/$projectId/chat',
  agents: '/p/$projectId/agents',
  tasks: '/p/$projectId/tasks',
  review: '/p/$projectId/review',
  questions: '/p/$projectId/questions',
  previews: '/p/$projectId/previews',
  files: '/p/$projectId/files',
  memory: '/p/$projectId/memory',
  triggers: '/p/$projectId/triggers',
  devices: '/p/$projectId/devices',
  settings: '/p/$projectId/settings',
  more: '/p/$projectId/more',
} as const;

function useSection(): Section {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const part = path.split('/')[3] ?? '';
  if (part === '' || part === 'floor') return 'home';
  return (part in PATHS ? part : 'home') as Section;
}

export function Shell() {
  const { t } = useTranslation();
  const { id, name, state } = useProject();
  const section = useSection();
  const agentPath = useRouterState({ select: (s) => s.location.pathname.split('/')[4] ?? '' });
  const projects = useWarsha((s) => s.node?.projects);
  const [menu, setMenu] = useState(false);
  // The projects menu closes on Escape and on a press anywhere outside it, as menus do.
  useEffect(() => {
    if (!menu) return;
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenu(false);
    };
    const press = (event: PointerEvent): void => {
      if (!(event.target instanceof Element) || !event.target.closest('.menu, .proj')) setMenu(false);
    };
    document.addEventListener('keydown', key);
    document.addEventListener('pointerdown', press);
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', press);
    };
  }, [menu]);
  // Previews open ports of the whole computer, so they are the owner's.
  const { isOwner } = useScope();
  const agents = liveAgents(state);
  const waiting = waitingCount(state, false);
  const atGate = gateTasks(state).length;
  const active = (projects ?? []).filter((p) => p.status !== 'archived');

  const item = (key: Section, icon: IconName, count?: number, urgent = false) => (
    <Link to={PATHS[key]} params={{ projectId: id }} activeOptions={{ exact: true }} className={section === key ? 'on' : ''} aria-current={section === key ? 'page' : undefined}>
      <Icon name={icon} />
      {t(`nav.${key}`)}
      {count ? <span className={urgent ? 'count' : 'num'}>{count}</span> : null}
    </Link>
  );
  const tab = (key: Section, icon: IconName, dot = 0) => (
    <Link to={PATHS[key]} params={{ projectId: id }} activeOptions={{ exact: true }} aria-current={section === key ? 'page' : undefined} className={section === key || (key === 'more' && ['agents', 'questions', 'previews', 'files', 'memory', 'triggers', 'devices', 'settings'].includes(section)) ? 'on' : ''}>
      <Icon name={icon} />
      {t(`nav.${key}`)}
      {dot > 0 ? <span className="dotn">{dot}</span> : null}
    </Link>
  );

  return (
    <div className="app">
      <nav className="rail" aria-label={t('nav.label')}>
        <div className="brand">
          <span className="mark" />
          Warsha
        </div>
        <button className="proj" onClick={() => setMenu((open) => !open)} aria-expanded={menu} aria-haspopup="menu">
          <Icon name="dev" />
          <div className="clip" style={{ flex: 1 }}>
            <div className="clip" style={{ fontWeight: 500 }}>
              <bdi>{name}</bdi>
            </div>
            <small>{t('nav.projects', { count: active.length })}</small>
          </div>
          <Icon name="down" />
        </button>
        {menu ? (
          <div className="menu" onClick={() => setMenu(false)}>
            {active.map((project) => (
              <Link key={project.id} to="/p/$projectId" params={{ projectId: project.id }}>
                <Icon name="dev" />
                <span className="clip">
                  <bdi>{project.name}</bdi>
                </span>
              </Link>
            ))}
            <Link to="/welcome">
              <Icon name="plus" />
              {t('nav.add_project')}
            </Link>
          </div>
        ) : null}
        {item('home', 'home')}
        {item('chat', 'chat')}
        {item('agents', 'agents', agents.length)}
        {item('tasks', 'tasks', state.tasks.filter((task) => task.stage !== 'shipped').length)}
        {item('review', 'review', atGate, true)}
        {item('questions', 'ask', waiting, true)}
        {isOwner ? item('previews', 'globe') : null}
        {item('files', 'file')}
        {item('memory', 'book')}
        {item('triggers', 'bolt', state.triggers.length)}
        <div className="sec">{t('nav.agents')}</div>
        {agents.map((agent) => (
          <Link
            key={agent.id}
            to="/p/$projectId/agents/$agentId"
            params={{ projectId: id, agentId: agent.id }}
            className={section === 'agents' && agentPath === agent.id ? 'on' : ''}
          >
            <Scr status={agent.status} />
            <span className="nm">
              <bdi>{agent.name}</bdi>
            </span>
            <span className="num">{t(`role.${agent.role}`)}</span>
          </Link>
        ))}
        <span className="sp" />
        {item('devices', 'dev')}
        {item('settings', 'gear')}
      </nav>
      <Outlet />
      <nav className="tb" aria-label={t('nav.label')}>
        {tab('home', 'home')}
        {tab('chat', 'chat')}
        {tab('tasks', 'tasks')}
        {tab('review', 'review', atGate)}
        {tab('more', 'more', waiting)}
      </nav>
    </div>
  );
}

/** One screen inside the shell: the header bar, the offline notice, then the content. */
export function Page(props: { title: string; back?: { to: Section; label: string }; actions?: ReactNode; fill?: boolean; children: ReactNode }) {
  const { t } = useTranslation();
  const { id, name } = useProject();
  const status = useWarsha((s) => s.status);
  const untrusted = useUntrusted();
  return (
    <div className="main">
      <header className="hbar">
        {props.back ? (
          <Link className="pback mob" to={PATHS[props.back.to]} params={{ projectId: id }}>
            <Icon name="back" />
            {props.back.label}
          </Link>
        ) : (
          <b className="ptitle mob">{props.title}</b>
        )}
        <span className="crumb dsk">
          <bdi>{name}</bdi> / <b>{props.title}</b>
        </span>
        <span className="end">{props.actions}</span>
      </header>
      {untrusted ? (
        <div className="offline" role="status">
          <Icon name="lock" />
          <span>
            {t('trust.banner')}{' '}
            <a href={setupUrl()}>{t('trust.fix')}</a>
          </span>
        </div>
      ) : null}
      {status === 'ready' ? (
        <span />
      ) : (
        <div className="offline" role="status">
          <Icon name="wifi" />
          {status === 'connecting' ? t('conn.connecting') : t('conn.offline')}
        </div>
      )}
      <div className={props.fill ? 'body fill' : 'body'}>{props.children}</div>
    </div>
  );
}
