import type { QueryResult, SkillRef } from '@warsha/contracts';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { liveAgents } from '../derive.js';
import { useProject, useRun, useScope, useSession, useWarsha } from '../hooks.js';
import { Page } from '../Shell.js';
import { Empty, Icon, Mini, Toggle } from '../ui.js';

type ProjectSkills = QueryResult<'skills.project'>;

/** One skill as the screen shows it, whichever kind it is. */
interface Item {
  ref: SkillRef;
  name: string;
  description: string;
  body: string;
  where: 'project' | 'mine';
  folder: string | null;
  truncated: boolean;
}

/** The skills in this project's folder, read again whenever the screen opens. */
function useProjectSkills(projectId: string): { skills: ProjectSkills | null; error: string | null } {
  const { client } = useSession();
  const [skills, setSkills] = useState<ProjectSkills | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    client.query('skills.project', { projectId }).then(
      (result) => live && setSkills(result),
      (failure: unknown) => live && setError(failure instanceof Error ? failure.message : String(failure)),
    );
    return () => {
      live = false;
    };
  }, [client, projectId]);
  return { skills, error };
}

function useItems(projectId: string): { items: Item[]; problems: string[]; reading: boolean; error: string | null } {
  const { skills, error } = useProjectSkills(projectId);
  const mine = useWarsha((s) => s.node?.skills) ?? [];
  const items: Item[] = [
    ...(skills?.skills ?? []).map((s) => ({ ref: `project:${s.folder}` as SkillRef, name: s.name, description: s.description, body: s.body, where: 'project' as const, folder: s.folder, truncated: s.truncated })),
    ...mine.map((s) => ({ ref: `mine:${s.id}` as SkillRef, name: s.name, description: s.description, body: s.body, where: 'mine' as const, folder: null, truncated: false })),
  ];
  return { items, problems: skills?.problems ?? [], reading: skills === null && error === null, error };
}

/** Who in this project gets a skill: the agent ids. */
function useGranted(projectId: string, ref: SkillRef | null): Set<string> {
  const grants = useWarsha((s) => s.node?.skillGrants) ?? [];
  return new Set(grants.filter((g) => g.projectId === projectId && g.skill === ref).map((g) => g.agentId));
}

function Detail({ item }: { item: Item }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canOperate } = useScope();
  const run = useRun();
  const navigate = useNavigate();
  const agents = liveAgents(state);
  const granted = useGranted(id, item.ref);

  const remove = async () => {
    if (item.where !== 'mine' || !confirm(t('skills.remove_confirm', { name: item.name }))) return;
    if (await run({ type: 'skill.remove', payload: { skillId: item.ref.slice('mine:'.length) } })) void navigate({ to: '/p/$projectId/settings/skills', params: { projectId: id } });
  };
  const actions =
    item.where === 'mine' && canOperate ? (
      <>
        <Link className="btn sm" to="/p/$projectId/settings/skills/$skillRef/edit" params={{ projectId: id, skillRef: item.ref }}>
          {t('skills.edit')}
        </Link>
        <button className="btn sm danger" onClick={() => void remove()}>
          {t('skills.remove')}
        </button>
      </>
    ) : item.where === 'project' ? (
      <Link className="btn sm" to="/p/$projectId/files" params={{ projectId: id }}>
        {t('skills.in_files')}
      </Link>
    ) : null;

  return (
    <div className="g" style={{ alignContent: 'start', minWidth: 0 }}>
      <div className="hd" style={{ flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0, flex: '1 1 240px' }}>
          <div style={{ font: '500 16px/22px var(--f-ui)' }}>
            <bdi>{item.name}</bdi>
          </div>
          <div className="note">
            {item.where === 'project' ? (
              <>
                {t('skills.project_at')} <span className="mono ltr">.warsha/skills/{item.folder}</span>
              </>
            ) : (
              t('skills.mine_long')
            )}
          </div>
        </div>
        <span className="end dsk">{actions}</span>
      </div>
      {item.description ? <div className="note">{item.description}</div> : null}
      <div className="card mem" dir="auto">
        {item.body}
      </div>
      {item.truncated ? <div className="note">{t('skills.cut_off')}</div> : null}
      <div className="pn">
        <header>
          {t('skills.who')}
          <span className="num">{t('skills.of', { on: agents.filter((a) => granted.has(a.id)).length, all: agents.length })}</span>
        </header>
        {agents.map((agent) => (
          <div key={agent.id} className="li static">
            <Mini role={agent.role} />
            <span className="grow">{agent.name}</span>
            <Toggle
              on={granted.has(agent.id)}
              disabled={!canOperate}
              onChange={(next) => void run({ type: 'skill.grant', payload: { skill: item.ref, projectId: id, agentId: agent.id, allowed: next } })}
              label={t('skills.give', { name: agent.name })}
            />
          </div>
        ))}
      </div>
      <div className="note">{item.where === 'project' ? t('skills.engines_project') : t('skills.engines')}</div>
      <div className="hd mob">{actions}</div>
    </div>
  );
}

