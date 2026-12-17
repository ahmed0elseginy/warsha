import type { AgentView, MessageView, ThreadItemRecord } from '@warsha/contracts';
import { Link, useParams } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Markdown } from '../markdown.js';
import { doingNow, liveAgents, openPermissions, openQuestions } from '../derive.js';
import { timeOf } from '../format.js';
import { usePersonName, useProject, useRun, useScope, useSession, useWarsha, useWho } from '../hooks.js';
import { Page } from '../Shell.js';
import { Av, Empty, Icon, Pav, Scr } from '../ui.js';
import { WaitingList } from '../Waiting.js';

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

export function Composer({ agent, taskId = null }: { agent: AgentView; taskId?: string | null }) {
  const { t } = useTranslation();
  const { id } = useProject();
  const { canOperate } = useScope();
  const run = useRun();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    const sent = await run({ type: 'message.send', payload: { projectId: id, agentId: agent.id, body, taskId } });
    if (sent) setText('');
    setBusy(false);
  };
  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <textarea
        rows={1}
        value={text}
        disabled={!canOperate}
        placeholder={canOperate ? t('chat.placeholder', { name: agent.name }) : t('scope.no_operate')}
        aria-label={t('chat.placeholder', { name: agent.name })}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send();
          }
        }}
      />
      <button className="btn primary" disabled={!canOperate || busy || !text.trim()}>
        <Icon name="send" />
        <span className="dsk">{t('chat.send')}</span>
      </button>
    </form>
  );
}

type Entry = { seq: number; at: string } & ({ kind: 'message'; message: MessageView } | { kind: 'reply'; text: string });

function Conversation({ agent }: { agent: AgentView }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { warsha } = useSession();
  const thread = state.threads.find((x) => x.agentId === agent.id && x.taskId === null);
  const items = useWarsha((s) => (thread ? s.items[thread.id] : undefined)) ?? NONE;
  const threadId = thread?.id;
  useEffect(() => {
    if (threadId) void warsha.loadThread(id, threadId).catch(() => undefined);
  }, [warsha, id, threadId]);

  const entries: Entry[] = [
    ...state.messages
      .filter((m) => (m.to.kind === 'agent' && m.to.agentId === agent.id) || (m.from.kind === 'agent' && m.from.agentId === agent.id))
      .map((message): Entry => ({ kind: 'message', seq: message.seq, at: message.at, message })),
    ...items.flatMap((record): Entry[] => (record.item.kind === 'text' ? [{ kind: 'reply', seq: record.seq, at: record.at, text: record.item.text }] : [])),
  ].sort((a, b) => a.seq - b.seq);
  const stick = useStickToEnd(entries.length);
  const nameOf = (agentId: string) => state.agents.find((a) => a.id === agentId)?.name ?? '?';
  const person = usePersonName();
  const who = useWho();

  return (
    <div className="pn g" style={{ gridTemplateRows: 'auto minmax(0,1fr) auto', gap: 0, overflow: 'hidden' }}>
      <header>
        <Scr status={agent.status} />
        <bdi>{agent.name}</bdi>
        <span className="num clip">
          <bdi>{doingNow(agent, state, t)}</bdi>
        </span>
        <Link className="btn sm" to="/p/$projectId/agents/$agentId" params={{ projectId: id, agentId: agent.id }}>
          {t('chat.open_agent')}
        </Link>
      </header>
      <div className="msgs" ref={stick.ref} onScroll={stick.onScroll}>
        {entries.length === 0 ? <Empty title={t('chat.empty', { name: agent.name })}>{agent.role === 'lead' ? t('chat.empty_lead') : t('chat.empty_note')}</Empty> : null}
        {entries.map((entry) => {
          if (entry.kind === 'reply') {
            return (
              <div className="msg" key={`i${entry.seq}`}>
                <Av agent={agent} />
                <div>
                  <div className="who">
                    <bdi>{agent.name}</bdi>
                    <small>{timeOf(entry.at)}</small>
                  </div>
                  <Markdown text={entry.text} />
                </div>
              </div>
            );
          }
          const { message } = entry;
          if (message.from.kind === 'human') {
            // One conversation for everyone: what this person wrote sits on the right, what
            // anyone else wrote carries their name.
            if (person(message.from.personId).you) {
              return (
                <div className="msg me" key={message.id}>
                  <p dir="auto">{message.body}</p>
                </div>
              );
            }
            const name = who(message.from.personId);
            return (
              <div className="msg" key={message.id}>
                <Pav name={name} />
                <div>
                  <div className="who">
                    <bdi>{name}</bdi>
                    <small>{timeOf(message.at)}</small>
                  </div>
                  <p dir="auto">{message.body}</p>
                </div>
              </div>
            );
          }
          if (message.from.kind === 'node') {
            return (
              <div className="msg sys" key={message.id}>
                <span />
                <p dir="auto">
                  {t('chat.workshop')} · {timeOf(message.at)} · {message.body.split('\n')[0]}
                </p>
              </div>
            );
          }
          const sender = state.agents.find((a) => a.id === (message.from.kind === 'agent' ? message.from.agentId : ''));
          return (
            <div className="msg" key={message.id}>
              {sender ? <Av agent={sender} /> : <span />}
              <div>
                <div className="who">
                  <bdi>{sender?.name ?? '?'}</bdi>
                  <small>{timeOf(message.at)}</small>
                </div>
                <p dir="auto">
                  {message.to.kind === 'agent' ? <span className="to">@{nameOf(message.to.agentId)}</span> : null}
                </p>
                <Markdown text={message.body} />
              </div>
            </div>
          );
        })}
        <WaitingList agentId={agent.id} />
      </div>
      <Composer agent={agent} />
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
  const last = (agent: AgentView) => state.messages.findLast((m) => (m.to.kind === 'agent' && m.to.agentId === agent.id) || (m.from.kind === 'agent' && m.from.agentId === agent.id));

  const list = (
    <div className="pn" style={{ alignSelf: 'start' }}>
      <header>
        {t('chat.conversations')}
        <span className="num">{agents.length}</span>
      </header>
      {agents.map((agent) => (
        <Link key={agent.id} className="li" aria-current={selected?.id === agent.id ? 'true' : undefined} to="/p/$projectId/chat/$agentId" params={{ projectId: id, agentId: agent.id }}>
          <Scr status={agent.status} />
          <span className="grow">
            <bdi>{agent.name}</bdi> <span className="tag">{t(`role.${agent.role}`)}</span>
            <span className="sub">
              <bdi>{last(agent)?.body.split('\n')[0] ?? doingNow(agent, state, t)}</bdi>
            </span>
          </span>
          {pending(agent) > 0 ? <span className="count">{pending(agent)}</span> : null}
        </Link>
      ))}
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
