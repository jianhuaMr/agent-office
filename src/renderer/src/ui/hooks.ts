/** Small React hooks shared by the UI. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { makeT, type TFunction } from '../i18n';
import type { StaffInfo } from '@shared/staff';
import type { AgentSnapshot } from '@shared/types';
import { staffOfAgent } from '../store/staff';
import { useOffice } from '../store/store';

/** `t` bound to the current UI locale (stable per locale). */
export function useT(): TFunction {
  const locale = useOffice((s) => s.locale);
  return useMemo(() => makeT(locale), [locale]);
}

/* ---------- shared ticking clocks (one interval per period, however many subscribers) ---------- */

interface Clock {
  now: number;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
}
const clocks = new Map<number, Clock>();

function clockFor(period: number): Clock {
  let c = clocks.get(period);
  if (!c) {
    c = { now: Date.now(), listeners: new Set(), timer: null };
    clocks.set(period, c);
  }
  return c;
}

/** Current time, re-rendering every `period` ms (shared timer). */
export function useNow(period = 1000): number {
  const clock = clockFor(period);
  const subscribe = useCallback(
    (cb: () => void) => {
      clock.listeners.add(cb);
      if (!clock.timer) {
        clock.now = Date.now();
        clock.timer = setInterval(() => {
          clock.now = Date.now();
          for (const l of clock.listeners) l();
        }, period);
      }
      return () => {
        clock.listeners.delete(cb);
        if (clock.listeners.size === 0 && clock.timer) {
          clearInterval(clock.timer);
          clock.timer = null;
        }
      };
    },
    [clock, period]
  );
  return useSyncExternalStore(subscribe, () => clock.now);
}

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      const mql = window.matchMedia(query);
      mql.addEventListener('change', cb);
      return () => mql.removeEventListener('change', cb);
    },
    [query]
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}

/** Ref that always holds the latest value (for stable callbacks). */
export function useLatest<T>(value: T): { readonly current: T } {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

/** Debounced callback; pending calls are flushed on unmount so edits are never lost. */
export function useDebouncedCallback<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  const latest = useLatest(fn);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingArgs = useRef<A | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (pendingArgs.current) latest.current(...pendingArgs.current);
    },
    [latest]
  );
  return useCallback(
    (...args: A) => {
      pendingArgs.current = args;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        const a = pendingArgs.current;
        pendingArgs.current = null;
        if (a) latest.current(...a);
      }, ms);
    },
    [latest, ms]
  );
}

/** Text input state that follows an external value unless the user is editing it. */
export function useDraft(value: string): [string, (v: string) => void, () => void] {
  const [draft, setDraft] = useState(value);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) setDraft(value);
  }, [value, dirty]);
  const update = useCallback((v: string) => {
    setDraft(v);
    setDirty(true);
  }, []);
  const reset = useCallback(() => setDirty(false), []);
  return [draft, update, reset];
}

/** True when keyboard events come from a text field (shortcuts must be ignored). */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'submit', 'range', 'color'].includes(type);
  }
  return false;
}

/** (WP12) The person an agent is (staff directory), if known. */
export function useStaffOf(a: Pick<AgentSnapshot, 'id' | 'staffId'> | undefined): StaffInfo | undefined {
  const id = a?.id;
  const staffId = a?.staffId;
  return useOffice((s) => (id ? staffOfAgent(s.staff, { id, staffId }) : undefined));
}
