/**
 * Tiny optional WebAudio synth: soft key clicks while agents type (rate-limited), a chime when an
 * agent finishes, a ping when one needs the user. Never throws (no AudioContext, autoplay policy,
 * suspended context …) — every call is best-effort.
 */
type AudioCtor = new () => AudioContext;

function audioCtor(): AudioCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

export class SoundFx {
  private ctx: AudioContext | null = null;
  private failed = false;
  private nextClickAt = 0;
  private lastChimeAt = 0;
  private lastPingAt = 0;

  constructor(public enabled: boolean) {}

  private ac(): AudioContext | null {
    if (!this.enabled || this.failed) return null;
    try {
      if (!this.ctx) {
        const C = audioCtor();
        if (!C) {
          this.failed = true;
          return null;
        }
        this.ctx = new C();
      }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => undefined);
      return this.ctx.state === 'running' ? this.ctx : null;
    } catch {
      this.failed = true;
      return null;
    }
  }

  private tone(freq: number, dur: number, type: OscillatorType, gain: number, delay = 0): void {
    const ctx = this.ac();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime + delay;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(t0);
      o.stop(t0 + dur + 0.02);
    } catch {
      /* ignore */
    }
  }

  /** call every frame with whether anyone is typing; clicks are rate-limited */
  typing(active: boolean, nowMs: number): void {
    if (!active || !this.enabled || nowMs < this.nextClickAt) return;
    this.nextClickAt = nowMs + 90 + Math.random() * 220;
    this.tone(1400 + Math.random() * 900, 0.025, 'square', 0.012);
  }

  chime(nowMs: number): void {
    if (nowMs - this.lastChimeAt < 600) return;
    this.lastChimeAt = nowMs;
    this.tone(1318.5, 0.35, 'sine', 0.05);
    this.tone(1975.5, 0.5, 'sine', 0.04, 0.12);
  }

  ping(nowMs: number): void {
    if (nowMs - this.lastPingAt < 600) return;
    this.lastPingAt = nowMs;
    this.tone(880, 0.18, 'triangle', 0.06);
    this.tone(1174.7, 0.22, 'triangle', 0.05, 0.1);
  }

  destroy(): void {
    try {
      void this.ctx?.close().catch(() => undefined);
    } catch {
      /* ignore */
    }
    this.ctx = null;
  }
}
