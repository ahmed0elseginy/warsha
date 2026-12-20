import type { Limits } from '@warsha/contracts';
import { gateStage } from '@warsha/model';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useProject, useRun, useScope, useSession, useWarsha } from '../hooks.js';
import { usePrefs, type Language, type Theme } from '../prefs.js';
import { forgetCurrent } from '../session.js';
import { Page } from '../Shell.js';
import { liveAgents, tokensToday } from '../derive.js';
import { Av, Icon, Meter, Scr } from '../ui.js';
import { NotificationSettings } from './Notify.js';
import { Connections } from './Services.js';
import { DesktopUpdates, ThisComputer } from './Computer.js';
import { desktop } from '../desktop.js';
import { SignInPanel } from '../signIn.js';

type SectionKey = 'general' | 'line' | 'guards' | 'notifications' | 'engines' | 'connections' | 'computer' | 'about';
const SECTIONS: SectionKey[] = ['general', 'line', 'guards', 'notifications', 'engines', 'connections', 'computer', 'about'];
const TEAM_SECTIONS: SectionKey[] = ['general', 'line', 'guards', 'notifications', 'about'];

function slug(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^[^a-z]+/, '').slice(0, 24) || 'stage';
  let key = base;
  for (let n = 2; taken.has(key); n += 1) key = `${base}-${n}`;
  return key;
}

function Line() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canOperate } = useScope();
  const run = useRun();
  const [stages, setStages] = useState(state.stages);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(stages) !== JSON.stringify(state.stages);
  const move = (index: number, by: number) => {
    const next = [...stages];
    const [item] = next.splice(index, 1);
    if (item) next.splice(index + by, 0, item);
    setStages(next);
  };
  return (
    <div className="g">
      <div>
        <div style={{ font: '500 16px/24px var(--f-ui)' }}>{t('settings.line_title')}</div>
        <div className="note">{t('settings.line_note')}</div>
      </div>
      <div className="pn">
        {stages.map((stage, index) => (
          <div key={stage.key} className="li static">
            <span className="num">{index + 1}</span>
            <input
              className="inp grow"
              value={stage.name}
              maxLength={40}
              disabled={!canOperate}
              aria-label={t('settings.stage_name')}
              onChange={(event) => setStages(stages.map((s, i) => (i === index ? { ...s, name: event.target.value } : s)))}
            />
            {index === stages.length - 1 ? <span className="tag">{t('settings.gate')}</span> : null}
            <button className="btn sm icon ghost" disabled={!canOperate || index === 0} aria-label={t('settings.up')} onClick={() => move(index, -1)}>
              <Icon name="up" />
            </button>
            <button className="btn sm icon ghost" disabled={!canOperate || index === stages.length - 1} aria-label={t('settings.down')} onClick={() => move(index, 1)}>
              <Icon name="down" />
            </button>
            <button className="btn sm icon ghost" disabled={!canOperate || stages.length <= 2} aria-label={t('settings.remove_stage')} onClick={() => setStages(stages.filter((_, i) => i !== index))}>
              <Icon name="x" />
            </button>
          </div>
        ))}
      </div>
      <div className="hd">
        <button
          className="btn"
          disabled={!canOperate || stages.length >= 12}
          onClick={() => {
            const name = t('settings.new_stage');
            const next = [...stages];
            next.splice(Math.max(0, stages.length - 1), 0, { key: slug(name, new Set(stages.map((s) => s.key))), name });
            setStages(next);
          }}
        >
          <Icon name="plus" />
          {t('settings.add_stage')}
        </button>
        <span className="end">
          {dirty ? (
            <button className="btn" onClick={() => setStages(state.stages)}>
              {t('form.cancel')}
            </button>
          ) : null}
          <button
            className="btn primary"
            disabled={!dirty || busy || stages.some((s) => !s.name.trim())}
            onClick={() => {
              setBusy(true);
              void run({ type: 'project.setStages', payload: { projectId: id, stages: stages.map((s) => ({ key: s.key, name: s.name.trim() })) } }).then(() => setBusy(false));
            }}
          >
            {t('form.save')}
          </button>
        </span>
      </div>
      <div className="note">{t('settings.gate_note', { name: state.stages.find((s) => s.key === gateStage(state))?.name ?? '' })}</div>
    </div>
  );
}

