import { encode } from 'uqr';
import type { AgentRole, AgentStatus, AgentView } from '@warsha/contracts';
import { useEffect, useRef, type ReactNode, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

const ICONS = {
  search: '<circle cx="7" cy="7" r="4"/><path d="M10 10l3.5 3.5"/>',
  chat: '<path d="M2.5 3h8v5.5H6L4 10.2V8.5H2.5z"/><path d="M12 6h1.5v5.5H12v1.7L10 11.5H7.5"/>',
  home: '<path d="M2.5 7.5 8 3l5.5 4.5V13h-11z"/>',
  agents: '<circle cx="6" cy="6" r="2.2"/><path d="M2 13c.5-2.3 2-3.4 4-3.4s3.5 1.1 4 3.4M10.5 4.2a2 2 0 0 1 0 3.6M12 10c1.1.5 1.7 1.5 2 3"/>',
  ask: '<path d="M3 3.5h10v7H8l-3 2.5v-2.5H3z"/>',
  tasks: '<rect x="2" y="3" width="3.5" height="10"/><rect x="6.3" y="3" width="3.5" height="6"/><rect x="10.5" y="3" width="3.5" height="8"/>',
  review: '<path d="M3 13V6h10v7M2 6h12M5.5 9.5l1.8 1.8 3.2-3.5"/>',
  dev: '<rect x="2" y="3" width="12" height="8" rx="1"/><path d="M6 14h4"/>',
  gear: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/>',
  more: '<circle cx="3.5" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="12.5" cy="8" r="1"/>',
  branch: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5.5" r="1.5"/><path d="M4.5 5v6M11.5 7c0 3-7 1.5-7 4"/>',
  shield: '<path d="M8 2l5 2v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z"/>',
  down: '<path d="m4 6 4 4 4-4"/>',
  back: '<path d="m10 4-4 4 4 4"/>',
  send: '<path d="M2.5 8 13.5 3 10 13.5 8 9z"/>',
  wifi: '<path d="M2 6.5a9 9 0 0 1 12 0M4.2 9a6 6 0 0 1 7.6 0M8 12h.01M2 2l12 12"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1"/>',
  expand: '<path d="M3 6V3h3M13 6V3h-3M3 10v3h3M13 10v3h-3"/>',
  x: '<path d="m4 4 8 8M12 4l-8 8"/>',
  up: '<path d="m4 10 4-4 4 4"/>',
  bolt: '<path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z"/>',
  key: '<circle cx="5" cy="8" r="2.5"/><path d="M7.5 8H14M11.5 8v2.5M13.5 8v2"/>',
  book: '<rect x="2.5" y="3" width="4.5" height="10"/><rect x="9" y="3" width="4.5" height="10"/>',
  globe: '<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"/>',
  file: '<path d="M4 2h5l3 3v9H4z"/><path d="M9 2v3h3"/>',
  folder: '<path d="M2 4h4l1.5 1.5H14V13H2z"/>',
  lock: '<rect x="4" y="7" width="8" height="6" rx="1"/><path d="M5.5 7V5.5a2.5 2.5 0 0 1 5 0V7"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M3 10.5v-7a1 1 0 0 1 1-1h6.5"/>',
  retry: '<path d="M3 8a5 5 0 1 0 1.5-3.5M3 2.5V5h2.5"/>',
} as const;

export type IconName = keyof typeof ICONS;

/** Mirrored in right-to-left layouts: these show a direction. */
const DIRECTIONAL: IconName[] = ['back', 'send'];

export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      className={DIRECTIONAL.includes(name) ? 'i flip' : 'i'}
      viewBox="0 0 16 16"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: ICONS[name] }}
    />
  );
}

/** The status glyph: a small screen, lit when the state is live. */
export function Scr({ status }: { status?: AgentStatus | 'talking' | null }) {
  return <span className={`scr ${status && status !== 'idle' ? status : ''}`} />;
}

