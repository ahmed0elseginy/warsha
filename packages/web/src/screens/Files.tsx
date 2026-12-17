import type { QueryResult, TaskView } from '@warsha/contracts';
import { gateStage } from '@warsha/model';
import { Link } from '@tanstack/react-router';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useProject, useSession } from '../hooks.js';
import { Page } from '../Shell.js';
import { useToasts } from '../toast.js';
import { Empty, Icon, Mini } from '../ui.js';

type Listing = QueryResult<'files.list'>;
type FileText = QueryResult<'files.read'>;
type Diff = QueryResult<'task.diff'>;

/** The most lines drawn at once; longer files say how many are left out. */
const MAX_LINES = 5000;
/** The most rows a search shows. */
const MAX_FOUND = 200;

interface Folder {
  name: string;
  path: string;
  folders: Map<string, Folder>;
  files: { name: string; path: string; hidden: boolean }[];
}

function buildTree(files: Listing['files']): Folder {
  const root: Folder = { name: '', path: '', folders: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split('/');
    let at = root;
    for (const part of parts.slice(0, -1)) {
      let next = at.folders.get(part);
      if (!next) {
        next = { name: part, path: at.path ? `${at.path}/${part}` : part, folders: new Map(), files: [] };
        at.folders.set(part, next);
      }
      at = next;
    }
    at.files.push({ name: parts.at(-1) ?? file.path, path: file.path, hidden: file.hidden });
  }
  return root;
}

/** The folders that lead to a file: "src/a/b.ts" gives "src" and "src/a". */
function parentsOf(path: string): string[] {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

/** Splits a patch into the lines of each file, as the Review screen does. */
function patchOf(patch: string, path: string): string[] {
  const lines: string[] = [];
  let mine = false;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) mine = line.endsWith(` b/${path}`);
    else if (mine) lines.push(line);
  }
  return lines;
}

/** The line numbers, in the file as it is now, that the patch added or changed. */
export function changedLines(patch: string[]): Set<number> {
  const marked = new Set<number>();
  let line = 0;
  for (const text of patch) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (line === 0 || text.startsWith('\\')) continue;
    if (text.startsWith('+') && !text.startsWith('+++')) {
      marked.add(line);
      line += 1;
    } else if (!text.startsWith('-')) {
      line += 1;
    }
  }
  return marked;
}