function General() {
  const { t } = useTranslation();
  const { id, name } = useProject();
  // Renaming or archiving a project is the owner's.
  const { canOperate: operate, isOwner } = useScope();
  const canOperate = operate && isOwner;
  const run = useRun();
  const navigate = useNavigate();
  const prefs = usePrefs();
  const [title, setTitle] = useState(name);
  const seg = <T extends string>(value: T, options: [T, string][], onPick: (next: T) => void, label: string) => (
    <span className="scope" role="radiogroup" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} role="radio" aria-checked={value === key} className={value === key ? 'on' : ''} onClick={() => onPick(key)}>
          {text}
        </button>
      ))}
    </span>
  );
  return (
    <div className="g">
      <div className="pn">
        <header>{t('settings.this_browser')}</header>
        <div className="li static">
          <span className="grow">{t('settings.language')}</span>
          {seg<Language>(prefs.language, [['en', 'English'], ['ar', 'العربية']], (language) => prefs.set({ language }), t('settings.language'))}
        </div>
        <div className="li static">
          <span className="grow">{t('settings.theme')}</span>
          {seg<Theme>(prefs.theme, [['system', t('settings.theme_system')], ['light', t('settings.theme_light')], ['dark', t('settings.theme_dark')]], (theme) => prefs.set({ theme }), t('settings.theme'))}
        </div>
        <div className="li static">
          <span className="grow">
            {t('settings.unpair')}
            <span className="sub">{t('settings.unpair_note')}</span>
          </span>
          <button
            className="btn sm danger"
            onClick={() => {
              if (!confirm(t('settings.unpair_confirm'))) return;
              forgetCurrent();
            }}
          >
            {t('settings.unpair')}
          </button>
        </div>
      </div>
      <div className="pn">
        <header>{t('settings.project')}</header>
        <form
          className="li static"
          onSubmit={(event) => {
            event.preventDefault();
            void run({ type: 'project.rename', payload: { projectId: id, name: title.trim() } });
          }}
        >
          <input className="inp grow" value={title} maxLength={80} disabled={!canOperate} aria-label={t('settings.project_name')} onChange={(event) => setTitle(event.target.value)} />
          <button className="btn sm" disabled={!canOperate || !title.trim() || title.trim() === name}>
            {t('settings.rename')}
          </button>
        </form>
        <div className="li static">
          <span className="grow">
            {t('settings.archive')}
            <span className="sub">{t('settings.archive_note')}</span>
          </span>
          <button
            className="btn sm danger"
            disabled={!canOperate}
            onClick={() => {
              if (!confirm(t('settings.archive_confirm', { name }))) return;
              void run({ type: 'project.archive', payload: { projectId: id } }).then((done) => done && void navigate({ to: '/' }));
            }}
          >
            {t('settings.archive')}
          </button>
        </div>
      </div>
    </div>
  );
}

type Draft = Record<'agentTokensPerDay' | 'projectTokensPerDay' | 'turnMinutes' | 'maxFailures' | 'maxSendBacks', string> & { sandbox: boolean };

const draftOf = (limits: Limits): Draft => ({
  agentTokensPerDay: limits.agentTokensPerDay === null ? '' : String(limits.agentTokensPerDay),
  projectTokensPerDay: limits.projectTokensPerDay === null ? '' : String(limits.projectTokensPerDay),
  turnMinutes: String(limits.turnMinutes),
  maxFailures: String(limits.maxFailures),
  maxSendBacks: String(limits.maxSendBacks),
  sandbox: limits.sandbox,
});

