import type { AgentView, ThreadItemRecord, ThreadView } from '@warsha/contracts';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Markdown } from '../markdown.js';
import { confinement, doingNow, stageName, tokensToday, usageOf } from '../derive.js';
import { timeOf, toolSummary as summary, usageText } from '../format.js';
import { useProject, useRun, useScope, useSession, useWarsha } from '../hooks.js';
import { Page } from '../Shell.js';
import { Bot, Dialog, Empty, Icon, Meter, SandboxNote } from '../ui.js';
import { WaitingList } from '../Waiting.js';
import { isErrorLine, problemOf, ProblemCard } from '../problems.js';
import { Composer, useStickToEnd } from './Chat.js';

const NONE: ThreadItemRecord[] = [];

/** What the engine did in a thread, in order. Not a terminal: the record the node keeps. */
function Transcript({ agent, thread }: { agent: AgentView; thread: ThreadView }) {
  const { t } = useTranslation();
  const { id } = useProject();
  const { warsha } = useSession();
  const all = useWarsha((s) => s.items[thread.id]) ?? NONE;
  const items = thread.clearedSeq > 0 ? all.filter((record) => record.seq > thread.clearedSeq) : all;
  const ready = useWarsha((s) => s.status === 'ready');
  useEffect(() => {
    if (ready) void warsha.loadThread(id, thread.id).catch(() => undefined);
  }, [warsha, id, thread.id, ready]);
  const stick = useStickToEnd(items.length);
  let turn = '';
  return (
    <div className="term" ref={stick.ref} onScroll={stick.onScroll}>
      {thread.clearedSeq > 0 ? <div className="dim">{t('agent.cleared')}</div> : null}
      {items.length === 0 ? <div className="dim">{t('agent.no_items')}</div> : null}
      {items.map((record) => {
        const { item } = record;
        const head = record.turnId !== turn ? <div className="dim">{`${timeOf(record.at)}  ─────`}</div> : null;
        turn = record.turnId;
        return (
          <div key={record.seq} style={{ display: 'contents' }}>
            {head}
            {(item.kind === 'text' || item.kind === 'notice') && isErrorLine(item.text, item.kind) ? (
              <div className="bad">✕ {item.text}</div>
            ) : item.kind === 'text' ? (
              <div className="say">
                <Markdown text={item.text} />
              </div>
            ) : item.kind === 'thinking' ? (
              <div className="dim">{item.text}</div>
            ) : item.kind === 'tool_call' ? (
              <div>
                <b>›</b> {item.tool.replace(/^mcp__warsha__/, 'warsha ')} <b>{summary(item.tool, item.input)}</b>
              </div>
            ) : item.kind === 'tool_result' ? (
              <div className={item.ok ? 'res dim' : 'res bad'}>{item.output || (item.ok ? t('agent.ok') : t('agent.failed'))}</div>
            ) : (
              <div className="ask">{item.text}</div>
            )}
          </div>
        );
      })}
      {thread.runningTurnId ? (
        <div className="ask">{t('agent.running')}</div>
      ) : thread.lastOutcome === 'failed' && problemOf(thread.lastError) ? (
        <ProblemCard agent={agent} thread={thread} />
      ) : thread.lastOutcome === 'failed' ? (
        <div className="bad">{thread.lastError}</div>
      ) : null}
    </div>
  );
}

