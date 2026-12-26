import type { AgentView, MessageView, ThreadItemRecord, ThreadView } from '@warsha/contracts';
import { Link, useParams } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Markdown } from '../markdown.js';
import { doingNow, liveAgents, openPermissions, openQuestions } from '../derive.js';
import { dateOf, timeOf, toolSummary } from '../format.js';
import { usePersonName, useProject, useRun, useScope, useSession, useWarsha, useWho } from '../hooks.js';
import { Page } from '../Shell.js';
import { Bot, Dialog, Empty, Icon, Pav } from '../ui.js';
import { WaitingList } from '../Waiting.js';
import { ProblemCard } from '../problems.js';
import { stepsLine, turnsOf, type Turn } from '../chatTurns.js';

const NONE: ThreadItemRecord[] = [];

/** Keeps a scrolling list pinned to its end while new entries arrive, unless the person scrolled up. */
export function useStickToEnd(count: number) {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useEffect(() => {
    const box = ref.current;
    if (box && pinned.current) box.scrollTop = box.scrollHeight;
  }, [count]);
  const onScroll = (): void => {
    const box = ref.current;
    if (box) pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 48;
  };
  return { ref, onScroll };
}

/**
 * Where a person writes to an agent. `large` is the Chat screen's own: a card with the send
 * button inside and the keys under it. The agent page keeps the compact one.
 */
export function Composer({ agent, taskId = null, large = false }: { agent: AgentView; taskId?: string | null; large?: boolean }) {
  const { t } = useTranslation();
  const { id } = useProject();
  const { canOperate } = useScope();
  const shared = useWarsha((s) => (s.node?.people.length ?? 0) > 0);
  const run = useRun();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  // The box grows with what is written, up to its maximum height.
  useEffect(() => {
    const box = area.current;
    if (!box || !large) return;
    box.style.height = 'auto';
    box.style.height = `${box.scrollHeight}px`;
  }, [text, large]);
  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    const sent = await run({ type: 'message.send', payload: { projectId: id, agentId: agent.id, body, taskId } });
    if (sent) setText('');
    setBusy(false);
  };
  const field = (
    <textarea
      ref={area}
      rows={large ? 2 : 1}
      value={text}
      disabled={!canOperate}
      dir="auto"
      placeholder={canOperate ? t('chat.placeholder', { name: agent.name }) : t('scope.no_operate')}
      aria-label={t('chat.placeholder', { name: agent.name })}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        // On a touch keyboard Enter is the only way to a new line, so there the button sends.
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !window.matchMedia('(pointer: coarse)').matches) {
          event.preventDefault();
          void send();
        }
      }}
    />
  );
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    void send();
  };
  if (!large) {
    return (
      <form className="composer" onSubmit={submit}>
        {field}
        <button className="btn primary" disabled={!canOperate || busy || !text.trim()}>
          <Icon name="send" />
          <span className="dsk">{t('chat.send')}</span>
        </button>
      </form>
    );
  }
  return (
    <div className="dock">
      <form className="composer-card" onSubmit={submit}>
        {field}
        <button className="send" disabled={!canOperate || busy || !text.trim()} aria-label={t('chat.send')}>
          <Icon name="up" />
        </button>
      </form>
      <div className="dock-hint dsk">
        <span>
          <kbd>Enter</kbd> {t('chat.key_send')}
        </span>
        <span>
          <kbd>Shift</kbd> <kbd>Enter</kbd> {t('chat.key_line')}
        </span>
        {shared ? <span className="end">{t('chat.shared')}</span> : null}
      </div>
    </div>
  );
}

type Entry = { seq: number; at: string } & ({ kind: 'message'; message: MessageView } | { kind: 'turn'; turn: Turn });

const toolName = (tool: string): string => tool.replace(/^mcp__warsha__/, 'warsha ').replace(/^mcp__([^_]+)__/, '$1 ');