/** Reads the form back; null when a field is out of bounds. Empty token fields mean no cap. */
function limitsOf(draft: Draft): Limits | null {
  const whole = (text: string, min: number, max: number): number | null => {
    const value = Number(text.replace(/[\s,]/g, ''));
    return text.trim() !== '' && Number.isInteger(value) && value >= min && value <= max ? value : null;
  };
  const cap = (text: string): number | null | undefined => (text.trim() === '' ? null : (whole(text, 1000, 1_000_000_000) ?? undefined));
  const parsed = {
    agentTokensPerDay: cap(draft.agentTokensPerDay),
    projectTokensPerDay: cap(draft.projectTokensPerDay),
    turnMinutes: whole(draft.turnMinutes, 1, 1440),
    maxFailures: whole(draft.maxFailures, 1, 20),
    maxSendBacks: whole(draft.maxSendBacks, 1, 20),
    sandbox: draft.sandbox,
  };
  if (parsed.agentTokensPerDay === undefined || parsed.projectTokensPerDay === undefined) return null;
  if (parsed.turnMinutes === null || parsed.maxFailures === null || parsed.maxSendBacks === null) return null;
  return parsed as Limits;
}

function Guards() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  // Guard rails are the owner's: the token caps spend their money, the sandbox guards their computer.
  const { canOperate: operate, isOwner } = useScope();
  const canOperate = operate && isOwner;
  const run = useRun();
  const machine = useWarsha((s) => s.engines?.sandbox);
  const [draft, setDraft] = useState(() => draftOf(state.limits));
  const [busy, setBusy] = useState(false);
  const next = limitsOf(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(state.limits));
  const agents = liveAgents(state);
  const total = agents.reduce((sum, a) => sum + tokensToday(a), 0);
  const field = (key: Exclude<keyof Draft, 'sandbox'>, hint: string) => (
    <label className="limit">
      <span>{t(`guards.${key}`)}</span>
      <span className="sub">{hint}</span>
      <input
        className="inp ltr"
        inputMode="numeric"
        value={draft[key]}
        disabled={!canOperate}
        placeholder={key.endsWith('PerDay') ? t('guards.no_cap') : ''}
        aria-invalid={next === null && draft[key] !== draftOf(state.limits)[key] ? true : undefined}
        onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
      />
    </label>
  );
  return (
    <div className="g">
      <div>
        <div style={{ font: '500 16px/24px var(--f-ui)' }}>{t('guards.title')}</div>
        <div className="note">{t('guards.note')}</div>
      </div>

      <div className="pn">
        <header>
          <Icon name="shield" />
          {t('guards.sandbox')}
          <span className="end">
            <span className="scope" role="radiogroup" aria-label={t('guards.sandbox')}>
              {([true, false] as const).map((on) => (
                <button key={String(on)} role="radio" aria-checked={draft.sandbox === on} className={draft.sandbox === on ? 'on' : ''} disabled={!canOperate} onClick={() => setDraft({ ...draft, sandbox: on })}>
                  {on ? t('guards.on') : t('guards.off')}
                </button>
              ))}
            </span>
          </span>
        </header>
        <div className="li static">
          <Scr status={machine?.available ? (draft.sandbox ? 'done' : 'failed') : 'failed'} />
          <span className="grow">
            {machine?.available ? (draft.sandbox ? t('guards.sandbox_on', { tool: machine.tool ?? '' }) : t('sandbox.why_off')) : t('sandbox.why_machine')}
            <span className="sub" style={{ whiteSpace: 'normal' }}>
              {machine?.available ? t('guards.covers') : machine?.note}
            </span>
          </span>
        </div>
      </div>

      <div className="pn">
        <header>{t('guards.tokens')}</header>
        {field('agentTokensPerDay', t('guards.agent_tokens_note'))}
        {field('projectTokensPerDay', t('guards.project_tokens_note'))}
      </div>

      <div className="pn">
        <header>{t('guards.breaker')}</header>
        {field('turnMinutes', t('guards.turn_minutes_note'))}
        {field('maxFailures', t('guards.max_failures_note'))}
        {field('maxSendBacks', t('guards.max_send_backs_note'))}
      </div>

      <div className="hd">
        {next === null ? <span className="note bad-text">{t('guards.invalid')}</span> : null}
        <span className="end">
          {dirty ? (
            <button className="btn" onClick={() => setDraft(draftOf(state.limits))}>
              {t('form.cancel')}
            </button>
          ) : null}
          <button
            className="btn primary"
            disabled={!canOperate || !dirty || busy || next === null}
            onClick={() => {
              if (!next) return;
              setBusy(true);
              void run({ type: 'limits.set', payload: { projectId: id, limits: next } }).then(() => setBusy(false));
            }}
          >
            {t('form.save')}
          </button>
        </span>
      </div>

      <div className="pn">
        <header>
          {t('usage.today_title')}
          <span className="num">{t('usage.utc')}</span>
        </header>
        <div className="spend">
          <Icon name="dev" />
          <span>{t('usage.project')}</span>
          <span className="mono">
            {state.limits.projectTokensPerDay === null ? total.toLocaleString() : t('usage.of', { spent: total.toLocaleString(), cap: state.limits.projectTokensPerDay.toLocaleString() })}
          </span>
          {state.limits.projectTokensPerDay !== null ? <Meter value={total} max={state.limits.projectTokensPerDay} label={t('usage.project')} /> : null}
        </div>
        {agents.map((agent) => {
          const cap = state.limits.agentTokensPerDay;
          return (
            <div key={agent.id} className="spend">
              <Av agent={agent} />
              <span className="clip">
                <bdi>{agent.name}</bdi> {agent.hold ? <span className="tag">{t('hold.tag')}</span> : null}
              </span>
              <span className="mono">
                {cap === null ? tokensToday(agent).toLocaleString() : t('usage.of', { spent: tokensToday(agent).toLocaleString(), cap: cap.toLocaleString() })}
              </span>
              {cap !== null ? <Meter value={tokensToday(agent)} max={cap} label={agent.name} /> : null}
            </div>
          );
        })}
        <div className="li static note" style={{ whiteSpace: 'normal' }}>
          {t('usage.note')}
        </div>
      </div>
    </div>
  );
}

