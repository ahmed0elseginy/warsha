import type { FiringView, HookSource, OnWake, ProjectState, Schedule, TriggerView } from '@warsha/contracts';
import { nextDue } from '@warsha/model';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import i18n, { type TFunction } from 'i18next';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { liveAgents } from '../derive.js';
import { dateOf, timeOf } from '../format.js';
import { useProject, useRun, useScope, useSession, useWarsha } from '../hooks.js';
import { Page } from '../Shell.js';
import { useToasts } from '../toast.js';
import { Empty, Mini, Scr, Toggle } from '../ui.js';

type Every = Schedule['every'];
const EVERY: Every[] = ['once', 'day', 'weekdays', 'week', 'hour'];

const locale = (): string => (i18n.language === 'ar' ? 'ar-u-nu-latn' : 'en');
const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** YYYY-MM-DD on this device's calendar, not in UTC. */
const localDate = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function weekdayName(day: number): string {
  // 4 January 2026 is a Sunday.
  return new Intl.DateTimeFormat(locale(), { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 0, 4 + day)));
}

/** "Weekdays at 08:00", in the reader's language, with the zone when it is not the reader's own. */
function describe(schedule: Schedule, t: TFunction): string {
  const { every, at } = schedule;
  let text: string;
  if (every === 'once') text = t('triggers.every_once', { date: schedule.date ? dateOf(`${schedule.date}T12:00:00Z`) : '', time: at });
  else if (every === 'week') text = t('triggers.every_week', { day: weekdayName(schedule.weekday ?? 0), time: at });
  else if (every === 'hour') text = t('triggers.every_hour', { minute: at.slice(3) });
  else text = t(`triggers.every_${every}`, { time: at });
  return schedule.timeZone === browserZone() ? text : t('triggers.in_zone', { when: text, zone: schedule.timeZone });
}

/** "Monday 08:00", or "today 08:00". */
function soon(date: Date, today: string): string {
  const iso = date.toISOString();
  if (date.toDateString() === new Date().toDateString()) return `${today} ${timeOf(iso)}`;
  const day = new Intl.DateTimeFormat(locale(), { weekday: 'long' }).format(date);
  return Date.now() + 6 * 86_400_000 > date.getTime() ? `${day} ${timeOf(iso)}` : `${dateOf(iso)} ${timeOf(iso)}`;
}

/** A webhook's secret, kept in this page's memory only: shown once, gone on reload. */
const revealed = new Map<string, string>();

/** What kind of trigger, and when or from where, in a line. */
function whenOf(trigger: TriggerView, t: TFunction): string {
  return trigger.hook ? t('triggers.hook_kind', { source: t(`triggers.source.${trigger.hook.source}`) }) : describe(trigger.schedule, t);
}

function nextOf(trigger: TriggerView): Date | null {
  if (trigger.paused || trigger.kind !== 'schedule') return null;
  const since = [trigger.activeSince, trigger.lastScheduledFor, new Date().toISOString()].filter((x): x is string => x !== null).sort().at(-1)!;
  return nextDue(trigger.schedule, new Date(since));
}

function agentName(state: ProjectState, agentId: string): string | null {
  return state.agents.find((a) => a.id === agentId && !a.removed)?.name ?? null;
}

function firingStatus(firing: FiringView): 'done' | 'failed' | 'waiting' | null {
  if (firing.outcome === 'ran' || firing.outcome === 'late') return 'done';
  if (firing.outcome === 'waiting') return 'waiting';
  return firing.outcome === 'blocked' || firing.outcome === 'refused' ? 'failed' : null;
}

/** A waiting delivery's reason reads differently from a schedule that was skipped. */
const reasonKey = (firing: FiringView): string => (firing.outcome === 'waiting' && firing.reason === 'still_going' ? 'waits_still_going' : firing.reason);

/** The address to give the service: the relay's, the node's name there, and the webhook's id. */
function useHookAddress(hookId: string): string | null {
  const { client } = useSession();
  const url = useWarsha((s) => s.node?.relay.url);
  const [route, setRoute] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (url) void client.query('relay.status', {}).then((status) => live && setRoute(status.route), () => undefined);
    return () => {
      live = false;
    };
  }, [client, url]);
  return url && route ? `${url.replace(/\/+$/, '')}/w/${route}/${hookId}` : null;
}

