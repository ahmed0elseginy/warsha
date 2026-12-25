import type { AgentStatus } from '@warsha/contracts';
import type { Scene, SceneBot, SceneCrate, Station } from './scene.js';

type Pt = [number, number];

const INK = '#1A1320';
const SC: Record<AgentStatus, string> = { working: '#DCAB3C', waiting: '#6D87D6', failed: '#D96A62', idle: '#A199AB', done: '#5CA97A' };
const EYE: Record<AgentStatus, string> = { working: '#FFE7A0', waiting: '#B9C8FF', failed: '#FF7466', idle: '#8A90A2', done: '#A4E8B8' };

/** Pixels per tile across the floor, and per unit of height. Depth is the view's own: see `fit`. */
const ACROSS = 56;
const UP = 44;
/** How far a tile of depth leans to the side, so that boxes show their right side. */
const LEAN = 13;
const WALL = 2.3;
const [DEPTH_MIN, DEPTH_MAX] = [28, 46];
/** Kept clear under the line for the zoom buttons, in screen pixels. */
const FOOT = 44;
const STEEL = '#7E8AA8';

/** The shape of a panel that the whole line fills, wall to walkway: width over height. */
export const floorAspect = (scene: Scene): number => (scene.GX * ACROSS + scene.GY * LEAN) / (WALL * UP + scene.GY * 34 + 40);
const mixCache = new Map<string, string>();
function mix(hex: string, to: number, t: number): string {
  const key = `${hex}${to}${t}`;
  let value = mixCache.get(key);
  if (!value) {
    const n = parseInt(hex.slice(1), 16);
    value = `#${[n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (to - v) * t).toString(16).padStart(2, '0')).join('')}`;
    mixCache.set(key, value);
  }
  return value;
}
interface Live {
  x: number;
  y: number;
  moving: boolean;
}

interface Comm {
  from: string;
  to: string;
  t: number;
  text: string;
}

export interface FloorCallbacks {
  onAgent: (agentId: string) => void;
  onGate: () => void;
}

/**
 * Draws a scene on a canvas and moves things between the positions the scene gives. It
 * decides nothing: a robot works because its agent is working, a crate moves because its
 * task moved. The floor is seen straight on: the line runs across the panel, the back wall
 * stands behind it, and both reach the panel's edges whatever its shape.
 */