function Engines() {
  const { t } = useTranslation();
  const engines = useWarsha((s) => s.engines?.engines) ?? [];
  const machine = useWarsha((s) => s.engines?.sandbox);
  return (
    <div className="g">
      <div>
        <div style={{ font: '500 16px/24px var(--f-ui)' }}>{t('settings.engines_title')}</div>
        <div className="note">{t('settings.engines_note')}</div>
      </div>
      <div className="pn">
        {engines.map((engine) => (
          <div key={engine.id} className="li static" style={{ flexWrap: 'wrap' }}>
            <Icon name="shield" />
            <span className="grow">
              {engine.name} {engine.version ? <span className="num ltr">{engine.version}</span> : null}
              <span className="sub" style={{ whiteSpace: 'normal' }}>
                {engine.note ?? (engine.capabilities.permissionRequests ? t('engines.asks') : t('engines.no_asks'))}
              </span>
            </span>
            <span className="chip" style={{ cursor: 'default' }}>
              <Scr status={engine.installed ? 'done' : null} />
              {engine.installed ? t('engines.found') : t('engines.missing')}
            </span>
            <span className="chip" style={{ cursor: 'default' }}>
              <Scr status={engine.capabilities.sandbox && machine?.available ? 'done' : 'failed'} />
              {engine.capabilities.sandbox && machine?.available ? t('engines.sandboxed') : t('sandbox.none')}
            </span>
            <SignInPanel engine={engine} />
          </div>
        ))}
      </div>
      <div className={machine?.available ? 'banner' : 'banner bad'}>
        <Icon name="shield" />
        <span>{machine?.available ? t('guards.covers') : machine?.note}</span>
      </div>
    </div>
  );
}

