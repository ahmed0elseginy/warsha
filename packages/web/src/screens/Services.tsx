import type { ServiceSummary, ServiceTemplate } from '@warsha/contracts';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { liveAgents } from '../derive.js';
import { ago } from '../format.js';
import { useProject, useRun, useScope, useSession, useWarsha } from '../hooks.js';
import { Page } from '../Shell.js';
import { Icon, Mini, Scr, Toggle } from '../ui.js';
import { SkillsLink } from './Skills.js';

const FIXED: Partial<Record<ServiceTemplate, string>> = { github: 'https://api.github.com', linear: 'https://api.linear.app' };
const TEMPLATES: ServiceTemplate[] = ['github', 'linear', 'custom'];

/** Who in this project may use a service, as one line. */
function whoMay(service: ServiceSummary, projectId: string, names: Map<string, string>, t: TFunction): string {
  const here = service.grants.filter((g) => g.projectId === projectId).map((g) => names.get(g.agentId)).filter((n): n is string => n !== undefined);
  if (here.length === 0) return t('services.nobody');
  return t('services.may', { names: new Intl.ListFormat(document.documentElement.lang || undefined, { type: 'conjunction' }).format(here), count: here.length });
}

/** Settings → Connections: the services of this computer, and how their keys are kept. */
export function Connections() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canOperate } = useScope();
  const services = useWarsha((s) => s.node?.services) ?? [];
  const sealed = useWarsha((s) => s.node?.sealed);
  const names = new Map(state.agents.map((a) => [a.id, a.name]));
  return (
    <div className="g">
      <div>
        <div style={{ font: '500 16px/24px var(--f-ui)' }}>{t('services.title')}</div>
        <div className="note">{t('services.note')}</div>
      </div>
      {sealed?.lost ? (
        <div className="banner bad">
          <Icon name="key" />
          <span>{sealed.lost}</span>
        </div>
      ) : null}
      <div className="pn">
        {services.map((service) => {
          const status = !service.hasKey ? 'failed' : service.check ? (service.check.ok ? 'done' : 'failed') : null;
          const chip = !service.hasKey ? t('services.no_key') : service.check ? (service.check.ok ? t('services.works') : t('services.fails')) : t('services.untested');
          return (
            <Link key={service.id} className="li" to="/p/$projectId/settings/services/$serviceId" params={{ projectId: id, serviceId: service.id }} style={{ flexWrap: 'wrap' }}>
              <Icon name="key" />
              <span className="grow">
                {service.label}
                <span className="sub" style={{ whiteSpace: 'normal' }}>
                  {[service.hasKey ? t('services.key_set') : t('services.no_key'), whoMay(service, id, names, t), service.lastUsedAt ? t('services.last_used', { when: ago(service.lastUsedAt) }) : null].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span className="chip" style={{ cursor: 'inherit' }}>
                <Scr status={status} />
                {chip}
              </span>
            </Link>
          );
        })}
        <div className="li static" style={{ flexWrap: 'wrap' }}>
          <span className="grow">
            {t('services.sealed_with')}
            <span className="sub" style={{ whiteSpace: 'normal' }}>
              {t('services.key_file_note')}
            </span>
          </span>
          <span className="tag">{t('services.key_file')}</span>
        </div>
        {canOperate ? (
          <div className="li static">
            <span className="grow" />
            <Link className="btn sm" to="/p/$projectId/settings/services/new" params={{ projectId: id }}>
              {t('services.connect')}
            </Link>
          </div>
        ) : null}
      </div>
      <SkillsLink />
    </div>
  );
}

