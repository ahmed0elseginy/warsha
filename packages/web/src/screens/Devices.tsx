import { createWarshaStore, NodeClient } from '@warsha/client-runtime';
import type { ClientScope, NodeState, QueryResult } from '@warsha/contracts';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ago, dateOf, timeOf } from '../format.js';
import { useRun, useScope, useSession, useWarsha } from '../hooks.js';
import { Page } from '../Shell.js';
import { forgetComputer, HOME, loadComputers, onComputersChanged, switchComputer, type Computer } from '../session.js';
import { Icon, Qr, Scr, Toggle } from '../ui.js';

const SCOPES: ClientScope[] = ['view', 'answer', 'operate'];
type Network = QueryResult<'node.network'>;
type RelayStatus = QueryResult<'relay.status'>;

/** The relay link of the open computer, asked again while it connects. */
export function useRelay(url: string | null): RelayStatus | null {
  const { client } = useSession();
  const [status, setStatus] = useState<RelayStatus | null>(null);
  useEffect(() => {
    let live = true;
    const ask = () => void client.query('relay.status', {}).then((result) => live && setStatus(result), () => undefined);
    ask();
    const timer = setInterval(ask, url ? 3000 : 15_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [client, url]);
  return status;
}

/** The paired computers, kept current when one is added, chosen or forgotten. */
function useComputers(): Computer[] {
  const [list, setList] = useState(() => loadComputers(false));
  useEffect(() => onComputersChanged(() => setList(loadComputers(false))), []);
  return list;
}

/**
 * What another paired computer holds, read over a connection of its own while this
 * screen is open. `null` while it is being reached; `offline` when it cannot be.
 */
function useComputerState(computer: Computer, open: boolean): NodeState | 'offline' | null {
  const [state, setState] = useState<NodeState | 'offline' | null>(null);
  useEffect(() => {
    if (open) return;
    const client = new NodeClient({ url: computer.address, identity: computer.identity, reconnect: { minMs: 5000, maxMs: 30_000 } });
    const store = createWarshaStore(client);
    const stopStatus = client.onStatus((status) => {
      if (status === 'offline' || status === 'rejected') setState('offline');
    });
    const stopStore = store.store.subscribe((s) => s.node && setState(s.node));
    client.connect();
    return () => {
      stopStatus();
      stopStore();
      store.dispose();
      client.close();
    };
  }, [computer, open]);
  return state;
}

function ComputerPanel({ computer, open }: { computer: Computer; open: boolean }) {
  const { t } = useTranslation();
  const here = useWarsha((s) => s.node);
  const other = useComputerState(computer, open);
  const state = open ? here : other;
  const name = (state && state !== 'offline' ? state.name : '') || computer.name || t('devices.computer');
  const reach = open ? t('devices.open_now') : state === 'offline' ? t('devices.offline') : computer.id === HOME ? t('devices.served_here') : t('devices.through_relay');
  return (
    <div className="pn">
      <header>
        <Icon name="dev" />
        <bdi className="clip">{name}</bdi>
        <span className="num">{reach}</span>
      </header>
      {state && state !== 'offline'
        ? state.projects
            .filter((p) => p.status !== 'archived')
            .map((project) => (
              <div key={project.id} className="li static">
                <Scr status={project.status === 'ready' ? 'done' : 'working'} />
                <span className="grow">
                  <bdi>{project.name}</bdi>
                </span>
              </div>
            ))
        : null}
      {state === 'offline' ? <div className="li static note">{t('devices.offline_note')}</div> : null}
      {open ? null : (
        <div className="li static" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button
            className="btn sm danger"
            onClick={() => {
              if (confirm(t('devices.forget_confirm', { name }))) forgetComputer(computer.id);
            }}
          >
            {t('devices.forget')}
          </button>
          <button className="btn sm" disabled={state === 'offline'} onClick={() => switchComputer(computer.id)}>
            {t('devices.open')}
          </button>
        </div>
      )}
    </div>
  );
}

/** The relay this node connects out to, so paired devices reach it from anywhere. */
function RelayRow({ status, canOperate }: { status: RelayStatus | null; canOperate: boolean }) {
  const { t } = useTranslation();
  const run = useRun();
  const url = useWarsha((s) => s.node?.relay.url) ?? null;
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState('');
  const [secret, setSecret] = useState('');
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const done = await run({ type: 'relay.set', payload: { url: address.trim(), ...(secret ? { secret } : {}) } });
    if (done) {
      setEditing(false);
      setSecret('');
    }
  };
  const line =
    status?.state === 'connected'
      ? t('devices.relay_connected')
      : status?.state === 'refused'
        ? (status.reason ?? t('devices.relay_refused'))
        : status?.state === 'connecting'
          ? (status.reason ?? t('devices.relay_connecting'))
          : t('devices.relay_note');
  return (
    <>
      <div className="li static">
        <span className="grow">
          {t('devices.anywhere')}
          <span className="sub wrap">
            {url ? <span className="ltr mono">{url}</span> : null}
            {url ? ' · ' : ''}
            {line}
          </span>
        </span>
        {url && canOperate ? (
          <button className="btn sm" onClick={() => (setAddress(url), setEditing(!editing))}>
            {t('devices.relay_change')}
          </button>
        ) : null}
        <Toggle
          on={url !== null}
          label={t('devices.anywhere')}
          disabled={!canOperate}
          onChange={(next) => {
            if (next) setEditing(true);
            else void run({ type: 'relay.set', payload: { url: null } }).then(() => setEditing(false));
          }}
        />
      </div>
      {editing ? (
        <form className="li static g" style={{ alignItems: 'stretch' }} onSubmit={(event) => void save(event)}>
          <label className="lab">
            {t('devices.relay_address')}
            <input className="inp ltr" value={address} onChange={(event) => setAddress(event.target.value)} placeholder="https://relay.example.org" autoComplete="off" spellCheck={false} required />
          </label>
          <label className="lab">
            {t('devices.relay_secret')}
            <input
              className="inp ltr mono"
              type="password"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              placeholder={status?.hasSecret ? t('devices.relay_secret_kept') : ''}
              autoComplete="off"
              required={!status?.hasSecret}
              minLength={16}
            />
          </label>
          <div className="note">{t('devices.relay_help')}</div>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setEditing(false)}>
              {t('devices.cancel')}
            </button>
            <button className="btn primary">{t('devices.relay_save')}</button>
          </div>
        </form>
      ) : null}
    </>
  );
}

