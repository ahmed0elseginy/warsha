import type { NoteView, ProjectState } from '@warsha/contracts';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dateOf, timeOf } from '../format.js';
import { useProject, useRun, useScope, useSession } from '../hooks.js';
import { Page } from '../Shell.js';
import { useToasts } from '../toast.js';
import { Dialog, Empty, Icon, Mini } from '../ui.js';

/** "today 09:24" for today, "3 Dec" before. */
function when(iso: string, today: string): string {
  return new Date(iso).toDateString() === new Date().toDateString() ? `${today} ${timeOf(iso)}` : dateOf(iso);
}

function authorName(note: NoteView, state: ProjectState): string | null {
  if (note.by.kind !== 'agent') return null;
  const id = note.by.agentId;
  return state.agents.find((a) => a.id === id)?.name ?? null;
}

function taskKey(state: ProjectState, taskId: string | null): string | null {
  return taskId === null ? null : (state.tasks.find((t) => t.id === taskId)?.key ?? null);
}

/** Adds a rule, or edits any note. Secrets are taken out by the node before it keeps the text. */
function NoteForm({ note, onClose }: { note: NoteView | null; onClose: (noteId?: string) => void }) {
  const { t } = useTranslation();
  const { id } = useProject();
  const run = useRun();
  const [title, setTitle] = useState(note?.title ?? '');
  const [body, setBody] = useState(note?.body ?? '');
  const [busy, setBusy] = useState(false);
  const label = note ? t('memory.edit_title', { key: note.key }) : t('memory.add');
  return (
    <Dialog label={label} onClose={() => onClose()}>
      <form
        className="g"
        style={{ gap: 12 }}
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          const done = note
            ? run({ type: 'note.edit', payload: { projectId: id, noteId: note.id, title: title.trim(), body: body.trim() } }).then((r) => (r ? note.id : null))
            : run({ type: 'note.add', payload: { projectId: id, title: title.trim(), body: body.trim() } }).then((r) => r?.noteId ?? null);
          void done.then((noteId) => {
            setBusy(false);
            if (noteId) onClose(noteId);
          });
        }}
      >
        <div className="t-heading">{label}</div>
        <label className="lab">
          {t('memory.title')}
          <input className="inp" value={title} maxLength={140} required autoFocus dir="auto" onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label className="lab">
          {t('memory.body')}
          <textarea className="area" style={{ minHeight: 120, maxHeight: 320 }} value={body} maxLength={8000} dir="auto" onChange={(event) => setBody(event.target.value)} placeholder={t('memory.body_hint')} />
        </label>
        <div className="note">{t('memory.secrets_note')}</div>
        <div className="hd">
          <button className="btn primary" disabled={busy || !title.trim()}>
            {note ? t('memory.save') : t('memory.add')}
          </button>
          <button type="button" className="btn" onClick={() => onClose()}>
            {t('memory.cancel')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function NoteDetail({ note, onEdit }: { note: NoteView; onEdit: () => void }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canOperate } = useScope();
  const run = useRun();
  const author = authorName(note, state);
  const from = taskKey(state, note.taskId);
  const source =
    note.kind === 'rule'
      ? t('memory.rule_from_you')
      : from
        ? t('memory.learned_by_on', { name: author ?? t('memory.an_agent'), task: from })
        : t('memory.learned_by', { name: author ?? t('memory.an_agent') });
  const meta = [source, t('memory.written', { when: when(note.createdAt, t('memory.today')) }), note.editedAt ? t('memory.edited', { when: when(note.editedAt, t('memory.today')) }) : null].filter(Boolean).join(' · ');
  const actions = canOperate ? (
    note.forgotten ? (
      <button className="btn sm" onClick={() => void run({ type: 'note.restore', payload: { projectId: id, noteId: note.id } })}>
        {t('memory.restore')}
      </button>
    ) : (
      <>
        <button className="btn sm" onClick={onEdit}>
          {t('memory.edit')}
        </button>
        <button className="btn sm danger" onClick={() => void run({ type: 'note.forget', payload: { projectId: id, noteId: note.id } })}>
          {t('memory.forget')}
        </button>
      </>
    )
  ) : null;
  const uses = [...note.uses].reverse();
  return (
    <div className="g" style={{ alignContent: 'start' }}>
      <div className="hd">
        <div style={{ minWidth: 0 }}>
          <div style={{ font: '500 16px/22px var(--f-ui)', overflowWrap: 'anywhere' }}>
            <span className="tag ltr" style={{ marginInlineEnd: 8 }}>
              {note.key}
            </span>
            <bdi>{note.title}</bdi>
          </div>
          <div className="note">{meta}</div>
        </div>
        <span className="end dsk">{actions}</span>
      </div>
      {note.forgotten ? <div className="banner">{t('memory.forgotten_note')}</div> : null}
      {note.body ? (
        <div className="card mem" dir="auto">
          {note.body}
        </div>
      ) : null}
      <div className="pn">
        <header>
          {t('memory.used_where')}
          <span className="num">{t('memory.times', { count: note.useCount })}</span>
        </header>
        {uses.length === 0 ? <div className="li note" style={{ cursor: 'default' }}>{t('memory.not_used')}</div> : null}
        {uses.map((use, index) => {
          const agent = state.agents.find((a) => a.id === use.agentId);
          const key = taskKey(state, use.taskId);
          return (
            <div key={`${use.at}:${index}`} className="li" style={{ cursor: 'default' }}>
              {agent ? <Mini role={agent.role} /> : null}
              <span className="grow">
                <bdi>{agent?.name ?? t('memory.an_agent')}</bdi> <bdi>{use.how}</bdi>
                <span className="sub">
                  {key ? (
                    <>
                      <span className="ltr">{key}</span> ·{' '}
                    </>
                  ) : null}
                  {when(use.at, t('memory.today'))}
                </span>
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
 * Plan 3.9: what the agents of this project have been told and have learned, in plain text
 * the person can read, correct or forget, with where each note was used.
 */
export function Memory() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { client } = useSession();
  const { canOperate } = useScope();
  const push = useToasts((s) => s.push);
  const navigate = useNavigate();
  const { noteId } = useParams({ strict: false });
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<string[] | null>(null);
  const [form, setForm] = useState<{ note: NoteView | null } | null>(null);

  const words = query.trim();
  useEffect(() => {
    if (!words) {
      setFound(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      client.query('memory.search', { projectId: id, query: words }).then(
        (result) => live && setFound(result.noteIds),
        () => live && setFound([]),
      );
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, id, words, state.notes]);

  const notes = state.notes;
  const live = notes.filter((n) => !n.forgotten);
  const rules = live.filter((n) => n.kind === 'rule').reverse();
  const learned = live.filter((n) => n.kind === 'learned').reverse();
  const forgotten = notes.filter((n) => n.forgotten).reverse();
  const matches = found ? found.map((nid) => notes.find((n) => n.id === nid)).filter((n): n is NoteView => n !== undefined) : null;
  const first = matches?.[0] ?? rules[0] ?? learned[0] ?? forgotten[0];
  const selected = notes.find((n) => n.id === noteId) ?? (noteId ? undefined : first);

  const exportAll = () => {
    client.query('memory.export', { projectId: id }).then(
      ({ fileName, markdown }) => {
        const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      },
      (failure: unknown) => push(failure instanceof Error ? failure.message : String(failure)),
    );
  };

  const row = (note: NoteView) => {
    const author = authorName(note, state);
    const from = taskKey(state, note.taskId);
    const sub =
      note.kind === 'rule'
        ? t('memory.you_on', { when: when(note.createdAt, t('memory.today')) })
        : [author ?? t('memory.an_agent'), from ? t('memory.from_task', { task: from }) : null].filter(Boolean).join(' · ');
    return (
      <Link key={note.id} className="li" aria-current={selected?.id === note.id ? 'true' : undefined} to="/p/$projectId/memory/$noteId" params={{ projectId: id, noteId: note.id }}>
        <span className="grow">
          <bdi>{note.title}</bdi>
          <span className="sub">{sub}</span>
        </span>
        {note.useCount > 0 ? <span className="num">{note.useCount}</span> : null}
      </Link>
    );
  };
  const panel = (title: string, list: NoteView[]) =>
    list.length === 0 ? null : (
      <div className="pn">
        <header>
          {title}
          <span className="num">{list.length}</span>
        </header>
        {list.map(row)}
      </div>
    );

  const title = t('nav.memory');
  const actions = (
    <>
      {notes.length > 0 ? (
        <button className="btn sm" onClick={exportAll}>
          {t('memory.export')}
        </button>
      ) : null}
      {canOperate ? (
        <button className="btn sm primary" onClick={() => setForm({ note: null })}>
          {t('memory.add')}
        </button>
      ) : null}
    </>
  );
  const formDialog = form ? (
    <NoteForm
      note={form.note}
      onClose={(saved) => {
        setForm(null);
        if (saved) void navigate({ to: '/p/$projectId/memory/$noteId', params: { projectId: id, noteId: saved } });
      }}
    />
  ) : null;

  if (notes.length === 0) {
    return (
      <Page title={title} actions={actions}>
        <div className="card">
          <Empty title={t('memory.none')}>{t('memory.none_note')}</Empty>
        </div>
        {formDialog}
      </Page>
    );
  }
  return (
    <Page title={noteId && selected ? selected.key : title} back={noteId ? { to: 'memory', label: title } : undefined} actions={actions} fill>
      <div className="g cols-list h100" style={{ gridTemplateColumns: '300px minmax(0,1fr)' }}>
        <div className={noteId ? 'g dsk' : 'g'} style={{ alignContent: 'start' }}>
          <label className="field">
            <Icon name="search" />
            <input className="bare" type="search" value={query} placeholder={t('memory.search')} aria-label={t('memory.search')} dir="auto" onChange={(event) => setQuery(event.target.value)} />
          </label>
          {matches ? (
            matches.length > 0 ? (
              panel(t('memory.results'), matches)
            ) : (
              <div className="note">{t('memory.no_match', { query: words })}</div>
            )
          ) : (
            <>
              {panel(t('memory.rules'), rules)}
              {panel(t('memory.learned'), learned)}
              {panel(t('memory.forgotten'), forgotten)}
            </>
          )}
          <div className="note">{t('memory.how')}</div>
        </div>
        {selected ? (
          <div className={noteId ? 'g' : 'g dsk'} style={{ alignContent: 'start' }}>
            <NoteDetail key={selected.id} note={selected} onEdit={() => setForm({ note: selected })} />
          </div>
        ) : (
          <div className="card dsk">
            <Empty title={t('memory.gone')} />
          </div>
        )}
      </div>
      {formDialog}
    </Page>
  );
}