/**
 * Stage 14: Settings → Skills and tools. A skill is a file of instructions an agent reads when
 * a task needs it. None reaches an agent until the owner switches it on for that agent.
 */
export function Skills() {
  const { t } = useTranslation();
  const { id } = useProject();
  const { canOperate } = useScope();
  const { skillRef } = useParams({ strict: false });
  const { items, problems, reading, error } = useItems(id);
  const grants = useWarsha((s) => s.node?.skillGrants) ?? [];
  const selected = items.find((item) => item.ref === skillRef) ?? (skillRef ? undefined : items[0]);
  const title = t('skills.title');

  const actions = canOperate ? (
    <Link className="btn sm primary" to="/p/$projectId/settings/skills/new" params={{ projectId: id }}>
      {t('skills.add')}
    </Link>
  ) : null;

  const row = (item: Item) => {
    const count = grants.filter((g) => g.projectId === id && g.skill === item.ref).length;
    return (
      <Link key={item.ref} className="li" aria-current={selected?.ref === item.ref ? 'true' : undefined} to="/p/$projectId/settings/skills/$skillRef" params={{ projectId: id, skillRef: item.ref }}>
        <span className="grow">
          <bdi>{item.name}</bdi>
          <span className="sub">{item.where === 'project' ? t('skills.project_short', { folder: item.folder }) : t('skills.mine_short')}</span>
        </span>
        {count > 0 ? <span className="num">{t('skills.agents', { count })}</span> : null}
      </Link>
    );
  };

  if (!reading && items.length === 0) {
    return (
      <Page title={title} back={{ to: 'settings', label: t('nav.settings') }} actions={actions}>
        <div className="card">
          <Empty title={t('skills.none')}>{t('skills.none_note')}</Empty>
        </div>
        {problems.length > 0 ? <div className="note">{problems.join(' ')}</div> : null}
        {error ? <div className="banner bad">{error}</div> : null}
      </Page>
    );
  }
  return (
    <Page title={skillRef && selected ? selected.name : title} back={{ to: 'settings', label: t('nav.settings') }} actions={actions} fill>
      <div className="g cols-list h100" style={{ gridTemplateColumns: '300px minmax(0,1fr)' }}>
        <div className={skillRef ? 'g dsk' : 'g'} style={{ alignContent: 'start' }}>
          {error ? <div className="banner bad">{error}</div> : null}
          <div className="pn">
            <header>
              {t('skills.skills')}
              <span className="num">{items.length}</span>
            </header>
            {reading ? <div className="li static note">{t('skills.reading')}</div> : items.map(row)}
          </div>
          {problems.length > 0 ? (
            <div className="note" dir="ltr">
              {problems.join(' ')}
            </div>
          ) : null}
          <div className="note">{t('skills.how')}</div>
        </div>
        {selected ? (
          <Detail key={selected.ref} item={selected} />
        ) : (
          <div className="card dsk">
            <Empty title={reading ? t('skills.reading') : t('skills.gone')} />
          </div>
        )}
      </div>
    </Page>
  );
}

