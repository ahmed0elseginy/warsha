import type { QueryResult, TaskView } from '@warsha/contracts';
import { gateStage } from '@warsha/model';
import { Link, useParams } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { gateTasks, staffed } from '../derive.js';
import { useProject, useRun, useScope, useSession } from '../hooks.js';
import { Page } from '../Shell.js';
import { Dialog, Empty, Icon, Scr } from '../ui.js';

type Diff = QueryResult<'task.diff'>;
type PreviewLink = QueryResult<'task.preview'>;

/**
 * The task's folder as a browser shows it. The node serves it under a link that works for
 * an hour, as an origin of its own: the page cannot read or act as the app.
 */
function Preview({ task }: { task: TaskView }) {
  const { t } = useTranslation();
  const { id } = useProject();
  const { client } = useSession();
  const [link, setLink] = useState<PreviewLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState<string | null>(null);
  const [width, setWidth] = useState<'phone' | 'desktop'>('desktop');
  const [reload, setReload] = useState(0);
  const stamp = `${task.checkpoints.length}:${task.workspace.state}`;

  useEffect(() => {
    let live = true;
    client.query('task.preview', { projectId: id, taskId: task.id }).then(
      (result) => live && (setLink(result), setError(null)),
      (failure: unknown) => live && setError(failure instanceof Error ? failure.message : String(failure)),
    );
    return () => {
      live = false;
    };
  }, [client, id, task.id, stamp]);

  if (error) return <div className="banner bad">{error}</div>;
  if (!link) return <div className="note">{t('preview.loading')}</div>;
  if (!link.available || !link.url) {
    return (
      <div className="card">
        <Empty title={t('preview.none')}>{link.note}</Empty>
      </div>
    );
  }
  const shown = page && link.pages.includes(page) ? page : (link.pages[0] ?? '');
  const src = `${link.url}${shown.split('/').map(encodeURIComponent).join('/')}`;
  return (
    <div className="g preview" style={{ gridTemplateRows: 'auto minmax(0,1fr)', minHeight: 0 }}>
      <div className="hd" style={{ flexWrap: 'wrap' }}>
        {link.pages.length > 1 ? (
          <select className="inp ltr" style={{ width: 'auto', maxWidth: 260 }} value={shown} onChange={(event) => setPage(event.target.value)} aria-label={t('preview.page')}>
            {link.pages.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        ) : (
          <span className="mono ltr note">{shown}</span>
        )}
        <span className="scope" role="radiogroup" aria-label={t('preview.width')}>
          {(['phone', 'desktop'] as const).map((w) => (
            <button key={w} role="radio" aria-checked={width === w} className={width === w ? 'on' : ''} onClick={() => setWidth(w)}>
              {t(`preview.${w}`)}
            </button>
          ))}
        </span>
        <span className="end">
          <button className="btn sm" onClick={() => setReload((n) => n + 1)}>
            {t('preview.reload')}
          </button>
          <a className="btn sm" href={src} target="_blank" rel="noopener noreferrer">
            {t('preview.open')}
          </a>
        </span>
      </div>
      <div className={`frame ${width}`}>
        <iframe key={`${src}:${reload}`} src={src} title={t('preview.title', { key: task.key })} sandbox="allow-scripts allow-forms allow-modals" referrerPolicy="no-referrer" />
      </div>
      <div className="note">{t('preview.note')}</div>
    </div>
  );
}

/** Splits one patch into the part for each file. */
function splitPatch(patch: string): Map<string, string[]> {
  const parts = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const path = / b\/(.+)$/.exec(line)?.[1] ?? line;
      current = [];
      parts.set(path, current);
    } else if (current && !/^(index |--- |\+\+\+ |new file|deleted file|similarity|rename )/.test(line)) {
      current.push(line);
    }
  }
  return parts;
}