function About() {
  const { t } = useTranslation();
  const { identity } = useSession();
  const nodeId = useWarsha((s) => s.node?.nodeId);
  const health = useWarsha((s) => s.health?.services) ?? [];
  return (
    <div className="g">
      {desktop() ? <DesktopUpdates /> : null}
      <div className="pn">
        <header>{t('settings.health')}</header>
        {health.map((service) => (
          <div key={service.service} className="li static">
            <Scr status={service.state === 'ok' ? 'done' : service.state === 'degraded' ? 'failed' : null} />
            <span className="grow">
              <span className="ltr mono">{service.service}</span>
              {service.reason ? (
                <span className="sub" style={{ whiteSpace: 'normal' }}>
                  {service.reason}
                </span>
              ) : null}
            </span>
            <span className="num">{t(`health.${service.state}`)}</span>
          </div>
        ))}
      </div>
      <div className="card g" style={{ gap: 6 }}>
        <div className="kv">
          <span>{t('settings.node_id')}</span>
          <span className="mono ltr">{nodeId}</span>
        </div>
        <div className="kv">
          <span>{t('settings.client_id')}</span>
          <span className="mono ltr">{identity.clientId}</span>
        </div>
        <div className="kv">
          <span>{t('settings.address')}</span>
          <span className="mono ltr">{location.host}</span>
        </div>
      </div>
    </div>
  );
}

export function Settings() {
  const { t } = useTranslation();
  const { section: asked } = useParams({ strict: false });
  const [section, setSection] = useState<SectionKey>(SECTIONS.includes(asked as SectionKey) ? (asked as SectionKey) : 'general');
  // A link to another section while Settings is open moves to it, as opening Settings would.
  useEffect(() => {
    if (SECTIONS.includes(asked as SectionKey)) setSection(asked as SectionKey);
  }, [asked]);
  const { isOwner } = useScope();
  const { id } = useProject();
  const navigate = useNavigate();
  // This computer exists only in the desktop app. A teammate sees only what is theirs: this
  // browser, their notifications, and the node's health.
  const sections = (desktop() ? SECTIONS : SECTIONS.filter((key) => key !== 'computer')).filter((key) => isOwner || TEAM_SECTIONS.includes(key));
  const people = (chip: boolean) => isOwner ? (
    <button key="people" className={chip ? 'chip' : undefined} onClick={() => void navigate({ to: '/p/$projectId/settings/people', params: { projectId: id } })}>
      {t('people.title')}
    </button>
  ) : null;
  return (
    <Page title={t('nav.settings')} back={{ to: 'more', label: t('nav.more') }}>
      <div className="g one" style={{ gridTemplateColumns: '180px minmax(0,1fr)', alignItems: 'start' }}>
        <div className="snav dsk">
          {sections.map((key) => (
            <button key={key} className={section === key ? 'on' : ''} onClick={() => setSection(key)}>
              {t(`settings.${key}`)}
            </button>
          ))}
          {people(false)}
        </div>
        <div className="row mob" style={{ flexWrap: 'nowrap', overflowX: 'auto' }}>
          {sections.map((key) => (
            <button key={key} className="chip" aria-pressed={section === key} onClick={() => setSection(key)}>
              {t(`settings.${key}`)}
            </button>
          ))}
          {people(true)}
        </div>
        <div style={{ maxWidth: 720 }}>{section === 'general' ? <General /> : section === 'line' ? <Line key="line" /> : section === 'guards' ? <Guards /> : section === 'notifications' ? <NotificationSettings /> : section === 'engines' ? <Engines /> : section === 'connections' ? <Connections /> : section === 'computer' && desktop() ? <ThisComputer /> : <About />}</div>
      </div>
    </Page>
  );
}
