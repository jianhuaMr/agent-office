/**
 * PLACEHOLDER office engine (WP0) — fully replaced by WP2's pixel-art engine.
 * Implements the whole `OfficeEngine` contract (./api.ts) with colored circles on a dark
 * floor so the UI (WP4) can be developed against the real interface in parallel.
 */
import type { AgentId, AgentSnapshot, AgentStatus, Locale, OfficeStats } from '@shared/types';
import { statusLabel } from '@shared/tools';
import type { CreateOfficeEngine, EngineEvents, OfficeEngine, RenderAvatar } from './api';

const STATUS_COLOR: Record<AgentStatus, string> = {
  working: '#4ad6c4', waiting: '#ffd23f', done: '#8be37a', idle: '#ff9e4a', resting: '#9b8cff', error: '#ff5d73', offline: '#6b6375'
};
const FONT = "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'WenQuanYi Zen Hei', sans-serif";

interface Slot { id: AgentId; x: number; y: number; r: number } // CSS px, canvas-relative
type AnyHandler = (...args: never[]) => void;

export const createOfficeEngine: CreateOfficeEngine = (opts) => {
  const { canvas, scene } = opts;
  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) throw new Error('2D canvas context unavailable');
  const ctx: CanvasRenderingContext2D = ctx2d;
  let locale: Locale = opts.locale;
  let reducedMotion = opts.reducedMotion ?? false;
  let maxFps = opts.maxFps ?? (scene === 'widget' ? 15 : 30);
  let scale: number | 'auto' = opts.scale ?? 'auto';
  let agents: AgentSnapshot[] = [];
  let stats: OfficeStats | null = null;
  let slots: Slot[] = [];
  let selected: AgentId | null = null, hovered: AgentId | null = null, followed: AgentId | null = null;
  let pulse: { id: AgentId; until: number } | null = null;
  let overContent = false, paused = false, destroyed = false;
  let cssW = 0, cssH = 0, simMs = 0, raf = 0, lastTs = 0, acc = 0;
  const handlers = new Map<keyof EngineEvents, Set<AnyHandler>>();

  function emit<E extends keyof EngineEvents>(event: E, ...args: Parameters<EngineEvents[E]>): void {
    for (const h of handlers.get(event) ?? []) (h as unknown as (...a: Parameters<EngineEvents[E]>) => void)(...args);
  }

  function layout(): void {
    const k = typeof scale === 'number' ? scale / 2 : 1;
    const cell = (scene === 'widget' ? 64 : 128) * k;
    const cols = Math.max(1, Math.floor((cssW - 24) / cell));
    const rows = Math.ceil(agents.length / cols);
    const x0 = (cssW - Math.min(agents.length, cols) * cell) / 2;
    const y0 = Math.max(scene === 'widget' ? 8 : 48, (cssH - rows * cell) / 2);
    slots = agents.map((a, i) => ({
      id: a.id,
      x: x0 + ((i % cols) + 0.5) * cell,
      y: y0 + (Math.floor(i / cols) + 0.4) * cell,
      r: cell * 0.2
    }));
  }

  function resize(): void {
    const rect = canvas.getBoundingClientRect();
    cssW = rect.width || canvas.clientWidth || 300;
    cssH = rect.height || canvas.clientHeight || 150;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    layout();
    render();
  }

  function text(s: string, x: number, y: number, size: number, color: string, weight = 600): void {
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.fillText(s, x, y);
  }

  function render(): void {
    if (destroyed) return;
    const g = ctx;
    g.clearRect(0, 0, cssW, cssH);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if (scene === 'office') {
      g.fillStyle = '#2a2230';
      g.fillRect(0, 0, cssW, cssH);
      g.fillStyle = '#30283a';
      for (let y = 0; y < cssH; y += 24) g.fillRect(0, y, cssW, 2);
    } else if (slots.length > 0) {
      const xs = slots.map((s) => s.x);
      const ys = slots.map((s) => s.y);
      const pad = (slots[0]?.r ?? 12) * 2.2;
      g.fillStyle = 'rgba(58, 44, 40, 0.94)';
      g.beginPath();
      g.roundRect(Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + pad * 2, Math.max(...ys) - Math.min(...ys) + pad * 2.2, 10);
      g.fill();
    }
    slots.forEach((s, i) => {
      const a = agents[i];
      if (!a) return;
      const bob = reducedMotion ? 0 : Math.sin(simMs / 380 + i) * (a.status === 'working' ? 3 : 1);
      const y = s.y + bob;
      g.globalAlpha = a.status === 'offline' ? 0.35 : 1;
      if (selected === a.id || hovered === a.id || (pulse && pulse.id === a.id && simMs < pulse.until)) {
        g.strokeStyle = selected === a.id ? '#f2e9dc' : 'rgba(242, 233, 220, 0.5)';
        g.lineWidth = 3;
        g.beginPath();
        g.arc(s.x, y, s.r + 5, 0, Math.PI * 2);
        g.stroke();
      }
      g.fillStyle = STATUS_COLOR[a.status];
      g.beginPath();
      g.arc(s.x, y, s.r, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#1b1820'; // eyes
      g.fillRect(s.x - s.r * 0.4, y - s.r * 0.2, s.r * 0.18, s.r * 0.25);
      g.fillRect(s.x + s.r * 0.22, y - s.r * 0.2, s.r * 0.18, s.r * 0.25);
      if (a.status === 'waiting') {
        const jump = reducedMotion ? 0 : Math.abs(Math.sin(simMs / 200)) * 4;
        text(a.waiting?.certain === false ? '?' : '!', s.x, y - s.r - 12 - jump, s.r * 0.9, STATUS_COLOR.waiting, 800);
      }
      const small = scene === 'widget';
      text(a.displayName, s.x, s.y + s.r + (small ? 9 : 16), small ? 10 : 13, '#f2e9dc');
      if (!small) text(statusLabel(a.status, locale), s.x, s.y + s.r + 33, 11, '#a99fb3', 400);
      g.globalAlpha = 1;
    });
    if (stats) {
      g.textAlign = scene === 'widget' ? 'right' : 'left';
      const line = `● ${stats.working}  ! ${stats.waiting}  ◌ ${stats.idle}`;
      text(line, scene === 'widget' ? cssW - 8 : 16, 18, 12, '#f2e9dc');
    }
  }

  function frame(ts: number): void {
    raf = 0;
    if (paused || destroyed) return;
    acc += lastTs ? ts - lastTs : 0;
    lastTs = ts;
    if (acc >= 1000 / Math.max(1, maxFps)) {
      simMs += Math.min(acc, 250);
      acc = 0;
      render();
    }
    raf = requestAnimationFrame(frame);
  }
  function start(): void {
    if (!raf && !paused && !destroyed) raf = requestAnimationFrame((lastTs = 0, frame));
  }
  function stop(): void {
    cancelAnimationFrame(raf);
    raf = 0;
  }

  function hitAt(e: MouseEvent): AgentId | null {
    const rect = canvas.getBoundingClientRect();
    return slots.find((s) => Math.hypot(s.x - (e.clientX - rect.left), s.y - (e.clientY - rect.top)) <= s.r + 4)?.id ?? null;
  }
  const onMove = (e: PointerEvent): void => {
    const id = hitAt(e);
    if (id !== hovered) {
      hovered = id;
      canvas.style.cursor = id ? 'pointer' : '';
      emit('hover', id);
    }
    if ((id !== null) !== overContent) {
      overContent = id !== null;
      emit('pointerOverContent', overContent);
    }
  };
  const onLeave = (): void => {
    if (hovered !== null) emit('hover', (hovered = null));
    if (overContent) emit('pointerOverContent', (overContent = false));
  };
  const onClick = (e: MouseEvent): void => (emit('select', (selected = hitAt(e))), render());
  const onDblClick = (e: MouseEvent): void => {
    const id = hitAt(e);
    if (id) emit('activate', id);
  };
  const onContextMenu = (e: MouseEvent): void => (e.preventDefault(), emit('contextMenu', hitAt(e), e.clientX, e.clientY));
  const listeners = [
    ['pointermove', onMove],
    ['pointerleave', onLeave],
    ['click', onClick],
    ['dblclick', onDblClick],
    ['contextmenu', onContextMenu]
  ] as [string, EventListener][];
  for (const [type, fn] of listeners) canvas.addEventListener(type, fn);
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => resize()) : null;
  ro?.observe(canvas);

  const engine: OfficeEngine = {
    setAgents: (list) => ((agents = [...list]), layout(), render()),
    setStats: (s) => void (stats = s),
    select: (id) => ((selected = id), render()),
    focus: (id) => void (pulse = { id, until: simMs + 1500 }),
    follow: (id) => void (followed = id),
    setLocale: (l) => ((locale = l), render()),
    setOptions(o) {
      if (o.reducedMotion !== undefined) reducedMotion = o.reducedMotion;
      if (o.maxFps !== undefined) maxFps = o.maxFps;
      if (o.scale !== undefined) scale = o.scale;
      layout();
      render();
    },
    resize,
    setPaused: (p) => ((paused = p) ? stop() : start()),
    on(event, cb) {
      const set = handlers.get(event) ?? new Set<AnyHandler>();
      handlers.set(event, set.add(cb as AnyHandler));
      return () => void set.delete(cb as AnyHandler);
    },
    resetView: () => ((followed = null), render()),
    getScale: () => (typeof scale === 'number' ? scale : 2),
    step: (ms) => ((simMs += ms), render()),
    agentScreenRect(id) {
      const s = slots.find((sl) => sl.id === id);
      return s ? { x: s.x - s.r, y: s.y - s.r, width: s.r * 2, height: s.r * 2 } : null;
    },
    destroy() {
      destroyed = true;
      stop();
      ro?.disconnect();
      for (const [type, fn] of listeners) canvas.removeEventListener(type, fn);
      handlers.clear();
    }
  };
  resize();
  start();
  return engine;
};

