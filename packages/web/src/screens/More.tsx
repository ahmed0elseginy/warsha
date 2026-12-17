import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { liveAgents, waitingCount } from '../derive.js';
import { useProject, useScope, useWarsha } from '../hooks.js';
import { Page } from '../Shell.js';
import { Icon } from '../ui.js';

/** Phone only: the sections that do not fit in the tab bar, and the project switcher. */
export function More() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const projects = (useWarsha((s) => s.node?.projects) ?? []).filter((p) => p.status !== 'archived');
  const waiting = waitingCount(state, false);
  const { isOwner } = useScope();
  return (
    <Page title={t('nav.more')}>
      <div className="pn">
        <Link className="li" to="/p/$projectId/questions" params={{ projectId: id }}>
          <Icon name="ask" />
          <span className="grow">{t('nav.questions')}</span>
          {waiting > 0 ? <span className="count">{waiting}</span> : null}
        </Link>
        <Link className="li" to="/p/$projectId/agents" params={{ projectId: id }}>
          <Icon name="agents" />
          <span className="grow">{t('nav.agents')}</span>
          <span className="num">{liveAgents(state).length}</span>
        </Link>
        {isOwner ? (
          <Link className="li" to="/p/$projectId/previews" params={{ projectId: id }}>
            <Icon name="globe" />
            <span className="grow">{t('nav.previews')}</span>
          </Link>
        ) : null}
        <Link className="li" to="/p/$projectId/files" params={{ projectId: id }}>
          <Icon name="file" />
          <span className="grow">{t('nav.files')}</span>
        </Link>
        <Link className="li" to="/p/$projectId/memory" params={{ projectId: id }}>
          <Icon name="book" />
          <span className="grow">{t('nav.memory')}</span>
        </Link>
        <Link className="li" to="/p/$projectId/triggers" params={{ projectId: id }}>
          <Icon name="bolt" />
          <span className="grow">{t('nav.triggers')}</span>
          {state.triggers.length > 0 ? <span className="num">{state.triggers.length}</span> : null}
        </Link>
        <Link className="li" to="/p/$projectId/devices" params={{ projectId: id }}>
          <Icon name="dev" />
          <span className="grow">{t('nav.devices')}</span>
        </Link>
        <Link className="li" to="/p/$projectId/settings" params={{ projectId: id }}>
          <Icon name="gear" />
          <span className="grow">{t('nav.settings')}</span>
        </Link>
      </div>
      <div className="pn">
        <header>{t('nav.projects', { count: projects.length })}</header>
        {projects.map((project) => (
          <Link key={project.id} className="li" aria-current={project.id === id ? 'true' : undefined} to="/p/$projectId" params={{ projectId: project.id }}>
            <Icon name="dev" />
            <span className="grow">
              <bdi>{project.name}</bdi>
            </span>
          </Link>
        ))}
        <Link className="li" to="/welcome">
          <Icon name="plus" />
          <span className="grow">{t('nav.add_project')}</span>
        </Link>
      </div>
    </Page>
  );
}