export class FloorView {
  private readonly g: CanvasRenderingContext2D;
  private scene: Scene | null = null;
  private readonly bots = new Map<string, Live>();
  private readonly crates = new Map<string, number>();
  private readonly heads = new Map<string, Pt>();
  private readonly says = new Map<string, { text: string; t: number }>();
  private comms: Comm[] = [];
  private smoke: { x: number; y: number; t: number }[] = [];
  private gateOpen = 0;
  /** Pixels per tile from the back wall to the front. */
  private depth = 34;
  /** How much of the back wall shows, in units of height: its windows grow with it. */
  private wall = WALL;
  private t = 0;
  private last = 0;
  private frame = 0;
  private W = 0;
  private H = 0;
  private dpr = 1;
  private cam = { x: 0, y: 0, z: 1 };
  private goal = { on: false, x: 0, y: 0, z: 1 };
  private free = false;
  private hover: string | null = null;
  private colors = { sky: '', floor: '', wall: '', wall2: '', panel: '', text: '', accent: '', dark: false };
  private readonly still: boolean;
  private readonly observer: ResizeObserver;
  private readonly pointers = new Map<number, Pt>();
  private drag: { x: number; y: number; moved: boolean; pinch: number } | null = null;
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly callbacks: FloorCallbacks,
  ) {
    const g = canvas.getContext('2d');
    if (!g) throw new Error('This browser cannot draw the floor.');
    this.g = g;
    this.still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.theme();
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    this.resize();
    this.listen();
    this.frame = requestAnimationFrame(this.tick);
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    for (const stop of this.cleanup) stop();
  }

  /** Re-reads the colours from the page, after a theme change. */
  theme(): void {
    const cs = getComputedStyle(this.canvas);
    const v = (name: string) => cs.getPropertyValue(name).trim();
    this.colors = {
      sky: v('--f-sky'),
      floor: v('--f-floor'),
      wall: v('--f-wall'),
      wall2: v('--f-wall-2'),
      panel: v('--panel'),
      text: v('--text'),
      accent: v('--accent'),
      dark: cs.colorScheme.includes('dark') && !cs.colorScheme.includes('light'),
    };
  }

  setScene(scene: Scene): void {
    const first = this.scene === null;
    const resized = !this.scene || this.scene.GX !== scene.GX || this.scene.GY !== scene.GY;
    this.scene = scene;
    for (const bot of scene.bots) {
      if (!this.bots.has(bot.id)) {
        const [x, y] = this.target(bot);
        this.bots.set(bot.id, { x, y, moving: false });
      }
    }
    for (const id of [...this.bots.keys()]) if (!scene.bots.some((b) => b.id === id)) this.bots.delete(id);
    for (const crate of scene.crates) {
      // A crate that is new to the line rolls in from its start; on first sight everything is already in place.
      if (!this.crates.has(crate.id)) this.crates.set(crate.id, first ? crate.x : 0.4);
    }
    for (const id of [...this.crates.keys()]) if (!scene.crates.some((c) => c.id === id)) this.crates.delete(id);
    if (resized && !this.free) this.fit(first);
  }

  /** A message one agent sent another: the courier drone flies it across. */
  message(from: string, to: string, text: string): void {
    if (this.still || !this.bots.has(from) || !this.bots.has(to)) return;
    this.comms.push({ from, to, t: 0, text: text.length > 44 ? `${text.slice(0, 43)}…` : text });
  }

  /** A task left the gate. */
  shipped(): void {
    this.gateOpen = 2;
  }

  fit(now = false): void {
    if (!this.scene) return;
    this.free = false;
    const { GX, GY } = this.scene;
    const pad = this.W < 700 ? 12 : 20;
    const wide = (this.W - pad * 2) / (GX * ACROSS + GY * LEAN);
    const H = this.H - FOOT;
    // The line fills the width; a taller panel gets a deeper floor, and wall and floor cover the rest.
    this.depth = Math.max(DEPTH_MIN, Math.min(DEPTH_MAX, (H / wide - WALL * UP) / GY));
    const z = Math.max(0.22, Math.min(2, wide, H / (WALL * UP + GY * this.depth)));
    this.wall = Math.max(WALL, Math.min(4.4, WALL + ((H / z - WALL * UP - GY * this.depth) * 0.5) / UP));
    Object.assign(this.goal, { on: !now && !this.still, x: (GX * ACROSS - GY * LEAN) / 2, y: this.H / z / 2 - this.wall * UP, z });
    if (now || this.still) Object.assign(this.cam, { x: this.goal.x, y: this.goal.y, z });
  }

  zoomBy(factor: number): void {
    this.zoomAt(this.W / 2, this.H / 2, this.cam.z * factor);
  }

  private zoomAt(sx: number, sy: number, next: number): void {
    const nz = Math.max(0.22, Math.min(3, next));
    const wx = this.cam.x + (sx - this.W / 2) / this.cam.z;
    const wy = this.cam.y + (sy - this.H / 2) / this.cam.z;
    this.cam.z = nz;
    this.cam.x = wx - (sx - this.W / 2) / nz;
    this.cam.y = wy - (sy - this.H / 2) / nz;
    this.goal.on = false;
    this.free = true;
  }

  private resize(): void {
    this.dpr = Math.min(2, devicePixelRatio || 1);
    this.W = this.canvas.clientWidth;
    this.H = this.canvas.clientHeight;
    this.canvas.width = Math.max(1, this.W * this.dpr);
    this.canvas.height = Math.max(1, this.H * this.dpr);
    if (!this.free) this.fit(true);
  }

  private target(bot: SceneBot): Pt {
    const busy = bot.status === 'working' || bot.status === 'waiting' || bot.status === 'failed';
    return busy ? [bot.wx, bot.wy] : [bot.hx, bot.hy];
  }

  private readonly tick = (now: number): void => {
    const dt = Math.min(0.05, this.last ? (now - this.last) / 1000 : 0.016);
    this.last = now;
    this.step(dt);
    this.draw();
    this.frame = requestAnimationFrame(this.tick);
  };

  private step(dt: number): void {
    const scene = this.scene;
    if (!scene) return;
    this.t += dt;
    this.gateOpen = Math.max(0, this.gateOpen - dt);
    for (const bot of scene.bots) {
      const live = this.bots.get(bot.id);
      if (!live) continue;
      const [tx, ty] = this.target(bot);
      const ox = live.x;
      const oy = live.y;
      if (this.still) {
        live.x = tx;
        live.y = ty;
      } else {
        const sp = 2.6 * dt;
        if (Math.abs(live.x - tx) > 0.005) {
          if (Math.abs(live.y - bot.aisle) > 0.005) live.y += Math.sign(bot.aisle - live.y) * Math.min(sp, Math.abs(bot.aisle - live.y));
          else live.x += Math.sign(tx - live.x) * Math.min(sp, Math.abs(tx - live.x));
        } else if (Math.abs(live.y - ty) > 0.005) {
          live.y += Math.sign(ty - live.y) * Math.min(sp, Math.abs(ty - live.y));
        }
      }
      live.moving = Math.abs(live.x - ox) + Math.abs(live.y - oy) > 0.0005;
      if (bot.status === 'failed' && bot.sx !== null && !this.still && Math.random() < dt * 4) this.smoke.push({ x: bot.sx, y: scene.ly + 0.8, t: 0 });
    }
    for (const crate of scene.crates) {
      const x = this.crates.get(crate.id) ?? crate.x;
      const next = this.still ? crate.x : x < crate.x ? Math.min(crate.x, x + 2.1 * dt) : Math.max(crate.x, x - 2.1 * dt);
      this.crates.set(crate.id, next);
    }
    this.comms = this.comms.filter((m) => {
      const was = m.t;
      m.t += dt / 1.3;
      if (was < 1 && m.t >= 1) this.says.set(m.to, { text: m.text, t: 2.8 });
      return m.t < 1.5;
    });
    for (const [id, say] of this.says) {
      say.t -= dt;
      if (say.t <= 0) this.says.delete(id);
    }
    this.smoke = this.smoke.filter((s) => (s.t += dt) < 1.6);
    if (this.goal.on) {
      const k = Math.min(1, dt * 6);
      this.cam.x += (this.goal.x - this.cam.x) * k;
      this.cam.y += (this.goal.y - this.cam.y) * k;
      this.cam.z += (this.goal.z - this.cam.z) * k;
      if (Math.abs(this.goal.z - this.cam.z) < 0.002 && Math.abs(this.goal.x - this.cam.x) < 0.5) this.goal.on = false;
    }
  }

  // ---- drawing primitives ----

  /** Where a point of the floor is drawn: `x` along the line, `y` towards the viewer, `z` up. */
  private at(x: number, y: number, z = 0): Pt {
    return [x * ACROSS - y * LEAN, y * this.depth - z * UP];
  }

  /** A part of a box's front, in fractions of its width and height. */
  private front(x: number, y: number, z: number, w: number, d: number, h: number, u0: number, u1: number, v0: number, v1: number): Pt[] {
    return ([[u0, v0], [u1, v0], [u1, v1], [u0, v1]] as const).map(([u, v]) => this.at(x + u * w, y + d, z + h - v * h));
  }

  private rect(x0: number, y0: number, x1: number, y1: number): Pt[] {
    return [this.at(x0, y0), this.at(x1, y0), this.at(x1, y1), this.at(x0, y1)];
  }

  private poly(p: Pt[], fill: string | null, stroke = true): void {
    const g = this.g;
    g.beginPath();
    g.moveTo(p[0]![0], p[0]![1]);
    for (let i = 1; i < p.length; i += 1) g.lineTo(p[i]![0], p[i]![1]);
    g.closePath();
    if (fill) {
      g.fillStyle = fill;
      g.fill();
    }
    if (stroke) g.stroke();
  }

  private box(x: number, y: number, z: number, w: number, d: number, h: number, c: string): void {
    this.poly([this.at(x + w, y, z + h), this.at(x + w, y + d, z + h), this.at(x + w, y + d, z), this.at(x + w, y, z)], mix(c, 0, 0.28));
    this.poly([this.at(x, y + d, z + h), this.at(x + w, y + d, z + h), this.at(x + w, y + d, z), this.at(x, y + d, z)], c);
    this.poly([this.at(x, y, z + h), this.at(x + w, y, z + h), this.at(x + w, y + d, z + h), this.at(x, y + d, z + h)], mix(c, 255, 0.22));
  }

  private line(a: Pt, b: Pt, color: string, width = 1): void {
    const g = this.g;
    g.save();
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    g.moveTo(a[0], a[1]);
    g.lineTo(b[0], b[1]);
    g.stroke();
    g.restore();
  }

  private floorText(text: string, x: number, y: number, size: number, alpha: number): void {
    const g = this.g;
    const p = this.at(x, y);
    g.save();
    g.translate(p[0], p[1]);
    g.font = `600 ${size}px "IBM Plex Sans","IBM Plex Sans Arabic",system-ui,sans-serif`;
    g.fillStyle = this.colors.dark ? '#DEDBD6' : INK;
    g.globalAlpha = alpha;
    g.textAlign = 'left';
    g.direction = 'ltr';
    g.fillText(text, 0, 0);
    g.restore();
  }

  private robot(a: SceneBot, live: Live): Pt {
    const g = this.g;
    const t = this.still ? 0 : this.t;
    const k = a.scale;
    const c = a.color;
    const st = a.status;
    const { y } = live;
    let { x } = live;
    const atWork = Math.abs(live.x - a.wx) + Math.abs(live.y - a.wy) < 0.05;
    const work = st === 'working' && !live.moving && !a.lead && a.sx !== null && atWork;
    const z = live.moving ? Math.abs(Math.sin(t * 11 + a.seed)) * 0.06 : st === 'idle' || st === 'done' ? Math.sin(t * 2 + a.seed) * 0.02 : 0;
    if (st === 'failed') x += Math.sin(t * 38) * 0.012;
    const s = this.at(x + 0.27 * k, y + 0.42 * k, 0);
    g.save();
    g.fillStyle = 'rgba(26,19,32,.2)';
    g.beginPath();
    g.ellipse(s[0], s[1], 21 * k, 10 * k, 0, 0, 7);
    g.fill();
    g.restore();
    this.box(x + 0.09 * k, y + 0.09 * k, z, 0.36 * k, 0.36 * k, 0.14 * k, '#4A4F60');
    const bz = z + 0.14 * k;
    this.box(x, y, bz, 0.54 * k, 0.54 * k, 0.58 * k, c);
    this.poly(this.front(x, y, bz, 0.54 * k, 0.54 * k, 0.58 * k, 0.3, 0.7, 0.3, 0.55), '#1A1320');
    this.poly(this.front(x, y, bz, 0.54 * k, 0.54 * k, 0.58 * k, 0.36, 0.48, 0.36, 0.49), EYE[st], false);
    if (work) {
      const w = 0.14 + Math.abs(Math.sin(t * 9 + a.seed)) * 0.16;
      this.box(x + 0.03 * k, y + 0.54 * k, z + 0.26 + w, 0.13, 0.34, 0.12, '#8E94A8');
      this.box(x + 0.38 * k, y + 0.54 * k, z + 0.46 - w * 0.8, 0.13, 0.34, 0.12, '#8E94A8');
    }
    if (st === 'waiting') this.box(x - 0.12 * k, y + 0.3 * k, z + 0.55 * k, 0.11, 0.11, 0.5 + Math.sin(t * 3) * 0.04, '#8E94A8');
    const hx = x - 0.05 * k;
    const hy = y - 0.05 * k;
    const hz = z + 0.76 * k;
    const hw = 0.64 * k;
    const hh = 0.48 * k;
    this.box(hx, hy, hz, hw, hw, hh, c);
    this.poly(this.front(hx, hy, hz, hw, hw, hh, 0.1, 0.9, 0.16, 0.84), '#151821');
    const blink = (t + a.seed) % 4.3 < 0.12 && st !== 'working' && !this.still;
    const eye = st === 'failed' && t % 0.7 < 0.35 ? '#5A2420' : EYE[st];
    if (blink || a.eyes === 1) {
      this.poly(this.front(hx, hy, hz, hw, hw, hh, 0.22, 0.78, blink ? 0.48 : 0.38, blink ? 0.56 : 0.62), eye, false);
    } else {
      const e = a.eyes === 2 ? [0.4, 0.62] : [0.34, 0.68];
      this.poly(this.front(hx, hy, hz, hw, hw, hh, 0.24, 0.42, e[0]!, e[1]!), eye, false);
      this.poly(this.front(hx, hy, hz, hw, hw, hh, 0.58, 0.76, e[0]!, e[1]!), eye, false);
    }
    const top = hz + hh;
    const lit = st === 'working' ? '#FFE7A0' : c;
    const ant = (u: number, v: number, len: number): void => {
      const p = this.at(hx + u * hw, hy + v * hw, top);
      this.line(p, [p[0], p[1] - len], INK, 1.5);
      g.beginPath();
      g.arc(p[0], p[1] - len - 2, 3 * k, 0, 7);
      g.fillStyle = lit;
      g.fill();
      g.stroke();
    };
    if (a.head === 0) ant(0.5, 0.5, 9);
    else if (a.head === 1) {
      this.box(hx + 0.02, hy + 0.2 * k, top, 0.14 * k, 0.2 * k, 0.16 * k, c);
      this.box(hx + hw - 0.14 * k - 0.02, hy + 0.2 * k, top, 0.14 * k, 0.2 * k, 0.16 * k, c);
    } else if (a.head === 2) this.box(hx + hw * 0.42, hy + 0.08 * k, top, hw * 0.16, hw * 0.7, 0.14 * k, mix(c, 0, 0.2));
    else if (a.head === 3) {
      ant(0.25, 0.5, 7);
      ant(0.75, 0.5, 7);
    } else if (a.head === 4) this.box(hx - 0.04, hy - 0.04, top, hw + 0.08, hw + 0.08, 0.07, mix(c, 0, 0.3));
    else for (const u of [0.12, 0.42, 0.72]) this.box(hx + u * hw, hy + 0.3 * k, top, hw * 0.16, hw * 0.16, 0.2 * k, '#FFE7A0');
    return this.at(x + 0.27 * k, y - 0.05 * k, top + 0.34);
  }

  /** A painted edge along the walkway in front of the line. */
  private walkway(x0: number, x1: number, y: number): void {
    const g = this.g;
    const amber = this.colors.dark ? 'rgba(220,171,60,.5)' : 'rgba(220,171,60,.85)';
    g.save();
    this.poly(this.rect(x0, y, x1, y + 0.16), amber, false);
    g.fillStyle = 'rgba(26,19,32,.55)';
    for (let x = Math.floor(x0 / 0.6) * 0.6; x < x1; x += 0.6) this.poly([this.at(x, y + 0.16), this.at(x + 0.2, y), this.at(x + 0.45, y), this.at(x + 0.25, y + 0.16)], 'rgba(26,19,32,.5)', false);
    g.restore();
  }

  /** The loading door in the wall behind Shipped. It rolls up when a task leaves the gate. */
  private dock(x: number): void {
    const [w, h] = [1.25, 1.55];
    const shut = this.gateOpen > 0 ? 0.35 : 1;
    this.poly([this.at(x - 0.1, 0), this.at(x + w + 0.1, 0), this.at(x + w + 0.1, 0, h + 0.1), this.at(x - 0.1, 0, h + 0.1)], '#4A5062');
    this.poly([this.at(x, 0), this.at(x + w, 0), this.at(x + w, 0, h), this.at(x, 0, h)], this.colors.sky);
    const foot = h * (1 - shut);
    this.poly([this.at(x, 0, foot), this.at(x + w, 0, foot), this.at(x + w, 0, h), this.at(x, 0, h)], '#5F8F78');
    for (let z = foot + 0.2; z < h - 0.05; z += 0.2) this.line(this.at(x, 0, z), this.at(x + w, 0, z), 'rgba(26,19,32,.35)', 1);
  }

  /** A lamp on the wall's pipe, straight above the robot that works at `sx`, and its light on the floor at `y`. */
  private lamp(sx: number, top: number, lit: boolean, y: number): void {
    const g = this.g;
    const x = sx - (y * LEAN) / ACROSS;
    const z = top - 0.3;
    if (lit) {
      g.save();
      g.globalAlpha = this.colors.dark ? 0.1 : 0.28;
      this.poly([this.at(x - 0.2, 0, z), this.at(x + 0.2, 0, z), this.at(sx + 0.85, y), this.at(sx - 0.75, y)], '#FFE7A0', false);
      g.restore();
    }
    this.line(this.at(x, 0, top), this.at(x, 0, z + 0.16), INK, 1.5);
    this.poly([this.at(x - 0.08, 0, z + 0.18), this.at(x + 0.08, 0, z + 0.18), this.at(x + 0.24, 0, z), this.at(x - 0.24, 0, z)], '#4A5062');
    this.poly([this.at(x - 0.15, 0, z), this.at(x + 0.15, 0, z), this.at(x + 0.1, 0, z - 0.07), this.at(x - 0.1, 0, z - 0.07)], lit ? '#FFE7A0' : mix('#4A5062', 255, 0.25));
  }

  private machine(a: Station, ly: number): void {
    const t = this.still ? 0 : this.t;
    const x = a.sx - 0.6;
    const y = ly + 0.3;
    if (a.style === 0) {
      this.box(x, y + 0.3, 0, 1.3, 0.75, 0.5, '#C9A97A');
      this.box(x + 0.15, y + 0.32, 0.5, 1, 0.12, 0.82, '#2B2F3D');
      this.poly(this.front(x + 0.15, y + 0.32, 0.5, 1, 0.12, 0.82, 0.07, 0.93, 0.1, 0.9), '#9FD8E3');
      [0.25, 0.42, 0.59, 0.76].forEach((v, i) => this.poly(this.front(x + 0.15, y + 0.32, 0.5, 1, 0.12, 0.82, 0.14, [0.8, 0.6, 0.72, 0.5][i]!, v - 0.04, v + 0.04), '#2B2F3D', false));
    } else if (a.style === 1 && !a.variant) {
      this.box(x, y, 0, 1.25, 1.05, 1.05, '#7E8AA8');
      this.box(x + 0.15, y + 0.15, 1.05, 0.32, 0.32, 0.7, '#5D6680');
      this.box(x + 0.7, y + 0.2, 1.05, 0.4, 0.6, 0.22, '#5D6680');
      this.poly(this.front(x, y, 0, 1.25, 1.05, 1.05, 0.12, 0.55, 0.2, 0.5), '#20232E');
      this.poly(this.front(x, y, 0, 1.25, 1.05, 1.05, 0.66, 0.88, 0.62, 0.8), '#C9423F');
    } else if (a.style === 1) {
      this.box(x, y + 0.05, 0, 1.25, 1, 0.85, '#B98FA8');
      this.box(x + 0.1, y + 0.15, 0.85, 0.5, 0.5, 0.5, '#96708A');
      this.box(x + 0.8, y + 0.25, 0.85, 0.3, 0.55, 0.18, '#96708A');
      this.poly(this.front(x, y + 0.05, 0, 1.25, 1, 0.85, 0.5, 0.85, 0.2, 0.65), '#F4EFE0');
    } else if (a.style === 2) {
      this.box(x, y + 0.25, 0, 1.25, 0.8, 0.75, '#7FAE92');
      this.poly(this.front(x, y + 0.25, 0, 1.25, 0.8, 0.75, 0.1, 0.6, 0.18, 0.6), '#20232E');
      if (a.status === 'working') {
        const u = (Math.sin(t * 5) + 1) / 2;
        this.poly(this.front(x, y + 0.25, 0, 1.25, 0.8, 0.75, 0.12 + u * 0.4, 0.18 + u * 0.4, 0.2, 0.58), '#5CC98A', false);
      }
    } else {
      this.box(x, y + 0.2, 0, 1.25, 0.9, 0.65, '#A99AD6');
      this.box(x + 0.2, y + 0.35, 0.65, 0.85, 0.55, 0.14, '#F8F5EA');
      this.poly(this.front(x, y + 0.2, 0, 1.25, 0.9, 0.65, 0.12, 0.88, 0.25, 0.45), '#20232E');
    }
    // The stack light is the station's own status lamp.
    const top = a.style === 1 && !a.variant ? 1.05 : 0.9;
    const on = a.status === 'failed' && !this.still ? t % 0.6 < 0.3 : true;
    this.box(x + 1.05, y + 0.35, 0, 0.1, 0.1, top + 0.35, '#4A5062');
    this.box(x + 1.01, y + 0.31, top + 0.35, 0.18, 0.18, 0.2, on ? SC[a.status] : '#5A2420');
  }

  private crate(c: SceneCrate, x0: number, by: number, label: boolean): void {
    const g = this.g;
    const x = x0 - 0.33;
    const y = by + 0.12;
    const colour = c.kind === 'failed' ? '#E07A70' : c.kind === 'gate' ? '#E9B43C' : '#D2A86A';
    const [z, w, d, h] = [0.34, 0.66, 0.56, 0.5];
    this.box(x, y, z, w, d, h, colour);
    // Packing tape over the lid and a little way down the front, so it reads as a parcel, not a block.
    const tape = mix(colour, 0, 0.16);
    const [t0, t1] = [x + w * 0.42, x + w * 0.58];
    this.poly([this.at(t0, y, z + h), this.at(t1, y, z + h), this.at(t1, y + d, z + h), this.at(t0, y + d, z + h)], mix(tape, 255, 0.22), false);
    this.poly(this.front(x, y, z, w, d, h, 0.42, 0.58, 0, 0.3), tape, false);
    if (label) {
      const p = this.at(x + 0.33, y + 0.56, 0.34 + 0.17);
      g.save();
      g.translate(p[0], p[1]);
      g.fillStyle = INK;
      g.font = '500 9px "JetBrains Mono",monospace';
      g.textAlign = 'center';
      g.fillText(c.key, 0, 2);
      g.restore();
    }
    if (c.worked && !this.still && Math.abs(x0 - c.x) < 0.01) {
      const f = (this.t * 6) % 1;
      ([[0.1, 0.3], [0.45, 0.1], [0.3, 0.5]] as const).forEach(([u], j) => {
        const q = (f + j * 0.33) % 1;
        const p = this.at(x + u, y + 0.58, 0.78 + q * 0.35);
        g.fillStyle = '#FFE7A0';
        g.beginPath();
        g.arc(p[0], p[1], 1.6 * (1 - q) + 0.6, 0, 7);
        g.fill();
      });
    }
  }

  private drone(color: string): void {
    const g = this.g;
    const w = Math.sin(this.t * 40) * 3;
    g.save();
    g.strokeStyle = INK;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(-11, -4);
    g.lineTo(11, -4);
    g.stroke();
    g.lineWidth = 1;
    for (const [dx, rx] of [[-11, 7 + w], [11, 7 - w]] as const) {
      g.beginPath();
      g.ellipse(dx, -5, rx, 2, 0, 0, 7);
      g.fillStyle = this.colors.panel;
      g.fill();
      g.stroke();
    }
    g.fillStyle = color;
    g.beginPath();
    g.roundRect(-6, -4, 12, 8, 3);
    g.fill();
    g.stroke();
    g.fillStyle = '#F8F5EA';
    g.fillRect(-5, 5, 10, 7);
    g.strokeRect(-5, 5, 10, 7);
    g.beginPath();
    g.moveTo(-5, 5);
    g.lineTo(0, 9);
    g.lineTo(5, 5);
    g.stroke();
    g.restore();
  }

  private tag(text: string, color: string, strong: boolean): void {
    const g = this.g;
    g.save();
    g.font = '500 10.5px "IBM Plex Sans","IBM Plex Sans Arabic",system-ui,sans-serif';
    const w = g.measureText(text).width + 22;
    g.fillStyle = this.colors.panel;
    g.strokeStyle = strong ? this.colors.accent : INK;
    g.lineWidth = strong ? 2 : 1;
    g.beginPath();
    g.roundRect(-w / 2, -9, w, 17, 5);
    g.fill();
    g.stroke();
    g.fillStyle = color;
    g.beginPath();
    g.arc(-w / 2 + 9, -0.5, 3.2, 0, 7);
    g.fill();
    g.fillStyle = this.colors.text;
    g.textAlign = 'center';
    g.fillText(text, 5, 3.5);
    g.restore();
  }

  private badge(y: number, st: AgentStatus): void {
    if (st === 'working' || st === 'idle' || st === 'done') return;
    const g = this.g;
    const r = 9;
    const color = SC[st];
    g.save();
    if (!this.still) {
      const q = (this.t * (st === 'failed' ? 1.6 : 1)) % 1;
      g.strokeStyle = color;
      g.globalAlpha = 1 - q;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(0, y, r + q * 14, 0, 7);
      g.stroke();
      g.globalAlpha = 1;
    }
    g.fillStyle = color;
    g.strokeStyle = INK;
    g.lineWidth = 1;
    g.beginPath();
    if (st === 'failed') {
      g.moveTo(0, y - r - 2);
      g.lineTo(r + 2, y + r - 1);
      g.lineTo(-r - 2, y + r - 1);
      g.closePath();
    } else g.arc(0, y, r, 0, 7);
    g.fill();
    g.stroke();
    g.fillStyle = '#fff';
    g.font = '600 12px "IBM Plex Sans",system-ui,sans-serif';
    g.textAlign = 'center';
    g.fillText(st === 'failed' ? '!' : '?', 0, y + (st === 'failed' ? 6 : 4));
    g.restore();
  }

  private draw(): void {
    const g = this.g;
    const F = this.scene;
    const T = this.colors;
    const { dpr, W, H, cam } = this;
    const z = cam.z;
    const hi = z >= 0.55;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = T.sky;
    g.fillRect(0, 0, W, H);
    if (!F) return;
    const t = this.still ? 0 : this.t;
    g.setTransform(dpr * z, 0, 0, dpr * z, dpr * (W / 2 - cam.x * z), dpr * (H / 2 - cam.y * z));
    g.lineJoin = 'round';
    g.lineWidth = 1;
    g.strokeStyle = INK;
    const { GY, ly, by } = F;
    // What the panel shows, in floor tiles: the wall and the floor run to its edges.
    const [left, right] = [(cam.x - W / 2 / z) / ACROSS, (cam.x + W / 2 / z) / ACROSS];
    const [above, below] = [cam.y - H / 2 / z, (cam.y + H / 2 / z) / this.depth];
    const front = Math.max(GY, below);
    const lean = ((front + 1) * LEAN) / ACROSS;
    this.poly(this.rect(left - 1, 0, right + 1 + lean, front + 1), T.floor);
    if (hi) {
      g.save();
      g.strokeStyle = 'rgba(26,19,32,.07)';
      g.beginPath();
      for (let x = Math.ceil(left); x < right + lean; x += 1) {
        g.moveTo(...this.at(x, 0));
        g.lineTo(...this.at(x, front));
      }
      for (let y = 1; y < front; y += 1) {
        g.moveTo(left * ACROSS, y * this.depth);
        g.lineTo(right * ACROSS, y * this.depth);
      }
      g.stroke();
      g.restore();
    }
    F.zones.forEach((zone, i) => {
      g.save();
      g.setLineDash([4, 4]);
      g.strokeStyle = 'rgba(26,19,32,.3)';
      this.poly(this.rect(zone.x0, 0.7, zone.x1, GY), zone.kind === 'shipped' ? 'rgba(92,169,122,.2)' : i % 2 ? 'rgba(26,19,32,.04)' : 'rgba(255,255,255,.14)');
      g.restore();
      this.floorText(zone.label, zone.x0 + 0.15, GY - 0.14, z >= 0.8 ? 13 : 20, 0.55);
    });
    this.walkway(left - 1, right + 1 + lean, GY + 0.35);
    // Where the station would stand, against the back wall, clear of the aisle and the next zone.
    for (const spot of F.vacant) this.floorText(spot.label, spot.x, ly + 0.9, 10, 0.45);
    const top = Math.max(WALL, -above / UP) + 1;
    this.poly([this.at(left - 1, 0), this.at(right + 1, 0), this.at(right + 1, 0, top), this.at(left - 1, 0, top)], T.wall);
    this.poly([this.at(left - 1, 0), this.at(right + 1, 0), this.at(right + 1, 0, 0.75), this.at(left - 1, 0, 0.75)], T.wall2);
    // The project's name is on the wall, and the windows leave room for it.
    g.save();
    g.font = '600 20px "IBM Plex Sans","IBM Plex Sans Arabic",system-ui,sans-serif';
    g.fillStyle = T.dark ? '#DEDBD6' : INK;
    g.globalAlpha = 0.8;
    g.textAlign = 'left';
    g.direction = 'ltr';
    const paneTop = this.wall - 0.5;
    const signX = 0.3 - (GY * LEAN) / ACROSS;
    const sign = this.at(signX, 0, (1 + paneTop) / 2 - 0.15);
    g.fillText(F.name, sign[0], sign[1]);
    const signEnd = signX + g.measureText(F.name).width / ACROSS;
    g.restore();
    for (let x = 0.2 + Math.floor(left / 2.4) * 2.4; x < right; x += 2.4) {
      if (x + 1.3 > signX - 0.3 && x < signEnd + 0.3) continue;
      if (x + 1.3 > F.shipX - 0.2 && x < F.shipX + 1.5) continue;
      this.poly([this.at(x, 0, 1), this.at(x + 1.3, 0, 1), this.at(x + 1.3, 0, paneTop), this.at(x, 0, paneTop)], T.sky);
      this.line(this.at(x + 0.65, 0, 1), this.at(x + 0.65, 0, paneTop), T.wall2, 3);
      this.line(this.at(x, 0, (1 + paneTop) / 2), this.at(x + 1.3, 0, (1 + paneTop) / 2), T.wall2, 3);
      this.box(x - 0.08, 0, 0.92, 1.46, 0.12, 0.08, T.wall);
    }
    this.dock(F.shipX + 0.05);
    // A pipe along the top of the wall, and a lamp for each station, lit while its agent works.
    const pipe = this.wall - 0.22;
    this.poly([this.at(left - 1, 0, pipe), this.at(right + 1, 0, pipe), this.at(right + 1, 0, pipe - 0.13), this.at(left - 1, 0, pipe - 0.13)], STEEL);
    for (let x = Math.floor(left / 3) * 3 + 1.8; x < right; x += 3) this.poly([this.at(x, 0, pipe + 0.05), this.at(x + 0.14, 0, pipe + 0.05), this.at(x + 0.14, 0, pipe - 0.18), this.at(x, 0, pipe - 0.18)], mix(STEEL, 0, 0.24));
    for (const station of F.stations) this.lamp(station.sx, pipe - 0.13, station.status === 'working', ly + 2.6);

    // Seen straight on, what stands nearer the viewer covers what is behind it: things are
    // drawn in the order of their front edge.
    const items: [number, () => void][] = [];
    const add = (depth: number, fn: () => void): void => {
      items.push([depth, fn]);
    };
    const lead = F.bots.find((b) => b.lead);
    if (lead) {
      add(lead.hy - 0.7, () => {
        const y = lead.hy - 1.5;
        this.box(0.5, y, 0, 1.5, 0.8, 0.55, '#C9A97A');
        this.box(0.6, y + 0.05, 0.55, 1.3, 0.12, 0.95, '#2B2F3D');
        this.poly(this.front(0.6, y + 0.05, 0.55, 1.3, 0.12, 0.95, 0.06, 0.94, 0.1, 0.9), '#9FD8E3');
      });
    }
    for (const station of F.stations) add(ly + 1.35, () => this.machine(station, ly));
    const rolling = !this.still && F.crates.some((c) => Math.abs((this.crates.get(c.id) ?? c.x) - c.x) > 0.01);
    for (let x = 0.2; x < F.shipX + 0.2; x += 1) {
      add(by + 0.8, () => {
        const w = Math.min(1, F.shipX + 0.2 - x);
        this.box(x, by, 0, w, 0.8, 0.34, '#565C6E');
        if (hi) {
          const off = rolling ? (t * 1.6) % 0.5 : 0.25;
          for (let u = off; u < w; u += 0.5) this.line(this.at(x + u, by + 0.06, 0.34), this.at(x + u, by + 0.74, 0.34), 'rgba(26,19,32,.4)', 1.5);
        }
      });
    }
    for (const crate of F.crates) {
      const cx = this.crates.get(crate.id) ?? crate.x;
      // After the belt it rests on, before the gate's front post.
      add(by + 0.85, () => this.crate(crate, cx, by, z > 0.85));
    }
    // Backlog: crates stacked beside the start of the belt, one per waiting task, eight at most.
    add(by - 0.25, () => {
      this.box(0.25, by - 1.3, 0, 0.95, 1.05, 0.14, '#A98456');
      for (let k = 0; k < Math.min(F.backlog, 8); k += 1) {
        this.box(0.31 + (k % 2) * 0.42, by - 1.24 + (Math.floor(k / 2) % 2) * 0.48, 0.14 + Math.floor(k / 4) * 0.36, 0.38, 0.42, 0.34, '#D2A86A');
      }
    });
    const gx = F.gateX + 0.3;
    const open = this.gateOpen > 0;
    add(by - 0.1, () => this.box(gx, by - 0.26, 0, 0.16, 0.16, 1, '#4A5062'));
    add(by + 1.06, () => {
      this.box(gx, by + 0.9, 0, 0.16, 0.16, 1, '#4A5062');
      if (open) this.box(gx + 0.03, by - 0.26, 0.95, 0.1, 0.1, 0.9, '#E9B43C');
      else this.box(gx + 0.03, by - 0.26, 0.9, 0.1, 1.32, 0.1, '#E9B43C');
      const p = this.at(gx + 0.08, by + 0.98, 1.14);
      const blink = this.still || t % 1 < 0.5;
      g.fillStyle = open ? '#5CC98A' : F.gateWaiting ? (blink ? '#FFC93C' : '#8A6A14') : '#4A4F60';
      g.beginPath();
      g.arc(p[0], p[1], 6, 0, 7);
      g.fill();
      g.stroke();
      if (F.gateWaiting && !open && !this.still) {
        g.save();
        g.strokeStyle = '#FFC93C';
        g.globalAlpha = 1 - (t % 1);
        g.lineWidth = 2;
        g.beginPath();
        g.arc(p[0], p[1], 8 + (t % 1) * 12, 0, 7);
        g.stroke();
        g.restore();
      }
    });
    add(by + 0.95, () => {
      this.box(F.shipX + 0.05, by - 0.15, 0, 0.95, 1.1, 0.14, '#A98456');
      for (let k = 0; k < Math.min(F.shipped, 8); k += 1) {
        this.box(F.shipX + 0.11 + (k % 2) * 0.42, by - 0.08 + (Math.floor(k / 2) % 2) * 0.48, 0.14 + Math.floor(k / 4) * 0.36, 0.38, 0.42, 0.34, '#D2A86A');
      }
    });
    this.heads.clear();
    for (const bot of F.bots) {
      const live = this.bots.get(bot.id);
      if (live) add(live.y + 0.54 * bot.scale, () => this.heads.set(bot.id, this.robot(bot, live)));
    }
    items.sort((a, b) => a[0] - b[0]);
    for (const [, fn] of items) fn();

    // Overlays, always on top.
    for (const s of this.smoke) {
      const p = this.at(s.x, s.y, 1.5 + s.t * 0.9);
      g.fillStyle = `rgba(60,50,60,${0.4 * (1 - s.t / 1.6)})`;
      g.beginPath();
      g.arc(p[0], p[1], 5 + s.t * 7, 0, 7);
      g.fill();
    }
    for (const m of this.comms) {
      const a = this.heads.get(m.from);
      const b = this.heads.get(m.to);
      const sender = F.bots.find((bot) => bot.id === m.from);
      if (!a || !b || !sender) continue;
      const e = Math.min(1, m.t);
      const k = e < 0.5 ? 2 * e * e : 1 - Math.pow(-2 * e + 2, 2) / 2;
      const cx = (a[0] + b[0]) / 2;
      const cy = Math.min(a[1], b[1]) - 50 - Math.abs(a[0] - b[0]) * 0.12 - Math.abs(a[1] - b[1]) * 0.2;
      const at = (q: number): Pt => [(1 - q) * (1 - q) * a[0] + 2 * (1 - q) * q * cx + q * q * b[0], (1 - q) * (1 - q) * a[1] + 2 * (1 - q) * q * cy + q * q * b[1]];
      g.save();
      g.strokeStyle = '#4F9FAF';
      g.lineWidth = 2.5 / Math.max(0.6, z);
      g.setLineDash([6, 5]);
      g.lineDashOffset = -t * 40;
      g.globalAlpha = m.t > 1 ? 1 - (m.t - 1) * 2 : 1;
      g.beginPath();
      g.moveTo(a[0], a[1]);
      for (let q = 0.05; q <= k + 0.001; q += 0.05) {
        const p = at(q);
        g.lineTo(p[0], p[1]);
      }
      g.stroke();
      g.restore();
      if (m.t < 1) {
        const p = at(k);
        const s = 1 / Math.max(0.55, Math.min(1, z));
        g.save();
        g.translate(p[0], p[1]);
        g.scale(s, s);
        this.drone(sender.color);
        g.restore();
      }
    }
    const up = 1 / Math.max(0.45, Math.min(1, z));
    for (const bot of F.bots) {
      const h = this.heads.get(bot.id);
      if (!h) continue;
      const show = hi || bot.id === this.hover;
      g.save();
      g.translate(h[0], h[1]);
      g.scale(up, up);
      if (show) this.tag(bot.name, SC[bot.status], bot.id === this.hover);
      this.badge(show ? -22 : -6, bot.status);
      g.restore();
    }
    if (hi) {
      for (const [id, say] of this.says) {
        const h = this.heads.get(id);
        const bot = F.bots.find((b) => b.id === id);
        if (!h || !bot) continue;
        g.save();
        g.font = '400 10.5px "IBM Plex Sans","IBM Plex Sans Arabic",system-ui,sans-serif';
        const w = g.measureText(say.text).width + 18;
        const y = h[1] - (bot.status === 'waiting' || bot.status === 'failed' ? 58 : 34);
        g.globalAlpha = Math.min(1, say.t * 3);
        g.fillStyle = INK;
        g.beginPath();
        g.roundRect(h[0] - w / 2, y, w, 22, 6);
        g.fill();
        g.beginPath();
        g.moveTo(h[0] - 5, y + 21);
        g.lineTo(h[0], y + 27);
        g.lineTo(h[0] + 5, y + 21);
        g.fill();
        g.fillStyle = '#F8F5EA';
        g.textAlign = 'center';
        g.fillText(say.text, h[0], y + 15);
        g.restore();
      }
    }
  }

  // ---- pointer ----

  private toWorld(sx: number, sy: number): Pt {
    return [this.cam.x + (sx - this.W / 2) / this.cam.z, this.cam.y + (sy - this.H / 2) / this.cam.z];
  }

  private pickAgent(sx: number, sy: number): string | null {
    if (!this.scene) return null;
    const [wx, wy] = this.toWorld(sx, sy);
    let best: string | null = null;
    let distance = 1e9;
    for (const bot of this.scene.bots) {
      const live = this.bots.get(bot.id);
      if (!live) continue;
      const p = this.at(live.x + 0.27 * bot.scale, live.y + 0.27 * bot.scale, 0.65 * bot.scale);
      const d = Math.hypot(p[0] - wx, (p[1] - wy) * 0.8);
      if (d < 30 * bot.scale && d < distance) {
        distance = d;
        best = bot.id;
      }
    }
    return best;
  }

  private pickGate(sx: number, sy: number): boolean {
    if (!this.scene?.gateWaiting) return false;
    const [wx, wy] = this.toWorld(sx, sy);
    const p = this.at(this.scene.gateX + 0.38, this.scene.by + 0.5, 0.7);
    return Math.hypot(p[0] - wx, p[1] - wy) < 40;
  }

  private listen(): void {
    const cv = this.canvas;
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (event: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions): void => {
      cv.addEventListener(type, fn, options);
      this.cleanup.push(() => cv.removeEventListener(type, fn));
    };
    const at = (event: PointerEvent | WheelEvent): Pt => {
      const box = cv.getBoundingClientRect();
      return [event.clientX - box.left, event.clientY - box.top];
    };
    const spread = (): number => {
      const [a, b] = [...this.pointers.values()];
      return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 0;
    };
    on('pointerdown', (event) => {
      cv.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, at(event));
      const [x, y] = at(event);
      this.drag = { x, y, moved: false, pinch: spread() };
    });
    on('pointermove', (event) => {
      const [x, y] = at(event);
      if (!this.pointers.has(event.pointerId)) {
        const hit = this.pickAgent(x, y);
        this.hover = hit;
        cv.classList.toggle('pick', hit !== null || this.pickGate(x, y));
        return;
      }
      this.pointers.set(event.pointerId, [x, y]);
      if (!this.drag) return;
      if (this.pointers.size >= 2) {
        const now = spread();
        if (this.drag.pinch > 0 && now > 0) {
          const [a, b] = [...this.pointers.values()];
          this.zoomAt((a![0] + b![0]) / 2, (a![1] + b![1]) / 2, this.cam.z * (now / this.drag.pinch));
        }
        this.drag.pinch = now;
        this.drag.moved = true;
        return;
      }
      const dx = x - this.drag.x;
      const dy = y - this.drag.y;
      if (!this.drag.moved && Math.hypot(dx, dy) < 5) return;
      this.drag.moved = true;
      cv.classList.add('drag');
      this.cam.x -= dx / this.cam.z;
      this.cam.y -= dy / this.cam.z;
      this.drag.x = x;
      this.drag.y = y;
      this.goal.on = false;
      this.free = true;
    });
    const end = (event: PointerEvent): void => {
      const [x, y] = at(event);
      const wasDrag = this.drag?.moved ?? true;
      this.pointers.delete(event.pointerId);
      if (this.pointers.size === 0) {
        this.drag = null;
        cv.classList.remove('drag');
      } else if (this.drag) {
        const [rest] = [...this.pointers.values()];
        if (rest) Object.assign(this.drag, { x: rest[0], y: rest[1], pinch: 0 });
      }
      if (wasDrag || event.type === 'pointercancel') return;
      const hit = this.pickAgent(x, y);
      if (hit) this.callbacks.onAgent(hit);
      else if (this.pickGate(x, y)) this.callbacks.onGate();
    };
    on('pointerup', end);
    on('pointercancel', end);
    on('pointerleave', () => {
      this.hover = null;
    });
    on(
      'wheel',
      (event) => {
        event.preventDefault();
        const [x, y] = at(event);
        this.zoomAt(x, y, this.cam.z * Math.exp(-event.deltaY * 0.0015));
      },
      { passive: false },
    );
  }
}
