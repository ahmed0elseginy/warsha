import type { AgentView, ThreadView } from '@warsha/contracts';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useProject, useRun, useScope, useWarsha } from './hooks.js';
import { Icon } from './ui.js';
import { problemOf } from './engineErrors.js';
import { onThisComputer, SignInButton, SignInState } from './signIn.js';

export { isErrorLine, problemOf } from './engineErrors.js';

/** How the owner signs an engine in again, by engine id. */
const SIGN_IN: Record<string, string> = { 'claude-code': 'claude auth login', codex: 'codex login', opencode: 'opencode auth login' };

/**
 * Shown under a thread whose last turn failed for a reason the owner can fix: what happened, the
 * steps, and a button that sends the last message again once it is fixed.
 */
export function ProblemCard({ agent, thread }: { agent: AgentView; thread: ThreadView }) {
  const { t } = useTranslation();
  const { id, state } = useProject();
  const { canOperate } = useScope();
  const run = useRun();
  const [busy, setBusy] = useState(false);
  const info = useWarsha((s) => s.engines?.engines.find((e) => e.id === agent.engine));
  const engine = info?.name ?? agent.engine;
  const navigate = useNavigate();
  if (thread.runningTurnId || thread.lastOutcome !== 'failed') return null;
  if (!thread.lastError) return null;
  // Anything not known here is still said: a message with no answer under it looks lost.
  const kind = problemOf(thread.lastError) ?? 'other';
  const last = state.messages.findLast((m) => m.threadId === thread.id && m.from.kind === 'human' && m.seq > thread.clearedSeq);
  const command = SIGN_IN[agent.engine];
  const again = async () => {
    if (!last || busy) return;
    setBusy(true);
    await run({ type: 'message.send', payload: { projectId: id, agentId: agent.id, body: last.body, taskId: thread.taskId } });
    setBusy(false);
  };
  // Refused while a key is saved: the saved key is what failed, and signing in again would not help.
  const saved = kind === 'signin' ? (info?.signIn?.saved ?? null) : null;
  const text = saved ? 'saved' : kind;
  return (
    <div className="problem" role="alert" dir="auto">
      <div className="problem-hd">
        <Icon name={kind === 'signin' ? 'key' : kind === 'network' ? 'wifi' : 'bolt'} />
        <b>{t(`problem.${text}_title`, { engine, name: agent.name })}</b>
      </div>
      <p>{kind === 'other' ? thread.lastError : t(`problem.${text}_note`, { engine })}</p>
      {saved || (kind === 'signin' && info?.signIn && onThisComputer()) ? null : kind === 'signin' && command ? (
        <ol>
          <li>{t('problem.signin_step1')}</li>
          <li>
            {t('problem.signin_step2')} <code className="ltr">{command}</code>
          </li>
          <li>{t('problem.signin_step3')}</li>
        </ol>
      ) : null}
      {kind === 'other' ? null : (
        // Open for a limit: the engine may say there when to try again.
        <details open={kind === 'limit'}>
          <summary>{t('problem.details')}</summary>
          <div className="codebox">{thread.lastError}</div>
        </details>
      )}
      {kind === 'signin' && info?.signIn ? (
        <div className="hd" style={{ flexWrap: 'wrap' }}>
          {saved ? null : (
            <>
              <SignInState engine={info} />
              <SignInButton engine={info} small />
            </>
          )}
          {canOperate ? (
            <button type="button" className={saved ? 'btn sm primary' : 'btn sm'} onClick={() => void navigate({ to: '/p/$projectId/settings/$section', params: { projectId: id, section: 'engines' } })}>
              {saved ? t('problem.change_key') : t('problem.use_key')}
            </button>
          ) : null}
        </div>
      ) : null}
      {last && canOperate ? (
        <div>
          <button className={kind === 'signin' && (saved || info?.signIn?.state !== 'signed-in') ? 'btn sm' : 'btn sm primary'} disabled={busy} onClick={() => void again()}>
            {t('problem.again')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