/** Add a skill of your own, or change one. Every agent starts without it. */
export function SkillForm() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { skillRef } = useParams({ strict: false });
  const navigate = useNavigate();
  const run = useRun();
  const existing = useWarsha((s) => s.node?.skills.find((x) => `mine:${x.id}` === skillRef));
  const [name, setName] = useState(existing?.name ?? '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const [body, setBody] = useState(existing?.body ?? '');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const agents = liveAgents(state);

  const save = async () => {
    setBusy(true);
    const fields = { name: name.trim(), description: description.trim(), body };
    const done = existing ? await run({ type: 'skill.edit', payload: { skillId: existing.id, ...fields } }) : await run({ type: 'skill.add', payload: fields });
    if (done && !existing && 'skillId' in done) {
      for (const agentId of chosen) await run({ type: 'skill.grant', payload: { skill: `mine:${done.skillId}`, projectId: id, agentId, allowed: true } });
    }
    setBusy(false);
    if (!done) return;
    const ref = existing ? `mine:${existing.id}` : 'skillId' in done ? `mine:${done.skillId}` : null;
    if (ref) void navigate({ to: '/p/$projectId/settings/skills/$skillRef', params: { projectId: id, skillRef: ref }, replace: true });
  };
  const toggle = (agentId: string, next: boolean) =>
    setChosen((before) => {
      const after = new Set(before);
      if (next) after.add(agentId);
      else after.delete(agentId);
      return after;
    });

  return (
    <Page title={existing ? existing.name : t('skills.add')} back={{ to: 'settings', label: t('nav.settings') }}>
      <div className="g one svc">
        <form
          className="g"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="lab">
            {t('skills.name')}
            <input className="inp" value={name} maxLength={80} required dir="auto" placeholder={t('skills.name_hint')} onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="lab">
            {t('skills.when')}
            <input className="inp" value={description} maxLength={400} dir="auto" placeholder={t('skills.when_hint')} onChange={(event) => setDescription(event.target.value)} />
          </label>
          <label className="lab">
            {t('skills.body')}
            <textarea className="area" style={{ minHeight: 220 }} value={body} maxLength={20_000} required dir="auto" placeholder={t('skills.body_hint')} onChange={(event) => setBody(event.target.value)} />
          </label>
          <div className="note">{t('skills.form_note')}</div>
          <div className="hd" style={{ flexWrap: 'wrap' }}>
            <button className="btn primary" disabled={busy || !name.trim() || !body.trim()}>
              {existing ? t('skills.save') : t('skills.save_new')}
            </button>
            <button type="button" className="btn" onClick={() => window.history.back()}>
              {t('skills.cancel')}
            </button>
          </div>
        </form>
        {existing ? null : (
          <div className="pn">
            <header>
              {t('skills.who')}
              <span className="num">{t('skills.of', { on: chosen.size, all: agents.length })}</span>
            </header>
            {agents.map((agent) => (
              <div key={agent.id} className="li static">
                <Mini role={agent.role} />
                <span className="grow">{agent.name}</span>
                <Toggle on={chosen.has(agent.id)} onChange={(next) => toggle(agent.id, next)} label={t('skills.give', { name: agent.name })} />
              </div>
            ))}
            <div className="li static">
              <span className="note" style={{ whiteSpace: 'normal' }}>
                {t('skills.who_note')}
              </span>
            </div>
          </div>
        )}
      </div>
    </Page>
  );
}

/** The row in Settings → Connections that opens Skills and tools. */
export function SkillsLink() {
  const { t } = useTranslation();
  const { id } = useProject();
  const mine = useWarsha((s) => s.node?.skills.length) ?? 0;
  return (
    <div className="g">
      <div>
        <div style={{ font: '500 16px/24px var(--f-ui)' }}>{t('skills.title')}</div>
        <div className="note">{t('skills.settings_note')}</div>
      </div>
      <div className="pn">
        <Link className="li" to="/p/$projectId/settings/skills" params={{ projectId: id }}>
          <Icon name="file" />
          <span className="grow">
            {t('skills.open')}
            <span className="sub">{t('skills.mine_count', { count: mine })}</span>
          </span>
        </Link>
      </div>
    </div>
  );
}