function Side({ agent, thread }: { agent: AgentView; thread: ThreadView | undefined }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canOperate } = useScope();
  const run = useRun();
  const task = state.tasks.find((x) => x.id === (thread?.taskId ?? agent.currentTaskId));
  const usage = usageText(usageOf(state, agent.id));
  const engines = useWarsha((s) => s.engines);
  const box = confinement(agent, state, engines);
  const cap = state.limits.agentTokensPerDay;
  return (
    <div className="g" style={{ alignContent: 'start' }}>
      <WaitingList agentId={agent.id} />
      {task ? (
        <div className="card g" style={{ gap: 8 }}>
          <div className="hd">
            <b style={{ fontWeight: 500, whiteSpace: 'nowrap' }} className="ltr">
              {task.key}
            </b>
            <span className="clip">
              <bdi>{task.title}</bdi>
            </span>
          </div>
          <div className="kv">
            <span>{t('task.stage')}</span>
            <span>{stageName(state, task.stage, t)}</span>
          </div>
          {task.workspace.branch ? (
            <div className="kv">
              <span>{t('task.branch')}</span>
              <span className="mono ltr">{task.workspace.branch}</span>
            </div>
          ) : null}
          {task.workspace.path ? (
            <div className="kv">
              <span>{t('task.folder')}</span>
              <span className="mono ltr">{task.workspace.path}</span>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="card g" style={{ gap: 8 }}>
        <div className="kv">
          <span>{t('form.permission_short')}</span>
          <span>{t(`mode.${agent.permissionMode}`)}</span>
        </div>
        <div className="kv">
          <span>{t('form.station')}</span>
          <span>{agent.stageKey ? stageName(state, agent.stageKey, t) : t('agents.no_station')}</span>
        </div>
        <div className="kv">
          <span>{t('task.sandbox')}</span>
          <span>{box.confined ? t('sandbox.files') : t('sandbox.none')}</span>
        </div>
        {thread && thread.turns > 0 ? (
          <div className="kv">
            <span>{t('sandbox.last_turn')}</span>
            <span>{thread.sandbox === 'files' ? t('sandbox.files') : t('sandbox.none')}</span>
          </div>
        ) : null}
        <div className="kv">
          <span>{t('usage.today')}</span>
          <span className="mono">
            {cap === null ? tokensToday(agent).toLocaleString() : t('usage.of', { spent: tokensToday(agent).toLocaleString(), cap: cap.toLocaleString() })}
          </span>
        </div>
        {cap !== null ? <Meter value={tokensToday(agent)} max={cap} /> : null}
        {usage ? (
          <div className="kv">
            <span>{t('usage.all_time')}</span>
            <span className="mono">{usage}</span>
          </div>
        ) : null}
        {box.confined ? null : <SandboxNote box={box} />}
      </div>
      {task && task.checkpoints.length > 0 ? (
        <div className="pn">
          <header>
            {t('agent.checkpoints')}
            <span className="num">{task.checkpoints.length}</span>
          </header>
          {[...task.checkpoints].reverse().slice(0, 8).map((checkpoint, index) => (
            <div key={checkpoint.ref} className="li static">
              <span className="grow">
                {t('agent.checkpoint', { n: task.checkpoints.length - index })}
                <span className="sub">{timeOf(checkpoint.at)}</span>
              </span>
              <button
                className="btn sm"
                disabled={!canOperate || agent.status === 'working'}
                onClick={() => {
                  if (confirm(t('agent.restore_confirm'))) void run({ type: 'task.restoreCheckpoint', payload: { projectId: id, taskId: task.id, ref: checkpoint.ref } });
                }}
              >
                {t('agent.restore')}
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function AgentDetail() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { agentId } = useParams({ strict: false });
  const { canOperate, isOwner } = useScope();
  const run = useRun();
  const navigate = useNavigate();
  const engines = useWarsha((s) => s.engines?.engines);
  const agent = state.agents.find((a) => a.id === agentId && !a.removed);
  const threads = state.threads.filter((x) => x.agentId === agentId);
  const [picked, setPicked] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [clearing, setClearing] = useState(false);
  if (!agent) {
    return (
      <Page title={t('nav.agents')} back={{ to: 'agents', label: t('nav.agents') }}>
        <div className="card">
          <Empty title={t('agent.gone')} />
        </div>
      </Page>
    );
  }
  const thread = threads.find((x) => x.id === picked) ?? threads.find((x) => x.id === agent.currentThreadId) ?? threads.at(-1);
  const label = (x: ThreadView) => state.tasks.find((task) => task.id === x.taskId)?.key ?? t('agent.general');

  return (
    <Page title={agent.name} back={{ to: 'agents', label: t('nav.agents') }} fill>
      <div className="g cols-side h100" style={{ gridTemplateRows: 'minmax(0,1fr)' }}>
        <div className="g" style={{ gridTemplateRows: 'auto auto minmax(240px,1fr) auto', minHeight: 0, height: '100%' }}>
          <div className="hd">
            <Bot agent={agent} />
            <div style={{ minWidth: 0 }}>
              <div style={{ font: '500 16px/22px var(--f-ui)' }}>
                <bdi>{agent.name}</bdi> <span className="tag">{t(`role.${agent.role}`)}</span>
              </div>
              <div className="note clip mix">
                <span>{engines?.find((e) => e.id === agent.engine)?.name ?? agent.engine} ·</span>
                <bdi>{doingNow(agent, state, t)}</bdi>
              </div>
            </div>
            <span className="end">
              {agent.status === 'working' ? (
                <button className="btn sm" disabled={!canOperate} onClick={() => void run({ type: 'turn.interrupt', payload: { projectId: id, agentId: agent.id } })}>
                  <Icon name="stop" />
                  {t('agent.stop')}
                </button>
              ) : null}
              {canOperate ? (
                <>
                  {isOwner && thread && !thread.runningTurnId ? (
                    <button className="btn sm" onClick={() => setClearing(true)}>
                      {t('agent.clear')}
                    </button>
                  ) : null}
                  <Link className="btn sm" to="/p/$projectId/agents/$agentId/edit" params={{ projectId: id, agentId: agent.id }}>
                    {t('agent.edit')}
                  </Link>
                  <button className="btn sm danger dsk" onClick={() => setRemoving(true)}>
                    {t('agent.remove')}
                  </button>
                </>
              ) : null}
            </span>
          </div>
          <div className="subtabs" role="tablist">
            {threads.length === 0 ? <button className="on">{t('agent.general')}</button> : null}
            {threads.map((x) => (
              <button key={x.id} role="tab" aria-selected={thread?.id === x.id} className={thread?.id === x.id ? 'on' : ''} onClick={() => setPicked(x.id)}>
                <span className="ltr">{label(x)}</span>
                {x.runningTurnId ? <span className="scr working" /> : null}
              </button>
            ))}
          </div>
          {thread ? <Transcript key={thread.id} agent={agent} thread={thread} /> : <div className="term"><div className="dim">{t('agent.no_items')}</div></div>}
          <div className="pn">
            <Composer agent={agent} taskId={thread?.taskId ?? null} />
          </div>
        </div>
        <Side agent={agent} thread={thread} />
      </div>
      {clearing && thread ? (
        <Dialog label={t('agent.clear')} onClose={() => setClearing(false)}>
          <div className="t-heading">{t('agent.clear_title', { name: agent.name })}</div>
          <div className="note">{t('agent.clear_note', { name: agent.name })}</div>
          <div className="hd">
            <button
              className="btn primary"
              onClick={() => {
                void run({ type: 'thread.clear', payload: { projectId: id, threadId: thread.id } }).then(() => setClearing(false));
              }}
            >
              {t('agent.clear')}
            </button>
            <button className="btn" onClick={() => setClearing(false)}>
              {t('form.cancel')}
            </button>
          </div>
        </Dialog>
      ) : null}
      {removing ? (
        <Dialog label={t('agent.remove')} onClose={() => setRemoving(false)}>
          <div className="t-heading">{t('agent.remove_title', { name: agent.name })}</div>
          <div className="note">{t('agent.remove_note')}</div>
          <div className="hd">
            <button
              className="btn primary"
              onClick={() => {
                void run({ type: 'agent.remove', payload: { projectId: id, agentId: agent.id } }).then((done) => {
                  if (done) void navigate({ to: '/p/$projectId/agents', params: { projectId: id } });
                });
              }}
            >
              {t('agent.remove')}
            </button>
            <button className="btn" onClick={() => setRemoving(false)}>
              {t('form.cancel')}
            </button>
          </div>
        </Dialog>
      ) : null}
    </Page>
  );
}