/** A webhook: its deliveries, how to set it up at the service, and who may start work. */
function HookDetail({ trigger, actions }: { trigger: TriggerView; actions: React.ReactNode }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canOperate, isOwner } = useScope();
  // Deciding on a waiting call is a Member's; the hook's rules are the owner's.
  const canEdit = canOperate && isOwner;
  const { client } = useSession();
  const run = useRun();
  const push = useToasts((s) => s.push);
  const hook = trigger.hook!;
  const address = useHookAddress(hook.id);
  const relayUrl = useWarsha((s) => s.node?.relay.url);
  const [secret, setSecret] = useState<string | null>(revealed.get(trigger.id) ?? null);
  const name = agentName(state, trigger.agentId) ?? t('triggers.an_agent');
  const ref = { projectId: id, triggerId: trigger.id };
  const meta = [whenOf(trigger, t), t('triggers.to', { name }), trigger.paused ? t('triggers.paused') : null].filter(Boolean).join(' · ');
  const deliveries = [...trigger.firings].reverse();
  const today = deliveries.filter((f) => new Date(f.at).toDateString() === new Date().toDateString()).length;

  const newSecret = async () => {
    if (hook.hasSecret && !confirm(t('triggers.hook.new_secret_confirm'))) return;
    try {
      const result = await client.query('trigger.secret', ref);
      revealed.set(trigger.id, result.secret);
      setSecret(result.secret);
    } catch (error) {
      push(error instanceof Error ? error.message : String(error), 'error');
    }
  };
  const copy = (text: string) => void navigator.clipboard?.writeText(text).then(() => push(t('triggers.hook.copied'), 'info'), () => undefined);
  const rules = (next: { members?: boolean; others?: boolean }) =>
    void run({ type: 'trigger.edit_hook', payload: { ...ref, name: trigger.name, agentId: trigger.agentId, message: trigger.message, members: hook.members, others: hook.others, ...next } });
  const decide = (deliveryId: string, decision: 'start' | 'ignore') => void run({ type: 'trigger.delivery', payload: { ...ref, deliveryId, decision } });

  return (
    <div className="g" style={{ alignContent: 'start' }}>
      <div className="hd" style={{ flexWrap: 'wrap', rowGap: 8 }}>
        <div style={{ minWidth: 0, flex: '1 1 260px' }}>
          <div style={{ font: '500 16px/22px var(--f-ui)', overflowWrap: 'anywhere' }}>
            <bdi>{trigger.name}</bdi>
          </div>
          <div className="note">{meta}</div>
        </div>
        <span className="end dsk">{actions}</span>
      </div>
      <div className="g one hook">
        <div className="g" style={{ alignContent: 'start' }}>
          <div className="pn">
            <header>
              {t('triggers.hook.deliveries')}
              <span className="num">{t('triggers.hook.today', { count: today })}</span>
            </header>
            {deliveries.length === 0 ? (
              <div className="li static note" style={{ whiteSpace: 'normal' }}>
                {t('triggers.hook.none')}
              </div>
            ) : null}
            {deliveries.map((firing, index) => {
              const d = firing.delivery;
              const said = t(`triggers.reason.${reasonKey(firing)}`, { name, from: d?.from ?? '' });
              return (
                <div key={`${firing.at}:${index}`} className="li static" style={{ flexWrap: 'wrap' }}>
                  <Scr status={firingStatus(firing)} />
                  <span className="grow">
                    <bdi>{d?.summary ?? said}</bdi>
                    {d?.from ? <span className="note"> · {d.from}</span> : null}
                    <span className="sub" style={{ whiteSpace: 'normal' }}>
                      {soon(new Date(firing.at), t('memory.today'))} · {said}
                    </span>
                  </span>
                  {firing.outcome === 'waiting' && d && canOperate ? (
                    <span className="end">
                      <button className="btn sm primary" onClick={() => decide(d.id, 'start')}>
                        {t('triggers.hook.start')}
                      </button>
                      <button className="btn sm" onClick={() => decide(d.id, 'ignore')}>
                        {t('triggers.hook.ignore')}
                      </button>
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
          <div className="card mem" dir="auto">
            {trigger.message}
          </div>
        </div>
        <div className="g" style={{ alignContent: 'start' }}>
          <div className="pn">
            <header>{t(`triggers.hook.set_up_${hook.source}`)}</header>
            <div className="li static" style={{ flexWrap: 'wrap' }}>
              <span className="grow">
                {t('triggers.hook.address')}
                <span className="sub mono ltr" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                  {address ?? (relayUrl ? t('triggers.hook.relay_offline') : t('triggers.hook.no_relay'))}
                </span>
              </span>
              {address ? (
                <button className="btn sm" onClick={() => copy(address)}>
                  {t('triggers.hook.copy')}
                </button>
              ) : null}
            </div>
            <div className="li static" style={{ flexWrap: 'wrap' }}>
              <span className="grow">
                {t('triggers.hook.secret')}
                <span className="sub mono ltr" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                  {secret ?? (hook.hasSecret ? t('triggers.hook.secret_kept') : t('triggers.hook.secret_none'))}
                </span>
              </span>
              {secret ? (
                <button className="btn sm" onClick={() => copy(secret)}>
                  {t('triggers.hook.copy')}
                </button>
              ) : canEdit ? (
                <button className={hook.hasSecret ? 'btn sm' : 'btn sm primary'} onClick={() => void newSecret()}>
                  {hook.hasSecret ? t('triggers.hook.new_secret') : t('triggers.hook.make_secret')}
                </button>
              ) : null}
            </div>
            <div className="li static">
              <span className="grow">{t('triggers.hook.content_type')}</span>
              <span className="mono ltr">application/json</span>
            </div>
          </div>
          <div className="pn">
            <header>{t('triggers.hook.who')}</header>
            <div className="li static">
              <span className="grow">
                {t(`triggers.hook.members_${hook.source}`)}
                <span className="sub">{t('triggers.hook.members_note')}</span>
              </span>
              <Toggle on={hook.members} disabled={!canEdit} onChange={(next) => rules({ members: next })} label={t(`triggers.hook.members_${hook.source}`)} />
            </div>
            {hook.source === 'github' ? (
              <div className="li static">
                <span className="grow">
                  {t('triggers.hook.others')}
                  <span className="sub">{t('triggers.hook.others_note')}</span>
                </span>
                <Toggle on={hook.others} disabled={!canEdit} onChange={(next) => rules({ others: next })} label={t('triggers.hook.others')} />
              </div>
            ) : null}
          </div>
          <div className="note">{t('triggers.hook.note')}</div>
        </div>
      </div>
      {actions ? <div className="hd mob">{actions}</div> : null}
    </div>
  );
}

function TriggerDetail({ trigger }: { trigger: TriggerView }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  // Triggers start work by themselves: they are the owner's.
  const { canOperate: operate, isOwner } = useScope();
  const canOperate = operate && isOwner;
  const run = useRun();
  const navigate = useNavigate();
  const push = useToasts((s) => s.push);
  const name = agentName(state, trigger.agentId) ?? t('triggers.an_agent');
  const next = nextOf(trigger);
  const meta = [whenOf(trigger, t), t('triggers.to', { name }), trigger.paused ? t('triggers.paused') : next ? t('triggers.next', { when: soon(next, t('memory.today')) }) : t('triggers.done')].join(' · ');
  const ref = { projectId: id, triggerId: trigger.id };
  const actions = canOperate ? (
    <>
      {trigger.kind === 'schedule' ? (
        <button className="btn sm" onClick={() => void run({ type: 'trigger.run', payload: ref })}>
          {t('triggers.run_now')}
        </button>
      ) : null}
      <button className="btn sm" onClick={() => void run({ type: 'trigger.pause', payload: { ...ref, paused: !trigger.paused } })}>
        {trigger.paused ? t('triggers.resume') : t('triggers.pause')}
      </button>
      <Link className="btn sm" to="/p/$projectId/triggers/$triggerId/edit" params={ref}>
        {t('triggers.edit')}
      </Link>
      <button
        className="btn sm danger"
        onClick={() =>
          void run({ type: 'trigger.remove', payload: ref }).then((done) => {
            if (!done) return;
            push(t('triggers.removed'), 'info');
            void navigate({ to: '/p/$projectId/triggers', params: { projectId: id } });
          })
        }
      >
        {t('triggers.remove')}
      </button>
    </>
  ) : null;
  if (trigger.hook) return <HookDetail trigger={trigger} actions={actions} />;
  const firings = [...trigger.firings].reverse();
  return (
    <div className="g" style={{ alignContent: 'start' }}>
      <div className="hd" style={{ flexWrap: 'wrap', rowGap: 8 }}>
        <div style={{ minWidth: 0, flex: '1 1 260px' }}>
          <div style={{ font: '500 16px/22px var(--f-ui)', overflowWrap: 'anywhere' }}>
            <bdi>{trigger.name}</bdi>
          </div>
          <div className="note">{meta}</div>
        </div>
        <span className="end dsk">{actions}</span>
      </div>
      <div className="card mem" dir="auto">
        {trigger.message}
      </div>
      <div className="pn">
        <header>
          {t('triggers.fired')}
          {firings.length > 0 ? <span className="num">{t('triggers.last', { count: firings.length })}</span> : null}
        </header>
        {firings.length === 0 ? (
          <div className="li note" style={{ cursor: 'default' }}>
            {t('triggers.not_yet')}
          </div>
        ) : null}
        {firings.map((firing, index) => {
          const said = t(`triggers.reason.${firing.reason}`, { name });
          const missed = firing.missed > 0 ? ` · ${t('triggers.missed', { count: firing.missed })}` : '';
          const due = firing.scheduledFor ?? firing.at;
          return (
            <div key={`${firing.at}:${index}`} className="li" style={{ cursor: 'default' }}>
              <Scr status={firingStatus(firing)} />
              <span className="grow">
                {said}
                {missed}
                <span className="sub">{soon(new Date(due), t('memory.today'))}</span>
              </span>
            </div>
          );
        })}
      </div>
      {actions ? <div className="hd mob">{actions}</div> : null}
    </div>
  );
}

/**
 * Stage 11: work that starts without the owner typing it. For now, schedules: each sends its
 * message to one agent, and records every time it was due and what happened.
 */
export function Triggers() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  // Triggers start work by themselves: they are the owner's.
  const { canOperate: operate, isOwner } = useScope();
  const canOperate = operate && isOwner;
  const { triggerId } = useParams({ strict: false });
  const triggers = state.triggers;
  const selected = triggers.find((tr) => tr.id === triggerId) ?? (triggerId ? undefined : triggers[0]);
  const title = t('nav.triggers');
  const actions = canOperate ? (
    <Link className="btn sm primary" to="/p/$projectId/triggers/new" params={{ projectId: id }}>
      {t('triggers.add')}
    </Link>
  ) : null;

  if (triggers.length === 0) {
    return (
      <Page title={title} actions={actions}>
        <div className="card">
          <Empty title={t('triggers.none')}>{t('triggers.none_note')}</Empty>
        </div>
      </Page>
    );
  }
  return (
    <Page title={triggerId && selected ? selected.name : title} back={triggerId ? { to: 'triggers', label: title } : undefined} actions={actions} fill>
      <div className="g cols-list h100" style={{ gridTemplateColumns: '300px minmax(0,1fr)' }}>
        <div className={triggerId ? 'g dsk' : 'g'} style={{ alignContent: 'start' }}>
          <div className="pn">
            <header>
              {t('triggers.schedules')}
              <span className="num">{triggers.length}</span>
            </header>
            {triggers.map((trigger) => {
              const last = trigger.firings.at(-1);
              const name = agentName(state, trigger.agentId) ?? t('triggers.an_agent');
              const sub = [whenOf(trigger, t), t('triggers.to', { name }), trigger.paused ? t('triggers.paused') : null].filter(Boolean).join(' · ');
              return (
                <Link
                  key={trigger.id}
                  className="li"
                  aria-current={selected?.id === trigger.id ? 'true' : undefined}
                  to="/p/$projectId/triggers/$triggerId"
                  params={{ projectId: id, triggerId: trigger.id }}
                >
                  <Scr status={last ? firingStatus(last) : null} />
                  <span className="grow">
                    <bdi>{trigger.name}</bdi>
                    <span className="sub">{sub}</span>
                  </span>
                </Link>
              );
            })}
          </div>
          <div className="note">{t('triggers.how')}</div>
        </div>
        {selected ? (
          <div className={triggerId ? 'g' : 'g dsk'} style={{ alignContent: 'start' }}>
            <TriggerDetail key={selected.id} trigger={selected} />
          </div>
        ) : (
          <div className="card dsk">
            <Empty title={t('triggers.gone')} />
          </div>
        )}
      </div>
    </Page>
  );
}

/** Add a trigger, or edit one. */
export function TriggerForm() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { triggerId } = useParams({ strict: false });
  const navigate = useNavigate();
  const run = useRun();
  const existing = state.triggers.find((tr) => tr.id === triggerId);
  const agents = liveAgents(state);
  const lead = agents.find((a) => a.role === 'lead') ?? agents[0];
  const start = existing?.schedule;
  const [name, setName] = useState(existing?.name ?? '');
  const [agentId, setAgentId] = useState(existing?.agentId ?? lead?.id ?? '');
  const [every, setEvery] = useState<Every>(start?.every ?? 'weekdays');
  const [at, setAt] = useState(start?.at ?? '08:00');
  const [weekday, setWeekday] = useState(start?.weekday ?? 1);
  const [date, setDate] = useState(start?.date ?? localDate(new Date(Date.now() + 86_400_000)));
  const [onWake, setOnWake] = useState<OnWake>(existing?.onWake ?? 'run');
  const [message, setMessage] = useState(existing?.message ?? '');
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<'schedule' | 'webhook'>(existing?.kind ?? 'schedule');
  const [source, setSource] = useState<HookSource>(existing?.hook?.source ?? 'github');
  const [members, setMembers] = useState(existing?.hook?.members ?? true);
  const [others, setOthers] = useState(existing?.hook?.others ?? true);
  const { client } = useSession();
  const zone = start?.timeZone ?? browserZone();
  const minute = at.slice(3);

  const seg = <T extends string>(value: T, options: [T, string][], onPick: (next: T) => void, label: string) => (
    <span className="scope" role="radiogroup" aria-label={label}>
      {options.map(([key, text]) => (
        <button type="button" key={key} role="radio" aria-checked={value === key} className={value === key ? 'on' : ''} onClick={() => onPick(key)}>
          {text}
        </button>
      ))}
    </span>
  );

  const save = async () => {
    setBusy(true);
    if (kind === 'webhook') {
      const fields = { projectId: id, name: name.trim(), agentId, message: message.trim(), members, others: source === 'github' ? others : false };
      if (existing) {
        const done = await run({ type: 'trigger.edit_hook', payload: { ...fields, triggerId: existing.id } });
        setBusy(false);
        if (done) void navigate({ to: '/p/$projectId/triggers/$triggerId', params: { projectId: id, triggerId: existing.id } });
        return;
      }
      const done = await run({ type: 'trigger.add_hook', payload: { ...fields, source } });
      if (done) {
        // The secret is made now and shown once on the webhook's page.
        const made = await client.query('trigger.secret', { projectId: id, triggerId: done.triggerId }).catch(() => null);
        if (made) revealed.set(done.triggerId, made.secret);
        void navigate({ to: '/p/$projectId/triggers/$triggerId', params: { projectId: id, triggerId: done.triggerId } });
      }
      setBusy(false);
      return;
    }
    const schedule = { every, at, weekday: every === 'week' ? weekday : null, date: every === 'once' ? date : null, timeZone: zone };
    const fields = { projectId: id, name: name.trim(), agentId, message: message.trim(), schedule, onWake };
    const done = existing ? await run({ type: 'trigger.edit', payload: { ...fields, triggerId: existing.id } }) : await run({ type: 'trigger.add', payload: fields });
    setBusy(false);
    if (!done) return;
    const target = existing?.id ?? ('triggerId' in done ? done.triggerId : undefined);
    if (target) void navigate({ to: '/p/$projectId/triggers/$triggerId', params: { projectId: id, triggerId: target } });
  };

  const title = existing ? t('triggers.edit_title', { name: existing.name }) : t('triggers.add');
  return (
    <Page title={title} back={{ to: 'triggers', label: t('nav.triggers') }}>
      {agents.length === 0 ? (
        <div className="card">
          <Empty title={t('triggers.form.no_agents')} />
        </div>
      ) : (
        <form
          className="g"
          style={{ maxWidth: 640 }}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {existing ? null : (
            <div className="lab">
              {t('triggers.form.kind')}
              {seg<'schedule' | 'webhook'>(kind, [['schedule', t('triggers.form.schedule')], ['webhook', t('triggers.form.webhook')]], setKind, t('triggers.form.kind'))}
            </div>
          )}
          <div className="g one" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <label className="lab">
              {t('triggers.form.name')}
              <input className="inp" value={name} maxLength={140} required autoFocus dir="auto" onChange={(event) => setName(event.target.value)} />
            </label>
            <label className="lab">
              {t('triggers.form.to')}
              <span className="inp" style={{ gap: 8 }}>
                {agents.find((a) => a.id === agentId) ? <Mini role={agents.find((a) => a.id === agentId)!.role} /> : null}
                <select className="bare" style={{ flex: 1 }} value={agentId} onChange={(event) => setAgentId(event.target.value)} required>
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                    </option>
                  ))}
                </select>
              </span>
            </label>
          </div>
          {kind === 'webhook' ? (
            <>
              {existing ? null : (
                <div className="lab">
                  {t('triggers.form.from')}
                  {seg<HookSource>(source, [['github', t('triggers.source.github')], ['generic', t('triggers.source.generic')]], setSource, t('triggers.form.from'))}
                </div>
              )}
              <div className="pn">
                <div className="li static">
                  <span className="grow">
                    {t(`triggers.hook.members_${source}`)}
                    <span className="sub">{t('triggers.hook.members_note')}</span>
                  </span>
                  <Toggle on={members} onChange={setMembers} label={t(`triggers.hook.members_${source}`)} />
                </div>
                {source === 'github' ? (
                  <div className="li static">
                    <span className="grow">
                      {t('triggers.hook.others')}
                      <span className="sub">{t('triggers.hook.others_note')}</span>
                    </span>
                    <Toggle on={others} onChange={setOthers} label={t('triggers.hook.others')} />
                  </div>
                ) : null}
              </div>
            </>
          ) : (
          <>
          <div className="lab">
            {t('triggers.form.when')}
            {seg<Every>(every, EVERY.map((e) => [e, t(`triggers.form.${e}`)]), setEvery, t('triggers.form.when'))}
          </div>
          <div className="g one" style={{ gridTemplateColumns: '1fr 1fr' }}>
            {every === 'hour' ? (
              <label className="lab">
                {t('triggers.form.minute')}
                <select className="inp ltr" value={minute} onChange={(event) => setAt(`00:${event.target.value}`)}>
                  {Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0')).map((m) => (
                    <option key={m} value={m}>
                      :{m}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="lab">
                {t('triggers.form.at')}
                <input className="inp ltr" type="time" value={at} required onChange={(event) => setAt(event.target.value)} />
              </label>
            )}
            {every === 'week' ? (
              <label className="lab">
                {t('triggers.form.weekday')}
                <select className="inp" value={weekday} onChange={(event) => setWeekday(Number(event.target.value))}>
                  {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                    <option key={day} value={day}>
                      {weekdayName(day)}
                    </option>
                  ))}
                </select>
              </label>
            ) : every === 'once' ? (
              <label className="lab">
                {t('triggers.form.date')}
                <input className="inp ltr" type="date" value={date} required onChange={(event) => setDate(event.target.value)} />
              </label>
            ) : (
              <div className="lab">
                {t('triggers.form.asleep')}
                {seg<OnWake>(onWake, [['run', t('triggers.form.run')], ['skip', t('triggers.form.skip')]], setOnWake, t('triggers.form.asleep'))}
              </div>
            )}
          </div>
          {every === 'week' || every === 'once' ? (
            <div className="lab">
              {t('triggers.form.asleep')}
              {seg<OnWake>(onWake, [['run', t('triggers.form.run')], ['skip', t('triggers.form.skip')]], setOnWake, t('triggers.form.asleep'))}
            </div>
          ) : null}
          </>
          )}
          <label className="lab">
            {t('triggers.form.message')}
            <textarea className="area" style={{ minHeight: 96, maxHeight: 320 }} value={message} maxLength={8000} required dir="auto" placeholder={kind === 'webhook' ? t('triggers.form.hook_hint') : t('triggers.form.message_hint')} onChange={(event) => setMessage(event.target.value)} />
          </label>
          <div className="note">{kind === 'webhook' ? t('triggers.form.hook_note') : `${t('triggers.form.zone', { zone })} ${t('triggers.form.note')}`}</div>
          <div className="hd">
            <button className="btn primary" disabled={busy || !name.trim() || !message.trim() || !agentId}>
              {existing ? t('triggers.form.save') : t('triggers.form.add')}
            </button>
            <Link className="btn" to={existing ? '/p/$projectId/triggers/$triggerId' : '/p/$projectId/triggers'} params={{ projectId: id, triggerId: existing?.id ?? '' }}>
              {t('triggers.form.cancel')}
            </Link>
          </div>
        </form>
      )}
    </Page>
  );
}
