import type { AgentView, ThreadView } from '@warsha/contracts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useProject, useRun, useScope, useWarsha } from './hooks.js';
import { Icon } from './ui.js';
import { problemOf } from './engineErrors.js';

export { isErrorLine, problemOf, type ProblemKind } from './engineErrors.js';

/** How the owner signs an engine in again, by engine id. */
const SIGN_IN: Record<string, string> = { 'claude-code': 'claude', codex: 'codex login', opencode: 'opencode auth login' };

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
  const engine = useWarsha((s) => s.engines?.engines.find((e) => e.id === agent.engine)?.name) ?? agent.engine;
  if (thread.runningTurnId || thread.lastOutcome !== 'failed') return null;
  const kind = problemOf(thread.lastError);
  if (!kind) return null;
  const last = state.messages.findLast((m) => m.threadId === thread.id && m.from.kind === 'human' && m.seq > thread.clearedSeq);
  const command = SIGN_IN[agent.engine];
  const again = async () => {
    if (!last || busy) return;
    setBusy(true);
    await run({ type: 'message.send', payload: { projectId: id, agentId: agent.id, body: last.body, taskId: thread.taskId } });
    setBusy(false);
  };
  return (
    <div className="problem" role="alert" dir="auto">
      <div className="problem-hd">
        <Icon name={kind === 'signin' ? 'key' : kind === 'network' ? 'wifi' : 'bolt'} />
        <b>{t(`problem.${kind}_title`, { engine })}</b>
      </div>
      <p>{t(`problem.${kind}_note`, { engine })}</p>
      {kind === 'signin' && command ? (
        <ol>
          <li>{t('problem.signin_step1')}</li>
          <li>
            {t('problem.signin_step2')} <code className="ltr">{command}</code>
            {agent.engine === 'claude-code' ? (
              <>
                {' '}
                {t('problem.signin_step2_claude')} <code className="ltr">/login</code>
              </>
            ) : null}
          </li>
          <li>{t('problem.signin_step3')}</li>
        </ol>
      ) : null}
      <details>
        <summary>{t('problem.details')}</summary>
        <div className="codebox">{thread.lastError}</div>
      </details>
      {last && canOperate ? (
        <div>
          <button className="btn sm primary" disabled={busy} onClick={() => void again()}>
            {t('problem.again')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