function mulberry32(seed: number): () => number {
  let a = Math.imul(seed ^ (seed >>> 16), 0x85ebca6b); // murmur3 fmix: decorrelate similar seeds
  a = Math.imul(a ^ (a >>> 13), 0xc2b2ae35);
  a = (a ^ (a >>> 16)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SKIN = ['#f5d0b0', '#e8b48a', '#c98b5e', '#8d5a3b', '#f0c8a0'];
const HAIR = ['#2b1e1a', '#5a3a26', '#c9853f', '#e8d27a', '#8a3b2b', '#4a4a5a', '#d06a8a'];
const SHIRT = ['#ff9e4a', '#4ad6c4', '#ff5d73', '#ffd23f', '#9b8cff', '#6fbf73', '#5aa0e6', '#e07ad0'];
const avatarCache = new Map<string, string>();

export const renderAvatarDataUrl: RenderAvatar = (seed, opts = {}) => {
  const k = Math.max(1, Math.round(opts.scale ?? 3));
  const key = `${seed}|${opts.kind ?? 'main'}|${k}|${opts.colorHint ?? ''}`;
  const hit = avatarCache.get(key);
  if (hit) return hit;
  const rnd = mulberry32(seed);
  const pick = <T>(arr: T[], i = Math.floor(rnd() * arr.length)): T => arr[i % arr.length] as T;
  const skin = pick(SKIN);
  const hair = pick(HAIR);
  const shirt = opts.colorHint !== undefined ? pick(SHIRT, opts.colorHint) : pick(SHIRT);
  const c = document.createElement('canvas');
  c.width = c.height = 16 * k;
  const g = c.getContext('2d');
  if (!g) return '';
  const px = (x: number, y: number, w: number, h: number, color: string): void => {
    g.fillStyle = color;
    g.fillRect(x * k, y * k, w * k, h * k);
  };
  px(3, 12, 10, 4, shirt);
  px(7, 10, 2, 2, skin);
  px(4, 3, 8, 8, skin);
  px(4, 2, 8, 2, hair);
  if (rnd() > 0.4) {
    px(3, 3, 1, 5, hair);
    px(12, 3, 1, 5, hair);
  }
  px(6, 6, 1, 2, '#1b1820');
  px(9, 6, 1, 2, '#1b1820');
  px(7, 9, 2, 1, '#b85a50');
  if (opts.kind === 'subagent') px(10, 13, 2, 2, '#ffd23f');
  const url = c.toDataURL('image/png');
  avatarCache.set(key, url);
  return url;
};