/** How phones on the network reach the node, asked again while it changes. */
export function useNetwork(lan: boolean): Network | null {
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

/** Where the Android app is downloaded: the latest release's page. */
const APP_PAGE = 'https://github.com/ahmed0elseginy/warsha/releases/latest';

export function Devices() {
  const { t } = useTranslation();
  const { identity, computer } = useSession();
  const computers = useComputers();
  const nodeName = useWarsha((s) => s.node?.name) ?? '';
  const relayUrl = useWarsha((s) => s.node?.relay.url) ?? null;
  const relay = useRelay(relayUrl);
  const [way, setWay] = useState<'anywhere' | 'wifi'>('anywhere');
  const { canOperate: operate, isOwner } = useScope();
  // The network, the relay and other people's devices are the owner's; a teammate adds and
  // ends only their own devices, which get their role.
  const canOperate = operate && isOwner;
  const canPair = canOperate || !isOwner;
  const run = useRun();
  const clients = useWarsha((s) => s.node?.clients) ?? [];
  const projects = useWarsha((s) => s.node?.projects) ?? [];
  const lan = useWarsha((s) => s.node?.network.lan) ?? false;
  const network = useNetwork(lan && isOwner);
  const [scope, setScope] = useState<ClientScope>('answer');
  const [code, setCode] = useState<{ code: string; expiresAt: string; scope: ClientScope } | null>(null);
  const [step, setStep] = useState<'trust' | 'pair'>('trust');
  // On the same Wi-Fi the Android app is the short way: it checks the computer's certificate
  // against the code it scans, so nothing is installed on the phone. A browser needs it installed.
  const [using, setUsing] = useState<'app' | 'browser'>('app');
  const [gettingApp, setGettingApp] = useState(false);
  const [address, setAddress] = useState<string | null>(null);
  const live = clients.filter((c) => !c.revoked);

  const reachable = lan && network?.running === true && network.port !== null && network.addresses.length > 0;
  const shownAddress = address && network?.addresses.includes(address) ? address : (network?.addresses[0] ?? null);
  const lanHost = reachable && shownAddress ? `${shownAddress}:${network.port}` : null;
  // Through the relay a phone needs no certificate: the relay has an ordinary one, and the
  // link carries the computer's key, which the phone then checks end to end.
  const viaRelay = relay?.state === 'connected' && relay.url !== null && (way === 'anywhere' || !lanHost);
  const pairBase = viaRelay ? relay.url! : lanHost ? `https://${lanHost}` : location.origin;
  // On the same Wi-Fi the link also carries the certificate's fingerprint. A phone browser
  // ignores it; the Android app checks the computer's certificate against it, so it needs
  // no certificate installed.
  const caPin = !viaRelay && lanHost && network?.caFingerprint ? `&ca=${network.caFingerprint.replace(/:/g, '')}` : '';
  const pairLink = code ? `${pairBase}/#pair=${code.code}${viaRelay ? `&node=${relay.nodeKey}` : caPin}` : null;
  const phone = viaRelay || lanHost !== null;
  const onWifi = lanHost !== null && !viaRelay;
  const withApp = onWifi && using === 'app';

  return (
    <Page title={t('nav.devices')} back={{ to: 'more', label: t('nav.more') }}>
      <div className="g cols-side">
        <div className="g">
          {computers.length > 1 ? (
            <div className="g computers">
              {computers
                .filter((c) => c.id !== computer.id)
                .map((c) => (
                  <ComputerPanel key={c.id} computer={c} open={false} />
                ))}
            </div>
          ) : null}
          <div className="pn">
            <header>
              <Icon name="dev" />
              <bdi className="clip">{nodeName || t('devices.this_node')}</bdi>
              <span className="num">{relay?.state === 'connected' ? t('devices.from_anywhere') : reachable ? t('devices.same_network') : t('devices.local_only')}</span>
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
            <RelayRow status={relay} canOperate={canOperate} />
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
                {canPair && client.id !== identity.clientId && client.kind !== 'local' ? (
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
          <div style={{ font: '500 16px/24px var(--f-ui)' }}>{phone ? t('devices.pair_phone') : t('devices.pair_title')}</div>
          {relay?.state === 'connected' && lanHost ? (
            <span className="scope" role="radiogroup" aria-label={t('devices.way')}>
              {(['anywhere', 'wifi'] as const).map((key) => (
                <button key={key} role="radio" aria-checked={way === key} className={way === key ? 'on' : ''} onClick={() => setWay(key)}>
                  {t(`devices.way_${key}`)}
                </button>
              ))}
            </span>
          ) : null}
          {onWifi ? (
            <span className="scope" role="radiogroup" aria-label={t('devices.using')}>
              {(['app', 'browser'] as const).map((key) => (
                <button key={key} role="radio" aria-checked={using === key} className={using === key ? 'on' : ''} onClick={() => setUsing(key)}>
                  {t(`devices.using_${key}`)}
                </button>
              ))}
            </span>
          ) : null}
          {onWifi && !withApp ? (
            <span className="scope" role="radiogroup" aria-label={t('devices.steps')}>
              {(['trust', 'pair'] as const).map((key, index) => (
                <button key={key} role="radio" aria-checked={step === key} className={step === key ? 'on' : ''} onClick={() => setStep(key)}>
                  {index + 1}. {t(`devices.step_${key}`)}
                </button>
              ))}
            </span>
          ) : null}
          {network && network.addresses.length > 1 && lanHost && !viaRelay ? (
            <select className="inp ltr" style={{ width: 'auto' }} value={shownAddress ?? ''} onChange={(event) => setAddress(event.target.value)} aria-label={t('devices.address')}>
              {network.addresses.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          ) : null}

          {onWifi && !withApp && step === 'trust' ? (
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
                  {phone ? <Qr text={pairLink} label={t('devices.pair_qr')} /> : null}
                  <div className="code">{code.code}</div>
                  <div className="note">{t(withApp ? 'devices.code_note_app' : phone ? 'devices.code_note_phone' : 'devices.code_note', { time: timeOf(code.expiresAt), scope: t(`scope.${code.scope}`) })}</div>
                  <div className="mono codebox ltr" style={{ width: '100%' }}>
                    {pairLink}
                  </div>
                  {withApp ? (
                    // Someone who types the address into the app is asked to compare this.
                    <div className="g" style={{ gap: 4, width: '100%' }}>
                      <span className="note">{t('devices.fingerprint')}</span>
                      <span className="fp">{network?.caFingerprint}</span>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="note">{viaRelay ? t('devices.pair_note_relay') : withApp ? t('devices.pair_note_app') : lanHost ? t('devices.pair_note_phone') : t('devices.pair_note')}</div>
              )}
              {isOwner ? (
                <>
                  <span className="scope" role="radiogroup" aria-label={t('devices.scope')}>
                    {SCOPES.map((key) => (
                      <button key={key} role="radio" aria-checked={scope === key} className={scope === key ? 'on' : ''} onClick={() => setScope(key)}>
                        {t(`scope.${key}`)}
                      </button>
                    ))}
                  </span>
                  <div className="note">{t(`scope_note.${scope}`)}</div>
                </>
              ) : (
                <div className="note">{t('people.own_device_note')}</div>
              )}
              <button
                className="btn primary"
                disabled={!canPair}
                onClick={() => void run({ type: 'pairing.createCode', payload: { scope } }).then((result) => result && setCode(result))}
              >
                {code ? t('devices.new_code') : t('devices.make_code')}
              </button>
              {withApp ? (
                <>
                  <button className="btn sm" aria-expanded={gettingApp} onClick={() => setGettingApp(!gettingApp)}>
                    {t('devices.get_app')}
                  </button>
                  {gettingApp ? (
                    <>
                      <Qr text={APP_PAGE} label={t('devices.get_app_qr')} />
                      <div className="note">{t('devices.get_app_note')}</div>
                    </>
                  ) : null}
                </>
              ) : null}
              {phone ? null : (
                <>
                  <div className="note">{lan && !network?.problem ? t('devices.network_opening') : t('devices.loopback')}</div>
                  {canOperate && !lan ? (
                    <button className="btn" onClick={() => void run({ type: 'network.set', payload: { lan: true } })}>
                      {t('devices.lan_on')}
                    </button>
                  ) : null}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </Page>
  );
}