export const ROLE_COLOR: Record<AgentRole, string> = {
  lead: '#E9B43C',
  planner: '#E8A15C',
  backend: '#5B8DEF',
  frontend: '#E56B9A',
  tests: '#4FB286',
  docs: '#9A7BE0',
  general: '#8E94A8',
};

export function Av({ agent }: { agent: Pick<AgentView, 'name' | 'role'> }) {
  return (
    <span className="av" style={{ background: ROLE_COLOR[agent.role] }} aria-hidden="true">
      {agent.name.charAt(0).toUpperCase()}
    </span>
  );
}

export function Mini({ role }: { role: AgentRole }) {
  return <span className="mini" style={{ background: ROLE_COLOR[role] }} aria-hidden="true" />;
}

/** A small number that picks which of the five head shapes an agent's robot has. */
export function headOf(id: string): number {
  let sum = 0;
  for (let i = 0; i < id.length; i += 1) sum = (sum * 31 + id.charCodeAt(i)) >>> 0;
  return sum % 5;
}

const EYE: Record<AgentStatus, string> = { working: '#FFE7A0', waiting: '#B9C8FF', failed: '#FF7466', idle: '#8A90A2', done: '#A4E8B8' };

function mix(hex: string, to: number, t: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `#${[n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (to - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

/** The robot portrait from the design: an isometric body and head in the role's colour. */
export function Bot({ agent }: { agent: Pick<AgentView, 'id' | 'role' | 'status'> }) {
  const c = ROLE_COLOR[agent.role];
  const head = agent.role === 'lead' ? 5 : headOf(agent.id);
  const ink = 'stroke="#1A1320" stroke-linejoin="round"';
  const P = (x: number, y: number, z = 0): [number, number] => [50 + (x - y) * 32, 78 + (x + y) * 16 - z * 30];
  const pts = (a: [number, number][]) => a.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ');
  const poly = (a: [number, number][], fill: string, extra = ink) => `<polygon points="${pts(a)}" fill="${fill}" ${extra}/>`;
  const box = (x: number, y: number, z: number, w: number, d: number, h: number, k: string) =>
    poly([P(x + w, y, z + h), P(x + w, y + d, z + h), P(x + w, y + d, z), P(x + w, y, z)], mix(k, 0, 0.24)) +
    poly([P(x, y + d, z + h), P(x + w, y + d, z + h), P(x + w, y + d, z), P(x, y + d, z)], k) +
    poly([P(x, y, z + h), P(x + w, y, z + h), P(x + w, y + d, z + h), P(x, y + d, z + h)], mix(k, 255, 0.22));
  const face = (x: number, y: number, z: number, w: number, d: number, h: number, u0: number, u1: number, v0: number, v1: number) =>
    ([[u0, v0], [u1, v0], [u1, v1], [u0, v1]] as const).map(([u, v]) => P(x + u * w, y + d, z + h - v * h));
  const eye = EYE[agent.status];
  let o =
    box(0.09, 0.09, 0, 0.36, 0.36, 0.14, '#4A4F60') +
    box(0, 0, 0.14, 0.54, 0.54, 0.58, c) +
    poly(face(0, 0, 0.14, 0.54, 0.54, 0.58, 0.3, 0.7, 0.3, 0.55), '#1A1320') +
    box(-0.05, -0.05, 0.76, 0.64, 0.64, 0.48, c) +
    poly(face(-0.05, -0.05, 0.76, 0.64, 0.64, 0.48, 0.1, 0.9, 0.16, 0.84), '#151821') +
    poly(face(-0.05, -0.05, 0.76, 0.64, 0.64, 0.48, 0.24, 0.42, 0.34, 0.68), eye, '') +
    poly(face(-0.05, -0.05, 0.76, 0.64, 0.64, 0.48, 0.58, 0.76, 0.34, 0.68), eye, '');
  if (head === 1) o += box(-0.03, 0.15, 1.24, 0.14, 0.2, 0.16, c) + box(0.43, 0.15, 1.24, 0.14, 0.2, 0.16, c);
  else if (head === 2) o += box(0.22, 0.03, 1.24, 0.1, 0.45, 0.14, mix(c, 0, 0.2));
  else if (head === 4) o += box(-0.09, -0.09, 1.24, 0.72, 0.72, 0.07, mix(c, 0, 0.3));
  else if (head === 5) for (const u of [0.1, 0.4, 0.7]) o += box(-0.05 + u * 0.64, 0.14, 1.24, 0.1, 0.1, 0.12, '#FFE7A0');
  else {
    const p = P(0.27, 0.27, 1.24);
    o += `<path d="M${p[0]} ${p[1]}v-8" stroke="#1A1320" stroke-width="1.5"/><circle cx="${p[0]}" cy="${p[1] - 10}" r="3" fill="${c}" ${ink}/>`;
  }
  return (
    <span className="bot" aria-hidden="true">
      <svg viewBox="14 22 72 76" dangerouslySetInnerHTML={{ __html: o }} />
    </span>
  );
}

/**
 * A modal dialog. Closing it by Escape, by the backdrop or by the phone's Back calls `onClose`.
 * For Back, an open dialog is a step of its own in the history, taken out again when it closes
 * another way. Not when the page has moved on by then: that step is the new page's.
 */
export function Dialog({ onClose, children, label }: { onClose: () => void; children: ReactNode; label: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const mark = crypto.randomUUID();
    const isOurs = () => (history.state as { dialog?: string } | null)?.dialog === mark;
    history.pushState({ ...(history.state as object | null), dialog: mark }, '');
    const back = () => {
      if (!isOurs()) close.current();
    };
    window.addEventListener('popstate', back);
    return () => {
      window.removeEventListener('popstate', back);
      // After whatever closed it: a button may close the dialog and open another page.
      setTimeout(() => {
        if (isOurs()) history.back();
      });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-label={label}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
    >
      <div className="g" style={{ gap: 16 }}>{children}</div>
    </dialog>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <b>{title}</b>
      {children}
    </div>
  );
}

/** Used against a cap. Turns to the waiting colour near the cap and to failed at it. */
export function Meter({ value, max, label }: { value: number; max: number; label?: string }) {
  const share = max > 0 ? Math.min(1, value / max) : 0;
  const tone = share >= 1 ? 'full' : share >= 0.8 ? 'near' : '';
  return (
    <span className={`meter ${tone}`} role="meter" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-label={label}>
      <i style={{ inlineSize: `${(share * 100).toFixed(1)}%` }} />
    </span>
  );
}

/** Says plainly whether an agent runs confined, and when not, why. */
export function SandboxNote({ box }: { box: { confined: boolean; why: 'off' | 'machine' | 'engine' | null } }) {
  const { t } = useTranslation();
  return (
    <div className={box.confined ? 'banner' : 'banner bad'}>
      <Icon name="shield" />
      <span>{box.confined ? t('sandbox.on_note') : t(`sandbox.why_${box.why ?? 'off'}`)}</span>
    </div>
  );
}

/** An on and off switch, as `tog` in the design mock-ups. */
export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={on ? 'tog on' : 'tog'} onClick={() => onChange(!on)} />;
}

/**
 * A person, drawn apart from agents: a neutral circle with their initial, never an agent's
 * colour.
 */
export function Pav({ name, large }: { name: string; large?: boolean }) {
  return (
    <span className={large ? 'pav lg' : 'pav'} aria-hidden="true">
      {Array.from(name.trim())[0]?.toUpperCase() ?? '?'}
    </span>
  );
}

/** A QR code for a link, drawn as one SVG path. Dark on white, so every camera reads it. */
export function Qr({ text, label }: { text: string; label: string }) {
  const { path, size } = useMemo(() => {
    const { data, size: n } = encode(text, { ecc: 'M', border: 2 });
    let d = '';
    data.forEach((row, y) => row.forEach((dark, x) => (d += dark ? `M${x} ${y}h1v1h-1z` : '')));
    return { path: d, size: n };
  }, [text]);
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#1A1320" />
    </svg>
  );
}
