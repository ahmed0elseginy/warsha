import { AgentRole, PermissionMode, type AgentView } from '@warsha/contracts';
import { gateStage } from '@warsha/model';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { confinement, liveAgents, suggestName } from '../derive.js';
import { useProject, useRun, useScope, useWarsha } from '../hooks.js';
import { Page } from '../Shell.js';
import { SandboxNote } from '../ui.js';

const ROLE_STAGE: Record<string, string> = { planner: 'planning', backend: 'build', frontend: 'build', tests: 'test', docs: 'docs' };

export function AgentForm() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { agentId } = useParams({ strict: false });
  const navigate = useNavigate();
  const run = useRun();
  // Full access runs outside the sandbox, as the owner: only the owner chooses it.
  const { isOwner } = useScope();
  const enginesState = useWarsha((s) => s.engines);
  const engines = enginesState?.engines ?? [];
  const existing: AgentView | undefined = state.agents.find((a) => a.id === agentId && !a.removed);
  const names = liveAgents(state).map((a) => a.name);
  const gate = gateStage(state);
  const stages = state.stages.filter((stage) => stage.key !== gate);
  const defaultStage = (role: string) => (stages.some((s) => s.key === ROLE_STAGE[role]) ? ROLE_STAGE[role]! : '');
  const firstRole: AgentRole = existing?.role ?? (liveAgents(state).some((a) => a.role === 'lead') ? 'backend' : 'lead');

  const [role, setRole] = useState<AgentRole>(firstRole);
  const [name, setName] = useState(existing?.name ?? suggestName(firstRole, names));
  const [nameTouched, setNameTouched] = useState(Boolean(existing));
  const [engine, setEngine] = useState(existing?.engine ?? engines.find((e) => e.installed && e.id !== 'demo')?.id ?? engines.find((e) => e.installed)?.id ?? '');
  const [model, setModel] = useState(existing?.model ?? '');
  const [stageKey, setStageKey] = useState(existing ? (existing.stageKey ?? '') : defaultStage(firstRole));
  const [mode, setMode] = useState<PermissionMode>(existing?.permissionMode ?? 'supervised');
  const [instructions, setInstructions] = useState(existing?.instructions ?? '');
  const [busy, setBusy] = useState(false);
  const info = engines.find((e) => e.id === engine);

  const pickRole = (next: AgentRole) => {
    setRole(next);
    if (!nameTouched) setName(suggestName(next, names));
    if (!existing) setStageKey(next === 'lead' ? '' : defaultStage(next));
  };

  const save = async () => {
    setBusy(true);
    const fields = { name: name.trim(), role, engine, model: model.trim() || null, permissionMode: mode, instructions, stageKey: role === 'lead' ? null : stageKey || null };
    const done = existing
      ? await run({ type: 'agent.update', payload: { projectId: id, agentId: existing.id, patch: fields } })
      : await run({ type: 'agent.add', payload: { projectId: id, agent: fields } });
    setBusy(false);
    if (!done) return;
    const target = existing?.id ?? ('agentId' in done ? done.agentId : undefined);
    if (target) void navigate({ to: '/p/$projectId/agents/$agentId', params: { projectId: id, agentId: target } });
  };

  return (
    <Page title={existing ? t('agents.edit', { name: existing.name }) : t('agents.add')} back={{ to: 'agents', label: t('nav.agents') }}>
      <form
        className="g"
        style={{ maxWidth: 720, gap: 16 }}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="g one" style={{ gridTemplateColumns: '1fr 1fr' }}>
          <label className="lab">
            {t('form.role')}
            <select className="inp" value={role} onChange={(event) => pickRole(event.target.value as AgentRole)}>
              {AgentRole.options.map((key) => (
                <option key={key} value={key}>
                  {t(`role.${key}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="lab">
            {t('form.name')}
            <input
              className="inp"
              value={name}
              maxLength={40}
              required
              onChange={(event) => {
                setName(event.target.value);
                setNameTouched(true);
              }}
            />
          </label>
        </div>
        <div className="note">{t(`role_note.${role}`)}</div>
        <div className="g one" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
          <label className="lab">
            {t('form.engine')}
            <select className="inp" value={engine} onChange={(event) => setEngine(event.target.value)} required>
              {engines.map((e) => (
                <option key={e.id} value={e.id} disabled={!e.installed}>
                  {e.name}
                  {e.installed ? '' : ` (${t('engines.missing')})`}
                </option>
              ))}
            </select>
          </label>
          <label className="lab">
            {t('form.model')}
            <input className="inp ltr" value={model} onChange={(event) => setModel(event.target.value)} placeholder={t('form.model_default')} maxLength={80} />
          </label>
          <label className="lab">
            {t('form.station')}
            <select className="inp" value={role === 'lead' ? '' : stageKey} disabled={role === 'lead'} onChange={(event) => setStageKey(event.target.value)}>
              <option value="">{t('form.no_station')}</option>
              {stages.map((stage) => (
                <option key={stage.key} value={stage.key}>
                  {stage.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {info?.note ? <div className="note">{info.note}</div> : null}

        <div>
          <div style={{ font: '500 16px/24px var(--f-ui)' }}>{t('form.permission')}</div>
          <div className="note">{t('form.permission_note')}</div>
        </div>
        <div className="g" style={{ gap: 8 }} role="radiogroup" aria-label={t('form.permission')}>
          {PermissionMode.options.map((key) => (
            <button type="button" key={key} role="radio" aria-checked={mode === key} disabled={!isOwner && key === 'full-access' && mode !== key} className={mode === key ? 'opt on' : 'opt'} onClick={() => setMode(key)}>
              <span className="radio" />
              <span>
                <b style={{ fontWeight: 500 }}>{t(`mode.${key}`)}</b>
                <span className="note" style={{ display: 'block' }}>
                  {t(`mode_note.${key}`)}
                </span>
              </span>
            </button>
          ))}
        </div>
        {info && !info.capabilities.permissionRequests && mode !== 'full-access' ? <div className="banner">{t('form.no_requests', { engine: info.name })}</div> : null}
        <SandboxNote box={confinement({ ...(existing ?? ({} as AgentView)), engine }, state, enginesState)} />

        <label className="lab">
          {t('form.instructions')}
          <textarea className="area" value={instructions} maxLength={8000} onChange={(event) => setInstructions(event.target.value)} placeholder={t('form.instructions_hint')} />
        </label>
        <div className="hd">
          <button className="btn primary" disabled={busy || !name.trim() || !engine}>
            {existing ? t('form.save') : t('agents.add')}
          </button>
          <button type="button" className="btn" onClick={() => history.back()}>
            {t('form.cancel')}
          </button>
        </div>
      </form>
    </Page>
  );
}
