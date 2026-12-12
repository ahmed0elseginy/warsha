import { gateStage } from '@warsha/model';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useProject, useRun, useScope, useSession, useWarsha } from '../hooks.js';
import { usePrefs, type Language, type Theme } from '../prefs.js';
import { forgetIdentity } from '../session.js';
import { Page } from '../Shell.js';
import { Icon, Scr } from '../ui.js';

type SectionKey = 'general' | 'line' | 'engines' | 'about';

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
  const { canOperate } = useScope();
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
              forgetIdentity();
              location.reload();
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

function Engines() {
  const { t } = useTranslation();
  const engines = useWarsha((s) => s.engines?.engines) ?? [];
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
              <Scr status={engine.capabilities.sandbox ? 'done' : 'failed'} />
              {engine.capabilities.sandbox ? t('engines.sandboxed') : t('task.not_sandboxed')}
            </span>
          </div>
        ))}
      </div>
      <div className="banner">
        <Icon name="shield" />
        {t('form.not_sandboxed')}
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
  const [section, setSection] = useState<SectionKey>('general');
  const sections: SectionKey[] = ['general', 'line', 'engines', 'about'];
  return (
    <Page title={t('nav.settings')} back={{ to: 'more', label: t('nav.more') }}>
      <div className="g one" style={{ gridTemplateColumns: '180px minmax(0,1fr)', alignItems: 'start' }}>
        <div className="snav dsk">
          {sections.map((key) => (
            <button key={key} className={section === key ? 'on' : ''} onClick={() => setSection(key)}>
              {t(`settings.${key}`)}
            </button>
          ))}
        </div>
        <div className="row mob" style={{ flexWrap: 'nowrap', overflowX: 'auto' }}>
          {sections.map((key) => (
            <button key={key} className="chip" aria-pressed={section === key} onClick={() => setSection(key)}>
              {t(`settings.${key}`)}
            </button>
          ))}
        </div>
        <div style={{ maxWidth: 720 }}>{section === 'general' ? <General /> : section === 'line' ? <Line key="line" /> : section === 'engines' ? <Engines /> : <About />}</div>
      </div>
    </Page>
  );
}
