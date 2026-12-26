import type { ClientScope, PersonSummary } from '@warsha/contracts';
import type { TFunction } from 'i18next';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ago, dateOf } from '../format.js';
import { useRun, useScope, useWarsha } from '../hooks.js';
import { Page } from '../Shell.js';
import { useToasts } from '../toast.js';
import { Icon, Pav, Qr, Toggle } from '../ui.js';
import { useNetwork, useRelay } from './Devices.js';

const ROLES: ClientScope[] = ['view', 'answer', 'operate'];

type Invite = { personId: string; code: string; expiresAt: string };

/** The link an invite travels as: through the relay when there is one, so it works anywhere. */
function useInviteLink(): (code: string) => string {
  const relayUrl = useWarsha((s) => s.node?.relay.url) ?? null;
  const lan = useWarsha((s) => s.node?.network.lan) ?? false;
  const relay = useRelay(relayUrl);
  const network = useNetwork(lan);
  return (code) => {
    if (relay?.state === 'connected' && relay.url) return `${relay.url}/#pair=${code}&node=${relay.nodeKey}`;
    const host = lan && network?.running && network.port !== null ? network.addresses[0] : undefined;
    if (host) {
      const ca = network?.caFingerprint ? `&ca=${network.caFingerprint.replace(/:/g, '')}` : '';
      return `https://${host}:${network!.port}/#pair=${code}${ca}`;
    }
    return `${location.origin}/#pair=${code}`;
  };
}

function RolePicker({ value, onChange }: { value: ClientScope; onChange: (next: ClientScope) => void }) {
  const { t } = useTranslation();
  return (
    <>
      <span className="scope" role="radiogroup" aria-label={t('people.role')} style={{ justifySelf: 'start' }}>
        {ROLES.map((key) => (
          <button key={key} type="button" role="radio" aria-checked={value === key} className={value === key ? 'on' : ''} onClick={() => onChange(key)}>
            {t(`people.role_${key}`)}
          </button>
        ))}
      </span>
      <div className="note">{t(`people.role_note_${value}`)}</div>
    </>
  );
}

/** The projects a person sees, one switch each. */
function ProjectPicker({ name, value, onChange }: { name: string; value: string[]; onChange: (next: string[]) => void }) {
  const { t } = useTranslation();
  const projects = (useWarsha((s) => s.node?.projects) ?? []).filter((p) => p.status !== 'archived');
  return (
    <div className="pn">
      <header>
        {name ? t('people.projects_of', { name }) : t('people.projects')}
        <span className="num">{t('people.count_of', { count: value.filter((id) => projects.some((p) => p.id === id)).length, total: projects.length })}</span>
      </header>
      {projects.map((project) => {
        const on = value.includes(project.id);
        return (
          <div key={project.id} className="li static">
            <Icon name="folder" />
            <span className="grow">
              <bdi>{project.name}</bdi>
            </span>
            <Toggle on={on} label={project.name} onChange={(next) => onChange(next ? [...value, project.id] : value.filter((id) => id !== project.id))} />
          </div>
        );
      })}
    </div>
  );
}

/** The card that carries an invite: a QR code and the link, to send in a way the owner trusts. */
function InviteCard({ person, invite, onWithdraw }: { person: string; invite: Invite; onWithdraw: () => void }) {
  const { t } = useTranslation();
  const link = useInviteLink()(invite.code);
  const push = useToasts((s) => s.push);
  return (
    <div className="card raised g" style={{ justifyItems: 'center', textAlign: 'center', alignSelf: 'start' }}>
      <div style={{ font: '500 16px/24px var(--f-ui)' }}>{t('people.invite_for', { name: person })}</div>
      <Qr text={link} label={t('people.invite_qr', { name: person })} />
      <div className="mono codebox ltr" style={{ width: '100%', overflowWrap: 'anywhere' }}>
        {link}
      </div>
      <div className="note">{t('people.invite_note', { name: person, when: dateOf(invite.expiresAt) })}</div>
      <span className="hd">
        <button
          type="button"
          className="btn sm"
          onClick={() =>
            void (navigator.clipboard?.writeText(link) ?? Promise.reject(new Error('No clipboard here'))).then(
              () => push(t('people.copied')),
              () => push(t('people.copy_failed')),
            )
          }
        >
          {t('people.copy')}
        </button>
        <button type="button" className="btn sm danger" onClick={onWithdraw}>
          {t('people.withdraw')}
        </button>
      </span>
    </div>
  );
}

