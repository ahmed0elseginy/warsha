import type { ClientScope } from '@warsha/contracts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ago, dateOf, timeOf } from '../format.js';
import { useRun, useScope, useSession, useWarsha } from '../hooks.js';
import { Page } from '../Shell.js';
import { Icon, Scr } from '../ui.js';

const SCOPES: ClientScope[] = ['view', 'answer', 'operate'];

export function Devices() {
  const { t } = useTranslation();
  const { identity } = useSession();
  const { canOperate } = useScope();
  const run = useRun();
  const clients = useWarsha((s) => s.node?.clients) ?? [];
  const projects = useWarsha((s) => s.node?.projects) ?? [];
  const [scope, setScope] = useState<ClientScope>('answer');
  const [code, setCode] = useState<{ code: string; expiresAt: string; scope: ClientScope } | null>(null);
  const live = clients.filter((c) => !c.revoked);

  return (
    <Page title={t('nav.devices')} back={{ to: 'more', label: t('nav.more') }}>
      <div className="g cols-side">
        <div className="g">
          <div className="pn">
            <header>
              <Icon name="dev" />
              {t('devices.this_node')}
              <span className="num">{t('devices.local_only')}</span>
            </header>
            {projects
              .filter((p) => p.status !== 'archived')
              .map((project) => (
                <div key={project.id} className="li static">
                  <Scr status={project.status === 'ready' ? 'done' : 'working'} />
                  <span className="grow">
                    <bdi>{project.name}</bdi>
                    <span className="sub ltr">{project.path}</span>
                  </span>
                </div>
              ))}
          </div>
          <div className="pn">
            <header>
              {t('devices.allowed')}
              <span className="num">{live.length}</span>
            </header>
            {live.map((client) => (
              <div key={client.id} className="li static" style={{ flexWrap: 'wrap' }}>
                <span className="grow">
                  <bdi>{client.name}</bdi> {client.id === identity.clientId ? <span className="tag">{t('devices.this_browser')}</span> : null}
                  {client.kind === 'local' ? <span className="tag">{t('devices.command_line')}</span> : null}
                  <span className="sub">
                    {t('devices.paired', { date: dateOf(client.pairedAt) })}
                    {client.lastSeenAt ? ` · ${t('devices.last_used', { when: ago(client.lastSeenAt) })}` : ''}
                  </span>
                </span>
                <span className="scope" aria-label={t(`scope.${client.scope}`)}>
                  {SCOPES.map((key) => (
                    <span key={key} className={client.scope === key ? 'on' : ''}>
                      {t(`scope.${key}`)}
                    </span>
                  ))}
                </span>
                {canOperate && client.id !== identity.clientId && client.kind !== 'local' ? (
                  <button
                    className="btn sm danger"
                    onClick={() => {
                      if (confirm(t('devices.revoke_confirm', { name: client.name }))) void run({ type: 'client.revoke', payload: { clientId: client.id } });
                    }}
                  >
                    {t('devices.revoke')}
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </div>
        <div className="card raised g" style={{ justifyItems: 'center', textAlign: 'center' }}>
          <div style={{ font: '500 16px/24px var(--f-ui)' }}>{t('devices.pair_title')}</div>
          {code ? (
            <>
              <div className="code">{code.code}</div>
              <div className="note">{t('devices.code_note', { time: timeOf(code.expiresAt), scope: t(`scope.${code.scope}`) })}</div>
              <div className="mono codebox" style={{ width: '100%' }}>{`${location.origin}/#pair=${code.code}`}</div>
            </>
          ) : (
            <div className="note">{t('devices.pair_note')}</div>
          )}
          <span className="scope" role="radiogroup" aria-label={t('devices.scope')}>
            {SCOPES.map((key) => (
              <button key={key} role="radio" aria-checked={scope === key} className={scope === key ? 'on' : ''} onClick={() => setScope(key)}>
                {t(`scope.${key}`)}
              </button>
            ))}
          </span>
          <div className="note">{t(`scope_note.${scope}`)}</div>
          <button
            className="btn primary"
            disabled={!canOperate}
            onClick={() => void run({ type: 'pairing.createCode', payload: { scope } }).then((result) => result && setCode(result))}
          >
            {code ? t('devices.new_code') : t('devices.make_code')}
          </button>
          <div className="note">{t('devices.loopback')}</div>
        </div>
      </div>
    </Page>
  );
}
