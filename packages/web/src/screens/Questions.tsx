import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openPermissions, openQuestions } from '../derive.js';
import { timeOf } from '../format.js';
import { useProject } from '../hooks.js';
import { Page } from '../Shell.js';
import { Empty } from '../ui.js';
import { WaitingList } from '../Waiting.js';

export function Questions() {
  const { t } = useTranslation();
  const { state } = useProject();
  const [tab, setTab] = useState<'waiting' | 'answered'>('waiting');
  const waiting = openQuestions(state).length + openPermissions(state).length;
  const nameOf = (agentId: string) => state.agents.find((a) => a.id === agentId)?.name ?? '?';
  const answered = [
    ...state.questions.filter((q) => q.answer !== null).map((q) => ({ id: q.id, at: q.answeredAt ?? q.askedAt, title: t('questions.asked', { name: nameOf(q.agentId), text: q.text }), sub: t('questions.you', { answer: q.answer }) })),
    ...state.permissions.filter((p) => p.decision !== null).map((p) => ({ id: p.id, at: p.requestedAt, title: t('waiting.wants', { name: nameOf(p.agentId), tool: p.tool }), sub: `${t(p.decision === 'allow' ? 'questions.allowed' : 'questions.denied')} · ${p.summary.split('\n')[0]}` })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const history = (
    <div className="pn">
      <header>
        {t('questions.answered')}
        <span className="num">{answered.length}</span>
      </header>
      {answered.length === 0 ? <Empty title={t('questions.no_history')} /> : null}
      {answered.slice(0, 40).map((entry) => (
        <div key={entry.id} className="li static">
          <span className="grow">
            <span className="clip" style={{ display: 'block' }}>
              <bdi>{entry.title}</bdi>
            </span>
            <span className="sub">
              <bdi>{entry.sub}</bdi> · {timeOf(entry.at)}
            </span>
          </span>
        </div>
      ))}
    </div>
  );
  return (
    <Page title={t('nav.questions')} back={{ to: 'more', label: t('nav.more') }}>
      <div className="row mob" style={{ flexWrap: 'nowrap' }}>
        <button className="chip" aria-pressed={tab === 'waiting'} onClick={() => setTab('waiting')}>
          {t('questions.waiting')} <b>{waiting}</b>
        </button>
        <button className="chip" aria-pressed={tab === 'answered'} onClick={() => setTab('answered')}>
          {t('questions.answered')} <b>{answered.length}</b>
        </button>
      </div>
      <div className="g cols-side">
        <div className={tab === 'waiting' ? 'g' : 'g dsk'}>
          <WaitingList gate={false} />
        </div>
        <div className={tab === 'answered' ? '' : 'dsk'}>{history}</div>
      </div>
    </Page>
  );
}