function InviteForm({ onMade, onCancel }: { onMade: (invite: Invite) => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const run = useRun();
  const [name, setName] = useState('');
  const [role, setRole] = useState<ClientScope>('view');
  const [projects, setProjects] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const made = await run({ type: 'person.invite', payload: { name: name.trim(), role, projects } });
    setBusy(false);
    if (made) onMade(made);
  };
  return (
    <form className="g" onSubmit={(event) => void submit(event)}>
      <label className="lab">
        {t('people.name')}
        <input className="inp" value={name} maxLength={60} autoFocus required onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="lab">{t('people.role')}</label>
      <RolePicker value={role} onChange={setRole} />
      <ProjectPicker name={name.trim()} value={projects} onChange={setProjects} />
      <div className="note">{t('people.change_later')}</div>
      <div className="hd">
        <button className="btn primary" disabled={busy || !name.trim() || projects.length === 0}>
          {t('people.make_invite')}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          {t('form.cancel')}
        </button>
      </div>
    </form>
  );
}

function PersonDetail({ person, invite, onInvite, onRemoved }: { person: PersonSummary; invite: Invite | null; onInvite: (invite: Invite) => void; onRemoved: () => void }) {
  const { t } = useTranslation();
  const run = useRun();
  const clients = (useWarsha((s) => s.node?.clients) ?? []).filter((c) => c.personId === person.id && !c.revoked);
  const [role, setRole] = useState(person.role);
  const [projects, setProjects] = useState(person.projects);
  const dirty = role !== person.role || JSON.stringify([...projects].sort()) !== JSON.stringify([...person.projects].sort());
  const remove = (confirmText: string) => {
    if (confirm(confirmText)) void run({ type: 'person.remove', payload: { personId: person.id } }).then((done) => done && onRemoved());
  };
  return (
    <div className="g" style={{ alignContent: 'start' }}>
      <div className="hd">
        <Pav name={person.name} large />
        <div>
          <div style={{ font: '500 16px/22px var(--f-ui)' }}>
            <bdi>{person.name}</bdi>
          </div>
          <div className="note">{person.joined ? t('people.joined', { date: dateOf(person.addedAt) }) + (person.lastSeenAt ? ` · ${t('people.last_active', { when: ago(person.lastSeenAt) })}` : '') : t('people.not_joined')}</div>
        </div>
        <span className="end">
          <button type="button" className="btn sm danger" onClick={() => remove(t('people.remove_confirm', { name: person.name }))}>
            {t('people.remove', { name: person.name })}
          </button>
        </span>
      </div>
      <label className="lab">{t('people.role')}</label>
      <RolePicker value={role} onChange={setRole} />
      <ProjectPicker name={person.name} value={projects} onChange={setProjects} />
      {dirty ? (
        <div className="hd">
          <button
            type="button"
            className="btn primary"
            disabled={projects.length === 0}
            onClick={() => void run({ type: 'person.update', payload: { personId: person.id, role, projects } })}
          >
            {t('form.save')}
          </button>
          <button type="button" className="btn" onClick={() => (setRole(person.role), setProjects(person.projects))}>
            {t('form.cancel')}
          </button>
          <span className="note">{t('people.reconnect_note', { name: person.name })}</span>
        </div>
      ) : null}
      <div className="pn">
        <header>
          {t('people.devices_of', { name: person.name })}
          <span className="num">{clients.length}</span>
        </header>
        {clients.length === 0 ? <div className="li static note">{t('people.no_devices')}</div> : null}
        {clients.map((client) => (
          <div key={client.id} className="li static">
            <Icon name="dev" />
            <span className="grow">
              <bdi>{client.name}</bdi>
              <span className="sub">
                {t('devices.paired', { date: dateOf(client.pairedAt) })}
                {client.lastSeenAt ? ` · ${t('devices.last_used', { when: ago(client.lastSeenAt) })}` : ''}
              </span>
            </span>
            <button
              type="button"
              className="btn sm danger"
              onClick={() => {
                if (confirm(t('devices.revoke_confirm', { name: client.name }))) void run({ type: 'client.revoke', payload: { clientId: client.id } });
              }}
            >
              {t('devices.revoke')}
            </button>
          </div>
        ))}
      </div>
      {invite ? (
        <InviteCard person={person.name} invite={invite} onWithdraw={() => remove(t('people.withdraw_confirm', { name: person.name }))} />
      ) : person.inviteExpiresAt ? (
        <div className="banner">
          <span className="grow">{t('people.invite_open', { when: dateOf(person.inviteExpiresAt) })}</span>
        </div>
      ) : null}
      {/* A second invite while one is open would only be a second key to the same door. */}
      {invite || (person.inviteExpiresAt && !person.joined) ? null : (
      <div className="hd">
        <button
          type="button"
          className="btn"
          onClick={() => void run({ type: 'person.reinvite', payload: { personId: person.id } }).then((made) => made && onInvite({ personId: person.id, ...made }))}
        >
          {person.joined ? t('people.reinvite_device') : t('people.reinvite')}
        </button>
      </div>
      )}
    </div>
  );
}

