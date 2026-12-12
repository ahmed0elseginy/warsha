import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { doingNow, gateTasks, liveAgents, openPermissions, openQuestions } from '../derive.js';
import { Floor } from '../floor/Floor.js';
import { useProject } from '../hooks.js';
import { Page } from '../Shell.js';
import { Av, Empty, Icon, Scr } from '../ui.js';
import { WaitingList } from '../Waiting.js';

export function Home() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const agents = liveAgents(state);
  const working = agents.filter((a) => a.status === 'working').length;
  const waiting = openQuestions(state).length + openPermissions(state).length + gateTasks(state).length;
  return (
    <Page
      title={t('nav.home')}
      actions={
        working > 0 ? (
          <span className="chip dsk" style={{ cursor: 'default' }}>
            <Scr status="working" />
            {t('home.working', { count: working })}
          </span>
        ) : null
      }
    >
      <div className="g cols-side">
        <div className="g">
          <div className="pn" style={{ overflow: 'hidden' }}>
            <header>
              {t('home.floor')}
              <span className="num">{t('home.summary', { working, waiting })}</span>
              <Link className="btn sm ghost icon" to="/p/$projectId/floor" params={{ projectId: id }} aria-label={t('home.full')} title={t('home.full')}>
                <Icon name="expand" />
              </Link>
            </header>
            <Floor className="home" />
          </div>
          <div className="pn">
            <header>
              {t('nav.agents')}
              <span className="num">{agents.length}</span>
            </header>
            {agents.length === 0 ? (
              <Empty title={t('agents.none')}>
                <Link className="btn primary" to="/p/$projectId/agents/new" params={{ projectId: id }}>
                  {t('agents.add')}
                </Link>
              </Empty>
            ) : (
              agents.map((agent) => (
                <Link key={agent.id} className="li" to="/p/$projectId/agents/$agentId" params={{ projectId: id, agentId: agent.id }}>
                  <Scr status={agent.status} />
                  <Av agent={agent} />
                  <span className="grow">
                    <bdi>{agent.name}</bdi> <span className="tag">{t(`role.${agent.role}`)}</span>
                    <span className="sub">
                      <bdi>{doingNow(agent, state, t)}</bdi>
                    </span>
                  </span>
                </Link>
              ))
            )}
          </div>
        </div>
        <div className="g">
          <div className="hd">
            <b style={{ font: '500 16px/24px var(--f-ui)' }}>{t('home.waiting')}</b>
            {waiting > 0 ? (
              <span className="count" style={{ marginInlineStart: 'auto' }}>
                {waiting}
              </span>
            ) : null}
          </div>
          <WaitingList />
        </div>
      </div>
    </Page>
  );
}

export function FloorScreen() {
  const { t } = useTranslation();
  return (
    <Page title={t('home.floor')} back={{ to: 'home', label: t('nav.home') }} fill>
      <div className="pn" style={{ overflow: 'hidden', display: 'grid', minHeight: 0 }}>
        <Floor />
      </div>
    </Page>
  );
}
