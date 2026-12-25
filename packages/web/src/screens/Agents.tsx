import type { AgentStatus } from '@warsha/contracts';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { doingNow, liveAgents, stageName, usageOf } from '../derive.js';
import { usageText } from '../format.js';
import { useProject, useScope, useWarsha } from '../hooks.js';
import { Page } from '../Shell.js';
import { Av, Empty, Scr } from '../ui.js';
import { AllowAllButton } from '../Waiting.js';

const FILTERS: ('all' | AgentStatus)[] = ['all', 'working', 'waiting', 'idle', 'failed'];

export function Agents() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canOperate } = useScope();
  const engines = useWarsha((s) => s.engines?.engines);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const agents = liveAgents(state);
  // "Idle" in the list covers an agent that finished its turn as well.
  const matches = (status: AgentStatus, wanted: (typeof FILTERS)[number]) => wanted === 'all' || status === wanted || (wanted === 'idle' && status === 'done');
  const shown = agents.filter((a) => matches(a.status, filter));
  const engineName = (engineId: string) => engines?.find((e) => e.id === engineId)?.name ?? engineId;

  return (
    <Page
      title={t('nav.agents')}
      back={{ to: 'more', label: t('nav.more') }}
      actions={
        canOperate ? (
          <>
            <AllowAllButton />
            <Link className="btn sm primary" to="/p/$projectId/agents/new" params={{ projectId: id }}>
              {t('agents.add')}
            </Link>
          </>
        ) : null
      }
    >
      <div className="row" style={{ flexWrap: 'nowrap', overflowX: 'auto' }}>
        {FILTERS.map((key) => (
          <button key={key} className="chip" aria-pressed={filter === key} onClick={() => setFilter(key)}>
            {key === 'all' ? null : <Scr status={key} />}
            {t(`filter.${key}`)} <b>{agents.filter((a) => matches(a.status, key)).length}</b>
          </button>
        ))}
      </div>
      {agents.length === 0 ? (
        <div className="card">
          <Empty title={t('agents.none')}>{t('agents.none_note')}</Empty>
        </div>
      ) : (
        <>
          <div className="pn dsk">
            <div className="atab head">
              <span>{t('agents.col_agent')}</span>
              <span>{t('agents.col_doing')}</span>
              <span>{t('agents.col_station')}</span>
              <span>{t('agents.col_permission')}</span>
              <span style={{ textAlign: 'end' }}>{t('agents.col_usage')}</span>
            </div>
            {shown.map((agent) => {
              const task = state.tasks.find((x) => x.id === agent.currentTaskId);
              return (
                <Link key={agent.id} className="atab" to="/p/$projectId/agents/$agentId" params={{ projectId: id, agentId: agent.id }}>
                  <span className="hd">
                    <Scr status={agent.status} />
                    <Av agent={agent} />
                    <span style={{ minWidth: 0 }}>
                      <b style={{ fontWeight: 500 }}>
                        <bdi>{agent.name}</bdi>
                      </b>{' '}
                      <span className="tag">{t(`role.${agent.role}`)}</span>
                      <span className="sub">{engineName(agent.engine)}</span>
                    </span>
                  </span>
                  <span style={{ minWidth: 0 }}>
                    <span className="clip" style={{ display: 'block' }}>
                      <bdi>{doingNow(agent, state, t)}</bdi>
                    </span>
                    {task ? <span className="sub mono ltr">{task.key}</span> : null}
                  </span>
                  <span>{agent.stageKey ? stageName(state, agent.stageKey, t) : <span className="note">{t('agents.no_station')}</span>}</span>
                  <span>
                    <span className="tag">{t(`mode.${agent.permissionMode}`)}</span>
                  </span>
                  <span className="mono" style={{ textAlign: 'end' }}>
                    {usageText(usageOf(state, agent.id))}
                  </span>
                </Link>
              );
            })}
          </div>
          <div className="pn mob">
            {shown.map((agent) => (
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
            ))}
          </div>
        </>
      )}
    </Page>
  );
}
