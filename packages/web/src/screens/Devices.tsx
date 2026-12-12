import type { ClientScope, QueryResult } from '@warsha/contracts';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ago, dateOf, timeOf } from '../format.js';
import { useRun, useScope, useSession, useWarsha } from '../hooks.js';
import { Page } from '../Shell.js';
import { Icon, Qr, Scr, Toggle } from '../ui.js';

const SCOPES: ClientScope[] = ['view', 'answer', 'operate'];
type Network = QueryResult<'node.network'>;

/** How phones on the network reach the node, asked again while it changes. */
function useNetwork(lan: boolean): Network | null {
  const { client } = useSession();
  const [network, setNetwork] = useState<Network | null>(null);
  useEffect(() => {
    let live = true;
    const ask = () => void client.query('node.network', {}).then((result) => live && setNetwork(result), () => undefined);
    ask();
    // Opening the port takes a moment, and the address can change while the screen is open.
    const timer = setInterval(ask, lan ? 2000 : 10_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client, lan]);
  return network;
}

export function Devices() {
  const { t } = useTranslation();
  const { identity } = useSession();
  const { canOperate } = useScope();
  const run = useRun();
  const clients = useWarsha((s) => s.node?.clients) ?? [];
  const projects = useWarsha((s) => s.node?.projects) ?? [];
  const lan = useWarsha((s) => s.node?.network.lan) ?? false;
  const network = useNetwork(lan);
  const [scope, setScope] = useState<ClientScope>('answer');
  const [code, setCode] = useState<{ code: string; expiresAt: string; scope: ClientScope } | null>(null);
  const [step, setStep] = useState<'trust' | 'pair'>('trust');
  const [address, setAddress] = useState<string | null>(null);
  const live = clients.filter((c) => !c.revoked);

  const reachable = lan && network?.running === true && network.port !== null && network.addresses.length > 0;
  const shownAddress = address && network?.addresses.includes(address) ? address : (network?.addresses[0] ?? null);
  const lanHost = reachable && shownAddress ? `${shownAddress}:${network.port}` : null;
  const pairBase = lanHost ? `https://${lanHost}` : location.origin;
  const pairLink = code ? `${pairBase}/#pair=${code.code}` : null;

  return (
    <Page title={t('nav.devices')} back={{ to: 'more', label: t('nav.more') }}>
      <div className="g cols-side">
        <div className="g">
          <div className="pn">
            <header>
              <Icon name="dev" />
              {t('devices.this_node')}
              <span className="num">{reachable ? t('devices.same_network') : t('devices.local_only')}</span>
            </header>
            <div className="li static">
              <span className="grow">
                {t('devices.network')}
                <span className="sub">
                  {lanHost ? <span className="ltr mono">https://{lanHost}</span> : lan && !network?.problem ? t('devices.network_opening') : t('devices.network_note')}
                </span>
              </span>
              <Toggle on={lan} label={t('devices.network')} disabled={!canOperate} onChange={(next) => void run({ type: 'network.set', payload: { lan: next } })} />
            </div>
            {lan && network?.problem ? <div className="banner bad">{network.problem}</div> : null}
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
          <div style={{ font: '500 16px/24px var(--f-ui)' }}>{lanHost ? t('devices.pair_phone') : t('devices.pair_title')}</div>
          {lanHost ? (
            <span className="scope" role="radiogroup" aria-label={t('devices.steps')}>
              {(['trust', 'pair'] as const).map((key, index) => (
                <button key={key} role="radio" aria-checked={step === key} className={step === key ? 'on' : ''} onClick={() => setStep(key)}>
                  {index + 1}. {t(`devices.step_${key}`)}
                </button>
              ))}
            </span>
          ) : null}
          {network && network.addresses.length > 1 && lanHost ? (
            <select className="inp ltr" style={{ width: 'auto' }} value={shownAddress ?? ''} onChange={(event) => setAddress(event.target.value)} aria-label={t('devices.address')}>
              {network.addresses.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          ) : null}

          {lanHost && step === 'trust' ? (
            <>
              <Qr text={`http://${lanHost}/setup`} label={t('devices.trust_qr')} />
              <div className="note">{t('devices.trust_note')}</div>
              <div className="g" style={{ gap: 4, width: '100%' }}>
                <span className="note">{t('devices.fingerprint')}</span>
                <span className="fp">{network?.caFingerprint}</span>
              </div>
              <button className="btn" onClick={() => setStep('pair')}>
                {t('devices.trusted_next')}
              </button>
            </>
          ) : (
            <>
              {code && pairLink ? (
                <>
                  {lanHost ? <Qr text={pairLink} label={t('devices.pair_qr')} /> : null}
                  <div className="code">{code.code}</div>
                  <div className="note">{t(lanHost ? 'devices.code_note_phone' : 'devices.code_note', { time: timeOf(code.expiresAt), scope: t(`scope.${code.scope}`) })}</div>
                  <div className="mono codebox ltr" style={{ width: '100%' }}>
                    {pairLink}
                  </div>
                </>
              ) : (
                <div className="note">{lanHost ? t('devices.pair_note_phone') : t('devices.pair_note')}</div>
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
              {lanHost ? null : <div className="note">{t('devices.loopback')}</div>}
            </>
          )}
        </div>
      </div>
    </Page>
  );
}
