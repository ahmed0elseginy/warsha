import { BACKLOG, SHIPPED, type TaskView } from '@warsha/contracts';
import { gateStage } from '@warsha/model';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { stageName, staffed } from '../derive.js';
import { ago } from '../format.js';
import { useProject, useRun, useScope } from '../hooks.js';
import { Markdown } from '../markdown.js';
import { Page } from '../Shell.js';
import { Dialog, Mini, Scr } from '../ui.js';
import { HeldTaskCard } from '../Waiting.js';

function NewTask({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const run = useRun();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [start, setStart] = useState(true);
  const [busy, setBusy] = useState(false);
  const first = state.stages[0];
  return (
    <Dialog label={t('tasks.new')} onClose={onClose}>
      <form
        className="g"
        style={{ gap: 12 }}
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          void run({ type: 'task.create', payload: { projectId: id, title: title.trim(), description, start } }).then((done) => {
            setBusy(false);
            if (done) onClose();
          });
        }}
      >
        <div className="t-heading">{t('tasks.new')}</div>
        <label className="lab">
          {t('tasks.title')}
          <input className="inp" value={title} maxLength={140} required autoFocus onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label className="lab">
          {t('tasks.description')}
          <textarea className="area" value={description} onChange={(event) => setDescription(event.target.value)} placeholder={t('tasks.description_hint')} />
        </label>
        <label className="hd" style={{ fontSize: 13 }}>
          <input type="checkbox" checked={start} onChange={(event) => setStart(event.target.checked)} />
          {t('tasks.start_now', { stage: first?.name ?? '' })}
        </label>
        <div className="hd">
          <button className="btn primary" disabled={busy || !title.trim()}>
            {t('tasks.create')}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t('form.cancel')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function TaskDialog({ task, onClose }: { task: TaskView; onClose: () => void }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canOperate } = useScope();
  const run = useRun();
  const navigate = useNavigate();
  const gate = gateStage(state);
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const assignee = state.agents.find((a) => a.id === task.assigneeId);
  const targets = [BACKLOG, ...state.stages.map((s) => s.key)].filter((key) => key !== task.stage && key !== gate);
  return (
    <Dialog label={task.key} onClose={onClose}>
      <div className="hd">
        <span className="tag ltr">{task.key}</span>
        <span className="t-heading" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <bdi>{task.title}</bdi>
        </span>
      </div>
      {task.description ? (
        <div style={{ maxHeight: 200, overflow: 'auto' }}>
          <Markdown text={task.description} />
        </div>
      ) : null}
      <div className="g" style={{ gap: 6 }}>
        <div className="kv">
          <span>{t('task.stage')}</span>
          <span>
            {stageName(state, task.stage, t)} · {ago(task.stageEnteredAt)}
          </span>
        </div>
        <div className="kv">
          <span>{t('task.agent')}</span>
          <span>{assignee ? <bdi>{assignee.name}</bdi> : t('task.nobody')}</span>
        </div>
        {task.workspace.branch ? (
          <div className="kv">
            <span>{t('task.branch')}</span>
            <span className="mono ltr">{task.workspace.branch}</span>
          </div>
        ) : null}
      </div>
      {task.sentBack ? (
        <div className="banner bad">
          {t('task.sent_back', { from: stageName(state, task.sentBack.from, t) })} <bdi>{task.sentBack.reason}</bdi>
        </div>
      ) : null}
      {task.workspace.state === 'failed' ? <div className="banner bad">{task.workspace.error}</div> : null}
      {task.hold ? <HeldTaskCard task={task} /> : null}
      {canOperate && task.stage !== SHIPPED ? (
        <div className="g" style={{ gap: 8 }}>
          {task.stage === BACKLOG ? (
            <button className="btn accent" onClick={() => void run({ type: 'task.start', payload: { projectId: id, taskId: task.id } }).then((done) => done && onClose())}>
              {t('tasks.start')}
            </button>
          ) : null}
          {task.stage === gate ? (
            <button className="btn accent" onClick={() => void navigate({ to: '/p/$projectId/review/$taskId', params: { projectId: id, taskId: task.id } })}>
              {t('tasks.open_review')}
            </button>
          ) : (
            <form
              className="g"
              style={{ gap: 8 }}
              onSubmit={(event) => {
                event.preventDefault();
                void run({ type: 'task.move', payload: { projectId: id, taskId: task.id, to, reason: reason.trim() || null } }).then((done) => done && onClose());
              }}
            >
              <label className="lab">
                {t('tasks.move_to')}
                <select className="inp" value={to} onChange={(event) => setTo(event.target.value)} required>
                  <option value="" />
                  {targets.map((key) => (
                    <option key={key} value={key}>
                      {stageName(state, key, t)}
                      {key === BACKLOG || staffed(state, key) ? '' : ` · ${t('floor.vacant')}`}
                    </option>
                  ))}
                </select>
              </label>
              <input className="inp" value={reason} onChange={(event) => setReason(event.target.value)} placeholder={t('tasks.reason')} aria-label={t('tasks.reason')} />
              <button className="btn" disabled={!to}>
                {t('tasks.move')}
              </button>
            </form>
          )}
        </div>
      ) : null}
    </Dialog>
  );
}