/** Connect a service, or change one: the key is tested, then sealed; agents start without it. */
export function ServiceForm() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { serviceId } = useParams({ strict: false });
  const navigate = useNavigate();
  const run = useRun();
  const { client } = useSession();
  const { canOperate } = useScope();
  const existing = useWarsha((s) => s.node?.services.find((x) => x.id === serviceId));
  const [template, setTemplate] = useState<ServiceTemplate>(existing?.template ?? 'github');
  const [label, setLabel] = useState(existing?.label ?? 'GitHub');
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? FIXED.github ?? '');
  const [key, setKey] = useState('');
  const [check, setCheck] = useState<{ ok: boolean; detail: string } | null>(existing?.check ?? null);
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const agents = liveAgents(state);
  const back = () => void navigate({ to: '/p/$projectId/settings/$section', params: { projectId: id, section: 'connections' } });

  const pick = (next: ServiceTemplate) => {
    setTemplate(next);
    setCheck(null);
    const fixed = FIXED[next];
    setBaseUrl(fixed ?? '');
    if (!label.trim() || TEMPLATES.some((x) => label === t(`services.template.${x}`))) setLabel(next === 'custom' ? '' : t(`services.template.${next}`));
  };

  const test = async () => {
    setBusy(true);
    try {
      const result = key.trim() ? await client.query('service.test', { template, baseUrl, key: key.trim() }) : existing ? await client.query('service.test', { serviceId: existing.id }) : null;
      setCheck(result);
    } catch (error) {
      setCheck({ ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
    setBusy(false);
  };

  const save = async () => {
    setBusy(true);
    const done = existing
      ? await run({ type: 'service.edit', payload: { serviceId: existing.id, label: label.trim(), baseUrl, ...(key.trim() ? { key: key.trim() } : {}) } })
      : await run({ type: 'service.add', payload: { template, label: label.trim(), baseUrl, key: key.trim() } });
    setBusy(false);
    if (!done) return;
    setKey('');
    if (!existing && 'serviceId' in done) {
      for (const agentId of chosen) await run({ type: 'service.grant', payload: { serviceId: done.serviceId, projectId: id, agentId, allowed: true } });
      // Test once more with the sealed key, so the service's row says whether it works.
      if (check) void client.query('service.test', { serviceId: done.serviceId }).catch(() => undefined);
      void navigate({ to: '/p/$projectId/settings/services/$serviceId', params: { projectId: id, serviceId: done.serviceId }, replace: true });
    }
  };

  const remove = async () => {
    if (!existing || !confirm(t('services.remove_confirm', { name: existing.label }))) return;
    if (await run({ type: 'service.remove', payload: { serviceId: existing.id } })) back();
  };

  const grant = (agentId: string, allowed: boolean) => {
    if (existing) void run({ type: 'service.grant', payload: { serviceId: existing.id, projectId: id, agentId, allowed } });
    else setChosen((before) => { const next = new Set(before); if (allowed) next.add(agentId); else next.delete(agentId); return next; });
  };
  const granted = existing ? new Set(existing.grants.filter((g) => g.projectId === id).map((g) => g.agentId)) : chosen;
  const changed = !existing || key.trim() !== '' || label.trim() !== existing.label || baseUrl !== existing.baseUrl;

  return (
    <Page title={existing ? existing.label : t('services.connect')} back={{ to: 'settings', label: t('nav.settings') }}>
      <div className="g one svc">
        <form
          className="g"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="lab">
            {t('services.service')}
            <span className="scope" role="radiogroup" aria-label={t('services.service')}>
              {TEMPLATES.map((x) => (
                <button type="button" key={x} role="radio" aria-checked={template === x} className={template === x ? 'on' : ''} disabled={existing !== undefined && existing.template !== x} onClick={() => pick(x)}>
                  {t(`services.template.${x}`)}
                </button>
              ))}
            </span>
          </div>
          <label className="lab">
            {t('services.name')}
            <input className="inp" value={label} maxLength={60} required dir="auto" onChange={(event) => setLabel(event.target.value)} />
          </label>
          <label className="lab">
            {t('services.address')}
            <input
              className="inp mono ltr"
              value={baseUrl}
              required
              readOnly={FIXED[template] !== undefined}
              placeholder="https://api.example.com/v1"
              onChange={(event) => {
                setBaseUrl(event.target.value);
                setCheck(null);
              }}
            />
          </label>
          <label className="lab">
            {existing ? t('services.new_key') : t('services.key')}
            <input
              className="inp mono ltr"
              type="password"
              autoComplete="off"
              value={key}
              required={!existing || baseUrl !== existing.baseUrl}
              minLength={8}
              placeholder={existing?.hasKey ? '••••••••••••' : template === 'github' ? 'github_pat_…' : template === 'linear' ? 'lin_api_…' : ''}
              onChange={(event) => {
                setKey(event.target.value);
                setCheck(null);
              }}
            />
          </label>
          <div className="note">{template === 'custom' ? t('services.custom_note') : t('services.sealed_note')}</div>
          <div className="hd" style={{ flexWrap: 'wrap' }}>
            <button type="button" className="btn" disabled={busy || !baseUrl || (!key.trim() && !existing?.hasKey)} onClick={() => void test()}>
              {t('services.test')}
            </button>
            {check ? (
              <span className="chip" style={{ cursor: 'default', whiteSpace: 'normal' }}>
                <Scr status={check.ok ? 'done' : 'failed'} />
                {check.detail}
              </span>
            ) : null}
          </div>
          {canOperate ? (
            <div className="hd" style={{ flexWrap: 'wrap' }}>
              <button className="btn primary" disabled={busy || !changed || !label.trim() || !baseUrl || (!existing && key.trim().length < 8)}>
                {existing ? t('services.save') : t('services.save_new')}
              </button>
              <button type="button" className="btn" onClick={back}>
                {existing ? t('services.done') : t('services.cancel')}
              </button>
              {existing ? (
                <button type="button" className="btn danger" style={{ marginInlineStart: 'auto' }} onClick={() => void remove()}>
                  {t('services.remove')}
                </button>
              ) : null}
            </div>
          ) : null}
        </form>
        <div className="pn">
          <header>
            {t('services.who')}
            <span className="num">{t('services.of', { on: granted.size, all: agents.length })}</span>
          </header>
          {agents.map((agent) => (
            <div key={agent.id} className="li static">
              <Mini role={agent.role} />
              <span className="grow">{agent.name}</span>
              <Toggle on={granted.has(agent.id)} disabled={!canOperate} onChange={(next) => grant(agent.id, next)} label={t('services.allow', { name: agent.name })} />
            </div>
          ))}
          <div className="li static">
            <span className="note" style={{ whiteSpace: 'normal' }}>
              {t('services.who_note')}
            </span>
          </div>
        </div>
      </div>
    </Page>
  );
}
