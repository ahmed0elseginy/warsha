import type { AgentView, PermissionView, QuestionView, TaskView } from '@warsha/contracts';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { gateTasks, heldAgents, heldTasks, holdText, liveAgents, openPermissions, openQuestions, stageName, strandedTasks } from './derive.js';
import { ago } from './format.js';
import { useProject, useRun, useScope } from './hooks.js';
import { InlineCode, Markdown } from './markdown.js';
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
    <div className="card raised g ask" style={{ gap: 8 }}>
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
      <Markdown text={question.text} />
      {question.options.length > 0 ? (
        <div className="row">
          {question.options.map((option, index) => (
            <button key={option} className={index === 0 ? 'btn accent' : 'btn'} disabled={!canAnswer || busy} onClick={() => void answer(option)}>
              <bdi>
                <InlineCode text={option} />
              </bdi>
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

/**
 * Gives every agent of the project full access, or puts them all back to asking. Only the
 * owner may give full access, so only the owner sees it.
 */
export function AllowAllButton() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canOperate, isOwner } = useScope();
  const run = useRun();
  const [busy, setBusy] = useState(false);
  const agents = liveAgents(state);
  if (!canOperate || !isOwner || agents.length === 0) return null;
  const asking = agents.filter((a) => a.permissionMode !== 'full-access');
  const allowed = asking.length === 0;
  const change = async () => {
    if (!allowed && !confirm(t('waiting.allow_all_confirm'))) return;
    setBusy(true);
    const permissionMode = allowed ? 'supervised' : 'full-access';
    for (const agent of allowed ? agents : asking) await run({ type: 'agent.update', payload: { projectId: id, agentId: agent.id, patch: { permissionMode } } });
    setBusy(false);
  };
  return (
    <button className="btn sm" disabled={busy} onClick={() => void change()}>
      {t(allowed ? 'waiting.ask_again' : 'waiting.allow_all')}
    </button>
  );
}

export function PermissionCard({ request }: { request: PermissionView }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canAnswer, canOperate, isOwner } = useScope();
  const run = useRun();
  const [busy, setBusy] = useState(false);
  const agent = state.agents.find((a) => a.id === request.agentId);
  const decide = async (decision: 'allow' | 'deny') => {
    setBusy(true);
    await run({ type: 'permission.resolve', payload: { projectId: id, requestId: request.id, decision } });
    setBusy(false);
  };
  // Full access also allows what this agent is already waiting on, this request included.
  const always = async () => {
    setBusy(true);
    await run({ type: 'agent.update', payload: { projectId: id, agentId: request.agentId, patch: { permissionMode: 'full-access' } } });
    setBusy(false);
  };
  return (
    <div className="card raised g ask" style={{ gap: 8 }}>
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
        {canOperate && isOwner && agent ? (
          <button className="btn" disabled={busy} title={t('mode_note.full-access')} onClick={() => void always()}>
            {t('waiting.always', { name: agent.name })}
          </button>
        ) : null}
        <button className="btn" disabled={!canAnswer || busy} onClick={() => void decide('deny')}>
          {t('waiting.deny')}
        </button>
      </div>
      {canAnswer ? null : <div className="note">{t('scope.view_only')}</div>}
    </div>
  );
}

/** An agent the breaker stopped. Releasing it is a decision, so it asks for operate. */
export function HeldAgentCard({ agent, link = true }: { agent: AgentView; link?: boolean }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canOperate } = useScope();
  const run = useRun();
  const [busy, setBusy] = useState(false);
  const tokens = agent.hold?.reason !== 'failures';
  return (
    <div className="card raised g ask" style={{ gap: 8 }}>
      <div className="hd">
        <Scr status="waiting" />
        <Av agent={agent} />
        <b style={{ fontWeight: 500 }} className="clip">
          {t('hold.title', { name: agent.name })}
        </b>
        <span className="num" style={{ marginInlineStart: 'auto' }}>
          {agent.hold ? ago(agent.hold.at) : ''}
        </span>
      </div>
      <div>
        <bdi>{holdText(agent, state, t)}</bdi>
      </div>
      <div className="note">{tokens ? t('hold.tokens_note') : t('hold.failures_note')}</div>
      <div className="row">
        <button
          className="btn accent"
          disabled={!canOperate || busy}
          onClick={() => {
            setBusy(true);
            void run({ type: 'agent.release', payload: { projectId: id, agentId: agent.id } }).then(() => setBusy(false));
          }}
        >
          {tokens ? t('hold.release_today') : t('hold.release')}
        </button>
        {link ? (
          <Link className="btn" to="/p/$projectId/agents/$agentId" params={{ projectId: id, agentId: agent.id }}>
            {t('chat.open_agent')}
          </Link>
        ) : null}
      </div>
      {canOperate ? null : <div className="note">{t('scope.no_operate')}</div>}
    </div>
  );
}

export function HeldTaskCard({ task }: { task: TaskView }) {
  const { t } = useTranslation();
  const { id } = useProject();
  const { canOperate } = useScope();
  const run = useRun();
  const [busy, setBusy] = useState(false);
  return (
    <div className="card raised g ask" style={{ gap: 8 }}>
      <div className="hd">
        <Scr status="waiting" />
        <span className="tag ltr">{task.key}</span>
        <b style={{ fontWeight: 500 }} className="clip">
          <bdi>{task.title}</bdi>
        </b>
      </div>
      <div>{t('hold.task', { key: task.key, count: task.sendBacks })}</div>
      {task.sentBack ? (
        <div className="note">
          <bdi>{task.sentBack.reason}</bdi>
        </div>
      ) : null}
      <div className="row">
        <button
          className="btn accent"
          disabled={!canOperate || busy}
          onClick={() => {
            setBusy(true);
            void run({ type: 'task.release', payload: { projectId: id, taskId: task.id } }).then(() => setBusy(false));
          }}
        >
          {t('hold.release_task')}
        </button>
        <Link className="btn" to="/p/$projectId/tasks" params={{ projectId: id }}>
          {t('nav.tasks')}
        </Link>
      </div>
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
  const failed = agentId ? [] : liveAgents(state).filter((a) => a.status === 'failed' && !a.hold);
  const broken = agentId ? [] : state.tasks.filter((task) => task.workspace.state === 'failed');
  const held = heldAgents(state).filter((a) => !agentId || a.id === agentId);
  const stuck = agentId ? [] : heldTasks(state);
  const stranded = agentId ? [] : strandedTasks(state);
  if (questions.length + permissions.length + atGate.length + failed.length + broken.length + held.length + stuck.length + stranded.length === 0) {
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
      {held.map((agent) => (
        <HeldAgentCard key={agent.id} agent={agent} link={!agentId} />
      ))}
      {stuck.map((task) => (
        <HeldTaskCard key={task.id} task={task} />
      ))}
      {stranded.map((task) => (
        <div key={task.id} className="card raised g ask" style={{ gap: 8 }}>
          <div className="hd">
            <Scr status="waiting" />
            <span className="tag ltr">{task.key}</span>
            <b style={{ fontWeight: 500 }} className="clip">
              <bdi>{task.title}</bdi>
            </b>
          </div>
          <div>{t('stranded.note', { stage: stageName(state, task.stage, t) })}</div>
          <div className="row">
            <Link className="btn accent" to="/p/$projectId/agents/new" params={{ projectId: id }}>
              {t('stranded.add')}
            </Link>
            <Link className="btn" to="/p/$projectId/tasks" params={{ projectId: id }}>
              {t('stranded.move')}
            </Link>
          </div>
        </div>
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
          <span className="grow clip mix">
            <span className="tag ltr">{task.key}</span>
            <bdi>{task.title}</bdi>
          </span>
          <span className="num">{t(`publish.${task.publish.state}`)}</span>
        </Link>
      ))}
    </>
  );
}