export function Tasks() {
  const { t } = useTranslation();
  const { state } = useProject();
  const { canOperate } = useScope();
  const gate = gateStage(state);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const columns = [BACKLOG, ...state.stages.map((s) => s.key), SHIPPED].map((key) => ({
    key,
    tasks: state.tasks.filter((task) => task.stage === key).sort((a, b) => a.stageEnteredAt.localeCompare(b.stageEnteredAt)),
  }));
  const lamp = (key: string) => {
    if (key === SHIPPED) return 'done' as const;
    if (key === gate) return columns.find((c) => c.key === key)?.tasks.length ? ('waiting' as const) : null;
    return state.agents.some((a) => !a.removed && a.stageKey === key && a.status === 'working') ? ('working' as const) : null;
  };
  const card = (task: TaskView) => {
    const assignee = state.agents.find((a) => a.id === task.assigneeId);
    return (
      <button key={task.id} className={`tk ${task.sentBack ? 'back' : ''} ${task.stage === gate ? 'gate' : ''}`} onClick={() => setOpen(task.id)}>
        <span className="hd">
          <span className="tag ltr">{task.key}</span>
          {task.sentBack ? <span className="tag bad">{t('tasks.sent_back')}</span> : null}
          {task.workspace.state === 'failed' ? <span className="tag bad">{t('tasks.blocked')}</span> : null}
          {task.hold ? <span className="tag bad">{t('hold.tag')}</span> : null}
        </span>
        <span style={{ overflowWrap: 'anywhere' }}>
          <bdi>{task.title}</bdi>
        </span>
        {task.stage === SHIPPED ? null : assignee ? (
          <span className="who">
            <Mini role={assignee.role} />
            <bdi>{assignee.name}</bdi>
          </span>
        ) : (
          <span className="who">{task.stage === BACKLOG ? t('tasks.not_started') : task.stage === gate ? t('tasks.yours') : t('tasks.unassigned')}</span>
        )}
      </button>
    );
  };
  const current = columns.find((c) => c.key === (stage ?? columns.find((c2) => c2.tasks.length > 0 && c2.key !== SHIPPED)?.key ?? BACKLOG));
  const opened = state.tasks.find((task) => task.id === open);

  return (
    <Page
      title={t('nav.tasks')}
      actions={
        canOperate ? (
          <button className="btn sm primary" onClick={() => setCreating(true)}>
            {t('tasks.new')}
          </button>
        ) : null
      }
    >
      <div className="board dsk">
        {columns.map((column) => (
          <div className="col" key={column.key}>
            <header>
              <Scr status={lamp(column.key)} />
              <span className="clip">{stageName(state, column.key, t)}</span>
              <span className="num">{column.tasks.length}</span>
            </header>
            {column.tasks.length === 0 ? (
              <div className="note" style={{ padding: 4 }}>
                {t('tasks.empty')}
              </div>
            ) : (
              (column.key === SHIPPED ? [...column.tasks].reverse().slice(0, 12) : column.tasks).map(card)
            )}
          </div>
        ))}
      </div>
      <div className="mob g">
        <div className="row" style={{ flexWrap: 'nowrap', overflowX: 'auto' }}>
          {columns.map((column) => (
            <button key={column.key} className="chip" aria-pressed={current?.key === column.key} onClick={() => setStage(column.key)}>
              {stageName(state, column.key, t)} <b>{column.tasks.length}</b>
            </button>
          ))}
        </div>
        {current?.tasks.length ? current.tasks.map(card) : <div className="note">{t('tasks.empty')}</div>}
      </div>
      {creating ? <NewTask onClose={() => setCreating(false)} /> : null}
      {opened ? <TaskDialog task={opened} onClose={() => setOpen(null)} /> : null}
    </Page>
  );
}
