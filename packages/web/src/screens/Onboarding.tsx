import type { AgentRole } from '@warsha/contracts';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ROLE_NAMES } from '../derive.js';
import { desktop } from '../desktop.js';
import { useRun, useScope, useSession, useWarsha } from '../hooks.js';
import { loadComputers, switchComputer } from '../session.js';
import { Bot, Scr } from '../ui.js';

const STAGE: Partial<Record<AgentRole, string>> = { planner: 'planning', backend: 'build', frontend: 'build', tests: 'test', docs: 'docs' };
const CREWS: { key: 'solo' | 'small' | 'none'; roles: AgentRole[] }[] = [
  { key: 'solo', roles: ['lead', 'backend', 'tests'] },
  { key: 'small', roles: ['lead', 'planner', 'backend', 'frontend', 'tests', 'docs'] },
  { key: 'none', roles: [] },
];

/** First run, and "add a project" later: folder, engine, crew. */
export function Onboarding() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const run = useRun();
  const { canOperate } = useScope();
  const projects = useWarsha((s) => s.node?.projects);
  const engines = useWarsha((s) => s.engines?.engines) ?? [];
  const [step, setStep] = useState(1);
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [projectId, setProjectId] = useState<string | null>(null);
  const [engine, setEngine] = useState<string | null>(null);
  const [crew, setCrew] = useState<(typeof CREWS)[number]['key']>('solo');
  const [busy, setBusy] = useState(false);
  const existing = (projects ?? []).filter((p) => p.status !== 'archived' && p.id !== projectId);
  const created = projects?.find((p) => p.id === projectId);
  const chosen = engine ?? engines.find((e) => e.installed && e.id !== 'demo')?.id ?? engines.find((e) => e.installed)?.id ?? null;

  useEffect(() => {
    if (step === 1 && created?.status === 'ready') setStep(2);
  }, [step, created?.status]);

  const app = desktop();
  const lastPart = (value: string) => value.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
  /** A new path also names the project after its folder, unless the owner already typed a name of their own. */
  const choosePath = (value: string) => {
    setPath(value);
    if (!name || name === lastPart(path)) setName(lastPart(value));
  };

  const build = async () => {
    if (!projectId || !chosen) return;
    setBusy(true);
    const roles = CREWS.find((c) => c.key === crew)?.roles ?? [];
    for (const role of roles) {
      const added = await run({ type: 'agent.add', payload: { projectId, agent: { name: ROLE_NAMES[role] ?? role, role, engine: chosen, stageKey: STAGE[role] ?? null } } });
      if (!added) {
        setBusy(false);
        return;
      }
    }
    void navigate({ to: '/p/$projectId', params: { projectId } });
  };

  const steps = ['folder', 'engine', 'crew'] as const;
  return (
    <div className="center">
      <div className="card raised g" style={{ width: 'min(100%, 760px)', gap: 16, padding: 24 }}>
        <div className="steps">
          {steps.map((key, index) => (
            <span key={key} style={{ display: 'contents' }}>
              {index > 0 ? <i /> : null}
              <span className={step === index + 1 ? 'hd on' : 'hd'}>
                <b>{index + 1}</b>
                <span className={step === index + 1 ? '' : 'dsk'}>{t(`welcome.step_${key}`)}</span>
              </span>
            </span>
          ))}
        </div>
        {step === 1 ? (
          <form
            className="g"
            style={{ gap: 16 }}
            onSubmit={(event) => {
              event.preventDefault();
              setBusy(true);
              void run({ type: 'project.create', payload: { name: name.trim(), path: path.trim() } }).then((result) => {
                setBusy(false);
                if (result) setProjectId(result.projectId);
              });
            }}
          >
            <div>
              <div className="t-title">{t('welcome.folder_title')}</div>
              <div className="note" style={{ fontSize: 13, lineHeight: '20px' }}>
                {app ? t('welcome.folder_note_desktop') : t('welcome.folder_note')}
              </div>
            </div>
            <label className="lab">
              {t('welcome.path')}
              <span className="hd" style={{ gap: 8 }}>
                <input
                  className="inp ltr mono"
                  style={{ flex: 1, minWidth: 0 }}
                  value={path}
                  required
                  autoFocus={!app}
                  spellCheck={false}
                  placeholder="/home/you/code/storefront-api"
                  onChange={(event) => choosePath(event.target.value)}
                />
                {/* In the desktop app the node runs on this computer, so the system's own dialog can pick the folder. */}
                {app ? (
                  <button
                    type="button"
                    className="btn"
                    autoFocus
                    onClick={() =>
                      void app.chooseFolder().then((chosen) => {
                        if (chosen) choosePath(chosen);
                      })
                    }
                  >
                    {t('welcome.choose')}
                  </button>
                ) : null}
              </span>
            </label>
            <label className="lab">
              {t('welcome.name')}
              <input className="inp" value={name} required maxLength={80} onChange={(event) => setName(event.target.value)} />
            </label>
            {canOperate ? null : <div className="banner bad">{t('scope.no_operate')}</div>}
            <div className="hd">
              <span className="note">{projectId && created?.status !== 'ready' ? t('welcome.preparing') : t('welcome.git_note')}</span>
              <span className="end">
                {existing[0] ? (
                  <Link className="btn" to="/p/$projectId" params={{ projectId: existing[0].id }}>
                    {t('form.cancel')}
                  </Link>
                ) : null}
                <button className="btn primary" disabled={!canOperate || busy || Boolean(projectId) || !name.trim() || !path.trim()}>
                  {t('welcome.next')}
                </button>
              </span>
            </div>
          </form>
        ) : null}
        {step === 2 ? (
          <div className="g" style={{ gap: 16 }}>
            <div>
              <div className="t-title">{t('welcome.engine_title')}</div>
              <div className="note" style={{ fontSize: 13, lineHeight: '20px' }}>
                {t('welcome.engine_note')}
              </div>
            </div>
            <div className="g" style={{ gap: 8 }} role="radiogroup" aria-label={t('welcome.engine_title')}>
              {engines.map((e) => (
                <button key={e.id} role="radio" aria-checked={chosen === e.id} disabled={!e.installed} className={chosen === e.id ? 'opt on' : 'opt'} onClick={() => setEngine(e.id)} style={e.installed ? undefined : { opacity: 0.6, cursor: 'default' }}>
                  <span className="radio" />
                  <span className="grow">
                    <b style={{ fontWeight: 500 }}>{e.name}</b> {e.version ? <span className="num ltr">{e.version}</span> : null}
                    <span className="note" style={{ display: 'block' }}>
                      {e.note ?? t('engines.ready')}
                    </span>
                  </span>
                  <span className="hd note">
                    <Scr status={e.installed ? 'done' : null} />
                    {e.installed ? t('engines.found') : t('engines.missing')}
                  </span>
                </button>
              ))}
            </div>
            <div className="hd">
              <span className="end">
                <button className="btn primary" disabled={!chosen} onClick={() => setStep(3)}>
                  {t('welcome.next')}
                </button>
              </span>
            </div>
          </div>
        ) : null}
        {step === 3 ? (
          <div className="g" style={{ gap: 16 }}>
            <div>
              <div className="t-title">{t('welcome.crew_title', { name: created?.name ?? name })}</div>
              <div className="note" style={{ fontSize: 13, lineHeight: '20px' }}>
                {t('welcome.crew_note')}
              </div>
            </div>
            <div className="g one" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }} role="radiogroup" aria-label={t('welcome.step_crew')}>
              {CREWS.map((option) => (
                <button key={option.key} role="radio" aria-checked={crew === option.key} className={crew === option.key ? 'opt on' : 'opt'} style={{ display: 'grid', gap: 8, alignContent: 'start' }} onClick={() => setCrew(option.key)}>
                  <span className="hd">
                    <span className="radio" style={{ marginTop: 0 }} />
                    <b style={{ fontWeight: 500 }}>{t(`welcome.crew_${option.key}`)}</b>
                    <span className="num" style={{ marginInlineStart: 'auto' }}>
                      {option.roles.length}
                    </span>
                  </span>
                  {option.roles.length > 0 ? (
                    <span className="row" style={{ gap: 4 }}>
                      {option.roles.map((role, index) => (
                        <Bot key={role} agent={{ id: String(index), role, status: 'idle' }} />
                      ))}
                    </span>
                  ) : null}
                  <span className="note">{t(`welcome.crew_${option.key}_note`)}</span>
                </button>
              ))}
            </div>
            <div className="hd">
              <span className="end">
                <button className="btn" onClick={() => setStep(2)}>
                  {t('welcome.back')}
                </button>
                <button className="btn primary" disabled={busy} onClick={() => void build()}>
                  {t('welcome.build')}
                </button>
              </span>
            </div>
          </div>
        ) : null}
        <OtherComputers />
      </div>
    </div>
  );
}

/** A computer with no project yet is not a dead end: the others stay one tap away. */
function OtherComputers() {
  const { t } = useTranslation();
  const { computer } = useSession();
  const others = loadComputers(false).filter((c) => c.id !== computer.id);
  if (others.length === 0) return null;
  return (
    <div className="row" style={{ gap: 8, flexWrap: 'wrap', borderTop: '1px solid var(--line)', paddingTop: 12 }}>
      <span className="note">{t('welcome.other_computers')}</span>
      {others.map((other) => (
        <button key={other.id} className="btn sm" onClick={() => switchComputer(other.id)}>
          <bdi>{other.name || t('devices.computer')}</bdi>
        </button>
      ))}
    </div>
  );
}