function Steps({ calls }: { calls: Turn['calls'] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (calls.length === 0) return null;
  const failed = calls.some((c) => c.ok === false);
  return (
    <div className={open ? 'steps open' : 'steps'}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="dev" />
        <span className="grow">{stepsLine(calls, t)}</span>
        {failed ? <span className="bad-text">{t('chat.steps_failed')}</span> : null}
        <span className="chev">
          <Icon name="down" />
        </span>
      </button>
      {open ? (
        <ol className="ltr">
          {calls.map((call) => (
            <li key={call.callId || `${call.tool}${call.input}`}>
              <span className={call.ok === false ? 'bad-text' : call.ok ? 'ok-text' : 'dim-text'}>{call.ok === false ? '✕' : call.ok ? '✓' : '·'}</span>
              <span className="tool">{toolName(call.tool)}</span>
              <b title={toolSummary(call.tool, call.input)}>{toolSummary(call.tool, call.input)}</b>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

function seconds(from: string, to: string): number {
  return Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000));
}

function Reply({ agent, thread, turn, last }: { agent: AgentView; thread: ThreadView; turn: Turn; last: boolean }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canOperate } = useScope();
  const run = useRun();
  const [copied, setCopied] = useState(false);
  const running = thread.runningTurnId === turn.turnId;
  const asked = state.messages.findLast((m) => m.deliveredInTurn === turn.turnId && m.from.kind === 'human');
  const task = state.tasks.find((x) => x.id === thread.taskId);
  const text = turn.texts.join('\n\n');
  const lastCall = turn.calls.at(-1);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  if (!running && turn.texts.length === 0 && turn.calls.length === 0 && turn.notices.length === 0) return null;
  return (
    <div className={last ? 'reply last' : 'reply'}>
      <Bot agent={{ id: agent.id, role: agent.role, status: running ? 'working' : 'idle' }} />
      <div className="reply-body">
        <div className="who">
          <b>
            <bdi>{agent.name}</bdi>
          </b>
          <span className="mono">{timeOf(turn.at)}</span>
          {task ? <span className="chip-key ltr">{task.key}</span> : null}
        </div>
        <Steps calls={turn.calls} />
        {text ? <Markdown text={text} /> : null}
        {turn.notices.map((notice, k) => (
          <div key={k} className="note" dir="auto">
            {notice}
          </div>
        ))}
        {running ? (
          <div className="working">
            <span className="scan" aria-hidden="true" />
            <span className="clip">
              {t('chat.working')}
              {lastCall ? ` · ${toolSummary(lastCall.tool, lastCall.input)}` : ''} · {seconds(turn.at, new Date(now).toISOString())}s
            </span>
          </div>
        ) : (
          <div className="under">
            {text ? (
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(text).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  });
                }}
              >
                <Icon name="copy" />
                {copied ? t('md.copied') : t('md.copy')}
              </button>
            ) : null}
            {asked && canOperate ? (
              <button type="button" onClick={() => void run({ type: 'message.send', payload: { projectId: id, agentId: agent.id, body: asked.body, taskId: thread.taskId } })}>
                <Icon name="retry" />
                {t('chat.ask_again')}
              </button>
            ) : null}
            <span className="meta mono">{seconds(turn.at, turn.endAt)}s</span>
          </div>
        )}
      </div>
    </div>
  );
}

function Conversation({ agent }: { agent: AgentView }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { warsha } = useSession();
  const thread = state.threads.find((x) => x.agentId === agent.id && x.taskId === null);
  const items = useWarsha((s) => (thread ? s.items[thread.id] : undefined)) ?? NONE;
  const threadId = thread?.id;
  // Read once the node can be asked: opened while it is out of reach, the history comes when it is back.
  const ready = useWarsha((s) => s.status === 'ready');
  useEffect(() => {
    if (threadId && ready) void warsha.loadThread(id, threadId).catch(() => undefined);
  }, [warsha, id, threadId, ready]);
  const cleared = thread?.clearedSeq ?? 0;

  const entries: Entry[] = [
    ...state.messages
      .filter((m) => (m.to.kind === 'agent' && m.to.agentId === agent.id) || (m.from.kind === 'agent' && m.from.agentId === agent.id))
      .map((message): Entry => ({ kind: 'message', seq: message.seq, at: message.at, message })),
    ...turnsOf(items.filter((record) => record.seq > cleared)).map((turn): Entry => ({ kind: 'turn', seq: turn.seq, at: turn.at, turn })),
  ]
    .filter((entry) => entry.seq > cleared)
    .sort((a, b) => a.seq - b.seq);
  const stick = useStickToEnd(entries.length + items.length);
  const nameOf = (agentId: string) => state.agents.find((a) => a.id === agentId)?.name ?? '?';
  const person = usePersonName();
  const who = useWho();
  const { isOwner, canOperate } = useScope();
  const run = useRun();
  const [clearing, setClearing] = useState(false);
  const lastTurn = entries.findLast((e) => e.kind === 'turn');
  const today = dateOf(new Date().toISOString());

  const rows: ReactNode[] = [];
  let day = '';
  for (const entry of entries) {
    const date = dateOf(entry.at);
    if (date !== day) {
      day = date;
      rows.push(
        <div className="day mono" key={`d${entry.seq}`}>
          {date === today ? t('chat.today') : date}
        </div>,
      );
    }
    if (entry.kind === 'turn') {
      if (thread) rows.push(<Reply key={`t${entry.turn.turnId}`} agent={agent} thread={thread} turn={entry.turn} last={entry === lastTurn} />);
      continue;
    }
    const { message } = entry;
    if (message.from.kind === 'human') {
      // One conversation for everyone: what this person wrote sits on the right, what anyone
      // else wrote carries their name.
      if (person(message.from.personId).you) {
        rows.push(
          <div className="mine" key={message.id}>
            <p dir="auto">{message.body}</p>
            <small className="mono">{timeOf(message.at)}</small>
          </div>,
        );
        continue;
      }
      const name = who(message.from.personId);
      rows.push(
        <div className="mate" key={message.id}>
          <div className="who">
            <Pav name={name} />
            <bdi>{name}</bdi>
            <span className="mono">{timeOf(message.at)}</span>
          </div>
          <p dir="auto">{message.body}</p>
        </div>,
      );
      continue;
    }
    if (message.from.kind === 'node') {
      rows.push(
        <div className="sysline" key={message.id} dir="auto">
          {t('chat.workshop')} · {timeOf(message.at)} · {message.body.split('\n')[0]}
        </div>,
      );
      continue;
    }
    const sender = state.agents.find((a) => a.id === (message.from.kind === 'agent' ? message.from.agentId : ''));
    rows.push(
      <div className="reply" key={message.id}>
        {sender ? <Bot agent={{ id: sender.id, role: sender.role, status: 'idle' }} /> : <span />}
        <div className="reply-body">
          <div className="who">
            <b>
              <bdi>{sender?.name ?? '?'}</bdi>
            </b>
            {message.to.kind === 'agent' ? <span className="to">{document.documentElement.dir === 'rtl' ? '←' : '→'} {nameOf(message.to.agentId)}</span> : null}
            <span className="mono">{timeOf(message.at)}</span>
          </div>
          <Markdown text={message.body} />
        </div>
      </div>,
    );
  }

  return (
    <div className="convo">
      <header className="convo-top">
        <Bot agent={agent} />
        <div className="grow">
          <div className="name">
            <bdi>{agent.name}</bdi> <span className="tag">{t(`role.${agent.role}`)}</span>
          </div>
          <div className="doing clip">
            <span className={`dot ${agent.status}`} />
            <bdi>{doingNow(agent, state, t)}</bdi>
          </div>
        </div>
        {isOwner && canOperate && thread && !thread.runningTurnId && entries.length > 0 ? (
          <button className="btn sm" onClick={() => setClearing(true)}>
            {t('agent.clear')}
          </button>
        ) : null}
        <Link className="btn sm dsk" to="/p/$projectId/agents/$agentId" params={{ projectId: id, agentId: agent.id }}>
          {t('chat.open_agent')}
        </Link>
      </header>
      {clearing && thread ? (
        <Dialog label={t('agent.clear')} onClose={() => setClearing(false)}>
          <div className="t-heading">{t('agent.clear_title', { name: agent.name })}</div>
          <div className="note">{t('agent.clear_note', { name: agent.name })}</div>
          <div className="hd">
            <button className="btn primary" onClick={() => void run({ type: 'thread.clear', payload: { projectId: id, threadId: thread.id } }).then(() => setClearing(false))}>
              {t('agent.clear')}
            </button>
            <button className="btn" onClick={() => setClearing(false)}>
              {t('form.cancel')}
            </button>
          </div>
        </Dialog>
      ) : null}
      <div className="convo-scroll" ref={stick.ref} onScroll={stick.onScroll}>
        <div className="convo-col">
          {cleared > 0 ? <div className="sysline">{t('agent.cleared')}</div> : null}
          {entries.length === 0 ? <Empty title={t('chat.empty', { name: agent.name })}>{agent.role === 'lead' ? t('chat.empty_lead') : t('chat.empty_note')}</Empty> : null}
          {rows}
          {thread?.runningTurnId && !entries.some((e) => e.kind === 'turn' && e.turn.turnId === thread.runningTurnId) ? (
            <div className="reply">
              <Bot agent={{ id: agent.id, role: agent.role, status: 'working' }} />
              <div className="reply-body">
                <div className="who">
                  <b>
                    <bdi>{agent.name}</bdi>
                  </b>
                </div>
                <div className="working">
                  <span className="scan" aria-hidden="true" />
                  {t('chat.working')}
                </div>
              </div>
            </div>
          ) : null}
          {thread ? <ProblemCard agent={agent} thread={thread} /> : null}
          <WaitingList agentId={agent.id} />
        </div>
      </div>
      <Composer agent={agent} large />
    </div>
  );
}

export function Chat() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { agentId } = useParams({ strict: false });
  const agents = [...liveAgents(state)].sort((a, b) => Number(b.role === 'lead') - Number(a.role === 'lead'));
  const selected = agents.find((a) => a.id === agentId) ?? (agentId ? undefined : agents[0]);
  const pending = (agent: AgentView) => openQuestions(state).filter((q) => q.agentId === agent.id).length + openPermissions(state).filter((p) => p.agentId === agent.id).length;
  const clearedAt = (agent: AgentView) => state.threads.find((x) => x.agentId === agent.id && x.taskId === null)?.clearedSeq ?? 0;
  const last = (agent: AgentView) =>
    state.messages.findLast((m) => m.seq > clearedAt(agent) && ((m.to.kind === 'agent' && m.to.agentId === agent.id) || (m.from.kind === 'agent' && m.from.agentId === agent.id)));

  const list = (
    <div className="pn" style={{ alignSelf: 'start' }}>
      <header>
        {t('chat.conversations')}
        <span className="num">{agents.length}</span>
      </header>
      {agents.map((agent) => {
        const latest = last(agent);
        return (
          <Link key={agent.id} className="li conv" aria-current={selected?.id === agent.id ? 'true' : undefined} to="/p/$projectId/chat/$agentId" params={{ projectId: id, agentId: agent.id }}>
            <Bot agent={agent} />
            <span className="grow">
              <bdi>{agent.name}</bdi> <span className="tag">{t(`role.${agent.role}`)}</span>
              <span className="sub">
                <bdi>{agent.status === 'idle' && latest ? latest.body.split('\n')[0] : doingNow(agent, state, t)}</bdi>
              </span>
            </span>
            {pending(agent) > 0 ? <span className="count">{pending(agent)}</span> : latest ? <span className="when mono">{timeOf(latest.at)}</span> : null}
          </Link>
        );
      })}
    </div>
  );

  if (agents.length === 0) {
    return (
      <Page title={t('nav.chat')}>
        <div className="card">
          <Empty title={t('agents.none')}>
            <Link className="btn primary" to="/p/$projectId/agents/new" params={{ projectId: id }}>
              {t('agents.add')}
            </Link>
          </Empty>
        </div>
      </Page>
    );
  }
  // On a phone the list and the conversation are two screens; on a desktop they sit side by side.
  return (
    <Page title={agentId && selected ? selected.name : t('nav.chat')} back={agentId ? { to: 'chat', label: t('nav.chat') } : undefined} fill>
      <div className="g cols-list h100">
        <div className={agentId ? 'dsk' : ''}>{list}</div>
        {selected ? (
          <div className={agentId ? 'g' : 'g dsk'} style={{ gridTemplateRows: 'minmax(0,1fr)' }}>
            <Conversation key={selected.id} agent={selected} />
          </div>
        ) : null}
      </div>
    </Page>
  );
}