function sub(person: PersonSummary, projectNames: Map<string, string>, devices: number, t: TFunction): string {
  if (!person.joined) return person.inviteExpiresAt ? t('people.invited_until', { when: dateOf(person.inviteExpiresAt) }) : t('people.invite_ended');
  const names = person.projects.map((id) => projectNames.get(id)).filter(Boolean).join(', ');
  return [names, t('people.devices', { count: devices }), person.lastSeenAt ? ago(person.lastSeenAt) : null].filter(Boolean).join(' · ');
}

/** Everyone who may reach this workshop, what they may do, and which projects they see. Owner only. */
export function People() {
  const { t } = useTranslation();
  const { isOwner } = useScope();
  const people = useWarsha((s) => s.node?.people) ?? [];
  const clients = useWarsha((s) => s.node?.clients) ?? [];
  const projects = useWarsha((s) => s.node?.projects) ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const [invites, setInvites] = useState<Record<string, Invite>>({});
  const projectNames = new Map(projects.map((p) => [p.id, p.name]));
  const mine = clients.filter((c) => c.personId === null && !c.revoked).length;
  const selected = people.find((p) => p.id === open) ?? null;
  const made = (invite: Invite) => {
    setInvites((all) => ({ ...all, [invite.personId]: invite }));
    setOpen(invite.personId);
  };

  if (!isOwner) {
    return (
      <Page title={t('people.title')} back={{ to: 'settings', label: t('nav.settings') }}>
        <div className="card note">{t('people.owner_only')}</div>
      </Page>
    );
  }

  const list = (
    <div className="pn" style={{ alignSelf: 'start' }}>
      <header>
        {t('people.title')}
        <span className="num">{people.length + 1}</span>
      </header>
      <div className="li static">
        <Pav name={t('people.you')} />
        <span className="grow">
          {t('people.you')}
          <span className="sub">{t('people.owner_sub', { count: mine })}</span>
        </span>
        <span className="tag">{t('people.owner')}</span>
      </div>
      {people.map((person) => (
        <button key={person.id} type="button" className="li" aria-current={open === person.id ? 'true' : undefined} onClick={() => setOpen(person.id)}>
          <Pav name={person.name} />
          <span className="grow">
            <bdi>{person.name}</bdi>
            <span className="sub">{sub(person, projectNames, clients.filter((c) => c.personId === person.id && !c.revoked).length, t)}</span>
          </span>
          <span className="tag">{t(`people.role_${person.role}`)}</span>
        </button>
      ))}
    </div>
  );

  return (
    <Page
      title={open === 'invite' ? t('people.invite') : t('people.title')}
      back={{ to: 'settings', label: t('nav.settings') }}
      actions={
        open === 'invite' ? null : (
          <button type="button" className="btn sm primary" onClick={() => setOpen('invite')}>
            {t('people.invite')}
          </button>
        )
      }
    >
      <div className="g cols-list">
        <div className={open ? 'dsk' : ''}>{list}</div>
        {open === 'invite' ? (
          <div className="g" style={{ alignContent: 'start', maxWidth: 560 }}>
            <InviteForm onMade={made} onCancel={() => setOpen(null)} />
          </div>
        ) : selected ? (
          <div className="g" style={{ alignContent: 'start', maxWidth: 640 }}>
            <button type="button" className="btn sm ghost mob" style={{ justifySelf: 'start' }} onClick={() => setOpen(null)}>
              <Icon name="back" />
              {t('people.title')}
            </button>
            <PersonDetail key={selected.id} person={selected} invite={invites[selected.id] ?? null} onInvite={made} onRemoved={() => setOpen(null)} />
          </div>
        ) : (
          <div className="card note dsk" style={{ alignSelf: 'start' }}>
            {people.length === 0 ? t('people.none') : t('people.pick')}
          </div>
        )}
      </div>
    </Page>
  );
}
