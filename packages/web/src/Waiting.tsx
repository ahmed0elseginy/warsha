import type { PermissionView, QuestionView } from '@warsha/contracts';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { gateTasks, liveAgents, openPermissions, openQuestions } from './derive.js';
import { ago } from './format.js';
import { useProject, useRun, useScope } from './hooks.js';
import { Av, Empty, Icon, Scr } from './ui.js';

export function QuestionCard({ question }: { question: QuestionView }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canAnswer } = useScope();
  const run = useRun();
  const [own, setOwn] = useState('');
  const [busy, setBusy] = useState(false);
  const agent = state.agents.find((a) => a.id === question.agentId);
  const task = state.tasks.find((x) => x.id === question.taskId);
  const answer = async (text: string) => {
    if (!text.trim() || busy) return;
    setBusy(true);
    await run({ type: 'question.answer', payload: { projectId: id, questionId: question.id, answer: text.trim() } });
    setBusy(false);
  };
  return (
    <div className="card raised g" style={{ gap: 8 }}>
      <div className="hd">
        <Scr status="waiting" />
        {agent ? <Av agent={agent} /> : null}
        <b style={{ fontWeight: 500 }} className="clip">
          {t('waiting.asks', { name: agent?.name ?? '?' })}
        </b>
        {task ? <span className="tag ltr">{task.key}</span> : null}
        <span className="num" style={{ marginInlineStart: 'auto' }}>
          {ago(question.askedAt)}
        </span>
      </div>
      <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        <bdi>{question.text}</bdi>
      </div>
      {question.options.length > 0 ? (
        <div className="row">
          {question.options.map((option, index) => (
            <button key={option} className={index === 0 ? 'btn accent' : 'btn'} disabled={!canAnswer || busy} onClick={() => void answer(option)}>
              <bdi>{option}</bdi>
            </button>
          ))}
        </div>
      ) : null}
      <form
        className="hd"
        onSubmit={(event) => {
          event.preventDefault();
          void answer(own);
        }}
      >
        <input className="inp" value={own} onChange={(event) => setOwn(event.target.value)} placeholder={t('waiting.own_answer')} aria-label={t('waiting.own_answer')} disabled={!canAnswer} />
        <button className="btn" disabled={!canAnswer || busy || !own.trim()}>
          {t('waiting.answer')}
        </button>
      </form>
      {canAnswer ? null : <div className="note">{t('scope.view_only')}</div>}
    </div>
  );
}

export function PermissionCard({ request }: { request: PermissionView }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canAnswer } = useScope();
  const run = useRun();
  const [busy, setBusy] = useState(false);
  const agent = state.agents.find((a) => a.id === request.agentId);
  const decide = async (decision: 'allow' | 'deny') => {
    setBusy(true);
    await run({ type: 'permission.resolve', payload: { projectId: id, requestId: request.id, decision } });
    setBusy(false);
  };
  return (
    <div className="card raised g" style={{ gap: 8 }}>
      <div className="hd">
        <Scr status="waiting" />
        {agent ? <Av agent={agent} /> : null}
        <b style={{ fontWeight: 500 }} className="clip">
          {t('waiting.wants', { name: agent?.name ?? '?', tool: request.tool })}
        </b>
        <span className="num" style={{ marginInlineStart: 'auto' }}>
          {ago(request.requestedAt)}
        </span>
      </div>
      <div className="mono codebox">{request.summary}</div>
      <div className="row">
        <button className="btn accent" disabled={!canAnswer || busy} onClick={() => void decide('allow')}>
          {t('waiting.allow')}
        </button>
        <button className="btn" disabled={!canAnswer || busy} onClick={() => void decide('deny')}>
          {t('waiting.deny')}
        </button>
      </div>
      {canAnswer ? null : <div className="note">{t('scope.view_only')}</div>}
    </div>
  );
}

/** Everything that is stopped until the person acts: questions, approvals, the gate, failures. */
export function WaitingList({ agentId, gate = true }: { agentId?: string; gate?: boolean }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const questions = openQuestions(state).filter((q) => !agentId || q.agentId === agentId);
  const permissions = openPermissions(state).filter((p) => !agentId || p.agentId === agentId);
  const atGate = gate && !agentId ? gateTasks(state) : [];
  const failed = agentId ? [] : liveAgents(state).filter((a) => a.status === 'failed');
  const broken = agentId ? [] : state.tasks.filter((task) => task.workspace.state === 'failed');
  if (questions.length + permissions.length + atGate.length + failed.length + broken.length === 0) {
    return agentId ? null : (
      <div className="card">
        <Empty title={t('waiting.none')}>{t('waiting.none_note')}</Empty>
      </div>
    );
  }
  return (
    <>
      {permissions.map((request) => (
        <PermissionCard key={request.id} request={request} />
      ))}
      {questions.map((question) => (
        <QuestionCard key={question.id} question={question} />
      ))}
      {failed.map((agent) => (
        <Link key={agent.id} className="alert failed" to="/p/$projectId/agents/$agentId" params={{ projectId: id, agentId: agent.id }}>
          <Scr status="failed" />
          <span className="grow">
            <b style={{ fontWeight: 500 }}>
              <bdi>{agent.name}</bdi>
            </b>{' '}
            <bdi>{agent.statusReason ?? t('status.failed')}</bdi>
          </span>
        </Link>
      ))}
      {broken.map((task) => (
        <div key={task.id} className="alert failed" style={{ cursor: 'default' }}>
          <Scr status="failed" />
          <span className="grow">
            <b style={{ fontWeight: 500 }} className="ltr">
              {task.key}
            </b>{' '}
            <bdi>{task.workspace.error}</bdi>
          </span>
        </div>
      ))}
      {atGate.map((task) => (
        <Link key={task.id} className="card raised hd" to="/p/$projectId/review/$taskId" params={{ projectId: id, taskId: task.id }}>
          <Icon name="review" />
          <span className="grow clip">
            <span className="tag ltr">{task.key}</span> <bdi>{task.title}</bdi>
          </span>
          <span className="num">{t(`publish.${task.publish.state}`)}</span>
        </Link>
      ))}
    </>
  );
}