function FileView({ task, path, hidden, diff, onBack }: { task: TaskView | null; path: string; hidden: boolean; diff: Diff | null; onBack: () => void }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { client } = useSession();
  const push = useToasts((s) => s.push);
  const [file, setFile] = useState<FileText | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stamp = task ? `${task.checkpoints.length}` : '';

  useEffect(() => {
    if (hidden) return;
    let live = true;
    setFile(null);
    client.query('files.read', { projectId: id, taskId: task?.id ?? null, path }).then(
      (result) => live && (setFile(result), setError(null)),
      (failure: unknown) => live && setError(failure instanceof Error ? failure.message : String(failure)),
    );
    return () => {
      live = false;
    };
  }, [client, id, task?.id, path, hidden, stamp]);

  const changed = diff?.files.find((f) => f.path === path) ?? null;
  const marked = useMemo(() => (changed && diff ? changedLines(patchOf(diff.patch, path)) : new Set<number>()), [changed, diff, path]);
  const assignee = task ? state.agents.find((a) => a.id === task.assigneeId) : undefined;
  const lines = file?.available ? file.text.replace(/\n$/, '').split('\n') : [];
  const atGate = task !== null && task.stage === gateStage(state);

  const where = task ? t('files.in_copy', { key: task.key }) : t('files.in_project');
  const meta = [
    where,
    changed ? (assignee ? t(`files.${changed.status === 'added' ? 'added_by' : 'changed_by'}`, { name: assignee.name }) : t(`files.${changed.status === 'added' ? 'new' : 'changed'}`)) : null,
    file?.available ? t('files.lines', { count: lines.length }) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const copy = () => {
    void navigator.clipboard?.writeText(path).then(
      () => push(t('files.copied')),
      () => push(path),
    );
  };
  const actions = (
    <>
      {atGate && changed && task ? (
        <Link className="btn sm" to="/p/$projectId/review/$taskId" params={{ projectId: id, taskId: task.id }}>
          {t('files.show_change')}
        </Link>
      ) : null}
      <button className="btn sm" onClick={copy}>
        {t('files.copy_path')}
      </button>
    </>
  );

  let body;
  if (hidden) body = <div className="banner">{t('files.hidden_note')}</div>;
  else if (error) body = <div className="banner bad">{error}</div>;
  else if (!file) body = <div className="note">{t('files.reading')}</div>;
  else if (!file.available) body = <div className="banner">{file.note}</div>;
  else
    body = (
      <div className="diff">
        <header>
          <bdi className="grow" style={{ overflowWrap: 'anywhere' }}>
            {path}
          </bdi>
          {marked.size > 0 ? <span className="plus">{t('files.changed_lines', { count: marked.size })}</span> : null}
        </header>
        <div className="lines">
          {lines.slice(0, MAX_LINES).map((text, index) => (
            <div key={index} className={marked.has(index + 1) ? 'a' : undefined}>
              <span className="ln" aria-hidden="true">
                {index + 1}
              </span>
              {text}
            </div>
          ))}
        </div>
      </div>
    );

  return (
    <div className="g" style={{ alignContent: 'start' }}>
      <button className="btn sm mob" style={{ justifySelf: 'start' }} onClick={onBack}>
        <Icon name="back" />
        {t('files.all_files')}
      </button>
      <div className="hd" style={{ flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0, flex: '1 1 240px' }}>
          <div className="mono ltr" style={{ font: '500 15px/22px var(--f-mono)', overflowWrap: 'anywhere' }}>
            {path}
          </div>
          <div className="note">{meta}</div>
        </div>
        <span className="end dsk">{actions}</span>
      </div>
      {body}
      {file?.available && (file.truncated || lines.length > MAX_LINES) ? <div className="note">{t('files.cut_off')}</div> : null}
      {marked.size > 0 ? <div className="note">{atGate ? t('files.marked_note_gate') : t('files.marked_note')}</div> : null}
      <div className="hd mob">{actions}</div>
    </div>
  );
}

/**
 * Stage 14: the files of the project folder, or of one task's copy, for reading. Nothing on
 * this screen writes to a folder, so it can never race an agent.
 */
export function Files() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { client } = useSession();
  const copies = state.tasks.filter((task) => task.stage !== 'shipped' && task.workspace.state === 'ready' && task.workspace.branch !== null);
  const [placeId, setPlaceId] = useState<string | null>(null);
  const task = copies.find((c) => c.id === placeId) ?? null;
  const [listing, setListing] = useState<Listing | null>(null);
  const [diff, setDiff] = useState<Diff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  // The project's branch, kept once known, so its button keeps its name while a task is open.
  const [projectLabel, setProjectLabel] = useState<string | null>(null);
  const stamp = task ? `${task.checkpoints.length}` : '';

  useEffect(() => {
    let live = true;
    setListing(null);
    setDiff(null);
    client.query('files.list', { projectId: id, taskId: task?.id ?? null }).then(
      (result) => {
        if (!live) return;
        setListing(result);
        setError(null);
        if (!task && result.available) setProjectLabel(result.label);
      },
      (failure: unknown) => live && setError(failure instanceof Error ? failure.message : String(failure)),
    );
    if (task) {
      client.query('task.diff', { projectId: id, taskId: task.id }).then(
        (result) => live && setDiff(result.available ? result : null),
        () => undefined,
      );
    }
    return () => {
      live = false;
    };
  }, [client, id, task?.id, stamp]);

  // Folders holding a changed file start open, so the task's work is in view.
  useEffect(() => {
    if (!diff) return;
    setExpanded((before) => new Set([...before, ...diff.files.flatMap((f) => parentsOf(f.path))]));
  }, [diff]);

  const tree = useMemo(() => buildTree(listing?.files ?? []), [listing]);
  const changed = useMemo(() => new Map((diff?.files ?? []).map((f) => [f.path, f.status])), [diff]);
  const assignee = task ? state.agents.find((a) => a.id === task.assigneeId) : undefined;
  const words = query.trim().toLowerCase();
  const found = words && listing ? listing.files.filter((f) => f.path.toLowerCase().includes(words)) : null;
  const openFile = listing?.files.find((f) => f.path === open) ?? null;

  const choose = (next: string | null) => {
    setPlaceId(next);
    setOpen(null);
  };
  const toggle = (path: string) =>
    setExpanded((before) => {
      const next = new Set(before);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const mark = (path: string) => {
    const status = changed.get(path);
    if (!status) return null;
    return (
      <>
        {assignee ? <Mini role={assignee.role} /> : null}
        <span className="tag">{t(status === 'added' ? 'files.new' : 'files.changed')}</span>
      </>
    );
  };
  const fileRow = (file: { name: string; path: string; hidden: boolean }, depth: number, label = file.name) => (
    <button key={file.path} className="li" aria-current={open === file.path ? 'true' : undefined} style={{ minHeight: 32, paddingInlineStart: 12 + depth * 16 }} onClick={() => setOpen(file.path)}>
      <Icon name={file.hidden ? 'lock' : 'file'} />
      <bdi className="grow mono ltr" style={{ fontSize: 13, overflowWrap: 'anywhere' }}>
        {label}
      </bdi>
      {file.hidden ? <span className="tag">{t('files.hidden')}</span> : mark(file.path)}
    </button>
  );
  const folderRows = (folder: Folder, depth: number): ReactNode[] => {
    const rows: ReactNode[] = [];
    for (const child of [...folder.folders.values()].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const isOpen = expanded.has(child.path);
      rows.push(
        <button key={`d:${child.path}`} className="li" aria-expanded={isOpen} style={{ minHeight: 32, paddingInlineStart: 12 + depth * 16 }} onClick={() => toggle(child.path)}>
          <Icon name="folder" />
          <bdi className="grow mono ltr" style={{ fontSize: 13 }}>
            {child.name}
          </bdi>
        </button>,
      );
      if (isOpen) rows.push(...folderRows(child, depth + 1));
    }
    for (const file of folder.files) rows.push(fileRow(file, depth));
    return rows;
  };

  const places = [{ id: null as string | null, label: projectLabel ?? t('files.project') }, ...copies.map((c) => ({ id: c.id, label: c.key }))];
  const placePicker =
    places.length <= 3 ? (
      <span className="scope" role="radiogroup" aria-label={t('files.place')}>
        {places.map((p) => (
          <button key={p.id ?? 'project'} role="radio" aria-checked={placeId === p.id} className={placeId === p.id ? 'on' : ''} onClick={() => choose(p.id)}>
            <bdi className="ltr">{p.label}</bdi>
          </button>
        ))}
      </span>
    ) : (
      <select className="inp" aria-label={t('files.place')} value={placeId ?? ''} onChange={(event) => choose(event.target.value || null)}>
        {places.map((p) => (
          <option key={p.id ?? 'project'} value={p.id ?? ''}>
            {p.label}
          </option>
        ))}
      </select>
    );

  let list;
  if (error) list = <div className="banner bad">{error}</div>;
  else if (!listing) list = <div className="note">{t('files.reading')}</div>;
  else if (!listing.available) list = <div className="banner">{listing.note}</div>;
  else if (listing.files.length === 0) list = <Empty title={t('files.none')} />;
  else if (found)
    list =
      found.length === 0 ? (
        <div className="note">{t('files.no_match', { query: query.trim() })}</div>
      ) : (
        found.slice(0, MAX_FOUND).map((file) => fileRow({ ...file, name: file.path }, 0))
      );
  else list = folderRows(tree, 0);

  return (
    <Page title={t('nav.files')} fill>
      <div className="g cols-list h100" style={{ gridTemplateColumns: '300px minmax(0,1fr)' }}>
        <div className={open ? 'g dsk' : 'g'} style={{ alignContent: 'start' }}>
          <label className="field">
            <Icon name="search" />
            <input className="bare" type="search" value={query} placeholder={t('files.find')} aria-label={t('files.find')} onChange={(event) => setQuery(event.target.value)} />
          </label>
          <div className="pn">
            <header>{placePicker}</header>
            {list}
          </div>
          {listing?.truncated ? <div className="note">{t('files.too_many')}</div> : null}
          <div className="note">{t('files.how')}</div>
        </div>
        {open ? (
          <div className="g" style={{ alignContent: 'start', minWidth: 0 }}>
            <FileView key={`${task?.id ?? ''}:${open}`} task={task} path={open} hidden={openFile?.hidden ?? false} diff={diff} onBack={() => setOpen(null)} />
          </div>
        ) : (
          <div className="card dsk">
            <Empty title={t('files.pick')}>{task ? t('files.pick_task', { key: task.key }) : t('files.pick_note')}</Empty>
          </div>
        )}
      </div>
    </Page>
  );
}