function SendBack({ task, onClose }: { task: TaskView; onClose: () => void }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const run = useRun();
  const gate = gateStage(state);
  const stages = state.stages.filter((s) => s.key !== gate);
  // The last station with an agent: at one without, nobody would read the reason.
  const [to, setTo] = useState((stages.filter((s) => staffed(state, s.key)).at(-1) ?? stages.at(-1))?.key ?? '');
  const [reason, setReason] = useState('');
  return (
    <Dialog label={t('review.send_back')} onClose={onClose}>
      <form
        className="g"
        style={{ gap: 12 }}
        onSubmit={(event) => {
          event.preventDefault();
          void run({ type: 'task.sendBack', payload: { projectId: id, taskId: task.id, to, reason: reason.trim() } }).then((done) => done && onClose());
        }}
      >
        <div className="t-heading">{t('review.send_back_title', { key: task.key })}</div>
        <label className="lab">
          {t('review.to_station')}
          <select className="inp" value={to} onChange={(event) => setTo(event.target.value)}>
            {stages.map((stage) => (
              <option key={stage.key} value={stage.key}>
                {stage.name}
                {staffed(state, stage.key) ? '' : ` · ${t('floor.vacant')}`}
              </option>
            ))}
          </select>
        </label>
        <label className="lab">
          {t('review.reason')}
          <textarea className="area" value={reason} required autoFocus onChange={(event) => setReason(event.target.value)} placeholder={t('review.reason_hint')} />
        </label>
        <div className="hd">
          <button className="btn primary" disabled={!reason.trim() || !to}>
            {t('review.send_back')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('form.cancel')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function Gate({ task }: { task: TaskView }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { client } = useSession();
  const { canOperate } = useScope();
  const run = useRun();
  const [diff, setDiff] = useState<Diff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [view, setView] = useState<'changes' | 'preview'>('changes');
  const stamp = `${task.checkpoints.length}:${task.publish.state}:${task.updatedAt}`;

  useEffect(() => {
    let live = true;
    client.query('task.diff', { projectId: id, taskId: task.id }).then(
      (result) => live && (setDiff(result), setError(null)),
      (failure: unknown) => live && setError(failure instanceof Error ? failure.message : String(failure)),
    );
    return () => {
      live = false;
    };
  }, [client, id, task.id, stamp]);

  const parts = useMemo(() => splitPatch(diff?.patch ?? ''), [diff]);
  const shownFile = diff?.files.find((f) => f.path === file) ?? diff?.files[0];
  const lines = shownFile ? (parts.get(shownFile.path) ?? []) : [];
  const added = diff?.files.reduce((sum, f) => sum + f.additions, 0) ?? 0;
  const removed = diff?.files.reduce((sum, f) => sum + f.deletions, 0) ?? 0;
  const { publish, workspace } = task;
  const builders = state.threads.filter((x) => x.taskId === task.id).map((x) => state.agents.find((a) => a.id === x.agentId)?.name).filter(Boolean);
  const ship = (how: 'merge-local' | 'mark' | 'check-pr') => void run({ type: 'task.ship', payload: { projectId: id, taskId: task.id, how } });

  return (
    <div className="g" style={{ gridTemplateRows: 'auto auto minmax(0,1fr) auto', alignContent: 'start' }}>
      <div>
        <div style={{ font: '500 16px/22px var(--f-ui)', overflowWrap: 'anywhere' }}>
          <span className="ltr">{task.key}</span> <bdi>{task.title}</bdi>
        </div>
        <div className="note hd" style={{ flexWrap: 'wrap' }}>
          {workspace.branch ? (
            <>
              <Icon name="branch" />
              <span className="ltr mono">
                {workspace.branch} → {workspace.baseBranch ?? '?'}
              </span>
              ·
            </>
          ) : null}
          {diff?.available ? (
            <span>
              {t('review.files', { count: diff.files.length })} <span className="plus ltr">+{added}</span> <span className="minus ltr">−{removed}</span>
            </span>
          ) : null}
        </div>
      </div>
      <div className="row">
        <span className="scope" role="radiogroup" aria-label={t('preview.view')}>
          {(['changes', 'preview'] as const).map((v) => (
            <button key={v} role="radio" aria-checked={view === v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>
              {t(`preview.view_${v}`)}
            </button>
          ))}
        </span>
        {builders.length > 0 ? (
          <span className="chip" style={{ cursor: 'default' }}>
            {t('review.worked', { names: [...new Set(builders)].join(', ') })}
          </span>
        ) : null}
        {publish.state === 'published' ? (
          <span className="chip" style={{ cursor: 'default' }}>
            <Scr status="done" />
            {publish.prUrl ? t('review.pr_open') : publish.pushed ? t('review.pushed') : t('review.committed')}
          </span>
        ) : null}
        {publish.state === 'publishing' ? (
          <span className="chip" style={{ cursor: 'default' }}>
            <Scr status="working" />
            {t('publish.publishing')}
          </span>
        ) : null}
      </div>
      {view === 'preview' ? <Preview task={task} /> : null}
      <div className="g" style={{ alignContent: 'start', minHeight: 0, overflow: 'auto', display: view === 'preview' ? 'none' : undefined }}>
        {publish.error ? <div className="banner bad">{publish.error}</div> : null}
        {publish.state === 'published' && publish.note ? <div className="banner">{publish.note}</div> : null}
        {publish.prUrl ? (
          <a className="banner ltr" href={publish.prUrl} target="_blank" rel="noreferrer">
            <Icon name="branch" />
            {publish.prUrl}
          </a>
        ) : null}
        {error ? <div className="banner bad">{error}</div> : null}
        {diff && !diff.available ? <div className="banner">{diff.note}</div> : null}
        {diff?.available && diff.files.length === 0 ? (
          <div className="card">
            <Empty title={t('review.no_changes')}>{t('review.no_changes_note')}</Empty>
          </div>
        ) : null}
        {diff?.available && shownFile ? (
          <div className="g one" style={{ gridTemplateColumns: '220px minmax(0,1fr)', alignItems: 'start' }}>
            <div className="pn files">
              {diff.files.map((f) => (
                <button key={f.path} className={f.path === shownFile.path ? 'on' : ''} onClick={() => setFile(f.path)} title={f.path}>
                  <span className="clip" style={{ flex: 1 }}>
                    {f.path}
                  </span>
                  <span className="plus">+{f.additions}</span>
                  <span className="minus">−{f.deletions}</span>
                </button>
              ))}
            </div>
            <div className="diff">
              <header>
                <span className="clip">{shownFile.path}</span>
                <span className="plus">+{shownFile.additions}</span>
                <span className="minus">−{shownFile.deletions}</span>
              </header>
              <div className="lines">
                {lines.length === 0 ? <div className="h">{t(`review.status_${shownFile.status}`)}</div> : null}
                {lines.map((line, index) => (
                  <div key={index} className={line.startsWith('@@') ? 'h' : line.startsWith('+') ? 'a' : line.startsWith('-') ? 'd' : ''}>
                    {line || ' '}
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : null}
        {diff?.truncated ? <div className="note">{t('review.truncated')}</div> : null}
      </div>
      {canOperate ? (
        <div className="hd" style={{ flexWrap: 'wrap' }}>
          {publish.state === 'published' ? (
            <>
              {publish.prUrl ? (
                <button className="btn accent" onClick={() => ship('check-pr')}>
                  {t('review.check_pr')}
                </button>
              ) : null}
              {workspace.branch ? (
                <button className={publish.prUrl ? 'btn' : 'btn accent'} onClick={() => ship('merge-local')}>
                  {t('review.merge', { base: workspace.baseBranch ?? '' })}
                </button>
              ) : null}
              <button className={workspace.branch ? 'btn' : 'btn accent'} onClick={() => ship('mark')}>
                {t('review.mark')}
              </button>
            </>
          ) : (
            <button className="btn accent" disabled={publish.state === 'publishing'} onClick={() => void run({ type: 'task.approve', payload: { projectId: id, taskId: task.id } })}>
              {workspace.branch ? t('review.approve') : t('review.approve_plain')}
            </button>
          )}
          <button className="btn" onClick={() => setSending(true)}>
            {t('review.send_back')}
          </button>
        </div>
      ) : (
        <div className="note">{t('scope.no_operate')}</div>
      )}
      {sending ? <SendBack task={task} onClose={() => setSending(false)} /> : null}
    </div>
  );
}

export function Review() {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { taskId } = useParams({ strict: false });
  const tasks = gateTasks(state).sort((a, b) => a.stageEnteredAt.localeCompare(b.stageEnteredAt));
  const selected = tasks.find((task) => task.id === taskId) ?? (taskId ? undefined : tasks[0]);
  const gateName = t('nav.review');

  if (tasks.length === 0) {
    return (
      <Page title={gateName}>
        <div className="card">
          <Empty title={t('review.none')}>{t('review.none_note')}</Empty>
        </div>
      </Page>
    );
  }
  return (
    <Page title={taskId && selected ? selected.key : gateName} back={taskId ? { to: 'review', label: gateName } : undefined} fill>
      <div className="g cols-list h100">
        <div className={taskId ? 'dsk' : ''}>
          <div className="pn">
            <header>
              {t('review.at_gate')}
              <span className="num">{tasks.length}</span>
            </header>
            {tasks.map((task) => (
              <Link key={task.id} className="li" aria-current={selected?.id === task.id ? 'true' : undefined} to="/p/$projectId/review/$taskId" params={{ projectId: id, taskId: task.id }}>
                <span className="grow">
                  <span className="ltr">{task.key}</span>
                  <span className="sub">
                    <bdi>{task.title}</bdi>
                  </span>
                </span>
                <span className="num">{t(`publish.${task.publish.state}`)}</span>
              </Link>
            ))}
          </div>
        </div>
        {selected ? (
          <div className={taskId ? 'g' : 'g dsk'} style={{ gridTemplateRows: 'minmax(0,1fr)' }}>
            <Gate key={selected.id} task={selected} />
          </div>
        ) : (
          <div className="card dsk">
            <Empty title={t('review.gone')} />
          </div>
        )}
      </div>
    </Page>
  );
}
