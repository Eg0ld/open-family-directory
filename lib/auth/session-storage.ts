/**
 * The browser's record of a session's timing, shared by every tab.
 *
 * Three localStorage keys, none of them secret (timestamps and a reason):
 *   start         when the sign-in began; the absolute limit counts from it
 *   lastActivity  the last activity in ANY tab; the idle limit counts from it
 *   end           written at sign-out, so the other tabs learn why at once
 *                 (the `storage` event fires in every tab but the writer's)
 *
 * Because activity is shared, working in one tab keeps the others alive, and
 * because the record outlives the tab, a browser reopened after the idle
 * limit finds a stale record and signs out before showing anything.
 *
 * localStorage can be missing or throw (private modes, blocked site data).
 * Then the record lives in memory for this tab only, which fails safe: a
 * reload finds no record and asks for a sign-in.
 *
 * No browser globals are touched at import time, so tests/unit can run it.
 */

import type { ClientSessionTimes } from './session-policy.ts';
import { scopedKey } from '../../family.config.ts';

// Scoped by the deployment's appSlug (family.config.ts), e.g. 'ofd.session.start'.
export const SESSION_STORAGE_KEYS = {
  start: scopedKey('session.start'),
  lastActivity: scopedKey('session.lastActivity'),
  end: scopedKey('session.end'),
} as const;

/** Why a session ended, as told to the other tabs. */
export type SessionEndSignal = 'user' | 'idle' | 'absolute' | 'server';

const END_SIGNALS: readonly SessionEndSignal[] = ['user', 'idle', 'absolute', 'server'];

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SessionClock {
  /** A sign-in is starting or has just completed: both limits count from now. */
  begin(nowMs: number): void;
  /** The person did something. */
  markActivity(nowMs: number): void;
  read(): ClientSessionTimes;
  /**
   * Why the session was ended, if a tab has ended it since the last begin.
   * A tab that finds the record gone asks this before deciding it "expired".
   */
  endSignal(): SessionEndSignal | null;
  /** Forget the session and tell the other tabs why it ended. */
  end(reason: SessionEndSignal, nowMs: number): void;
}

function parseTimestamp(raw: string | null | undefined): number | null {
  if (!raw || !/^\d{1,16}$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** The reason carried by an `end` value another tab wrote, or null if it is not one. */
export function parseEndSignal(raw: string | null | undefined): SessionEndSignal | null {
  if (!raw) return null;
  const reason = raw.split(':')[0] as SessionEndSignal;
  return END_SIGNALS.includes(reason) ? reason : null;
}

export function createSessionClock(storage: KeyValueStore | null): SessionClock {
  const memory = new Map<string, string>();

  function get(key: string): string | null {
    try {
      if (storage) return storage.getItem(key);
    } catch {
      // fall through to memory
    }
    return memory.get(key) ?? null;
  }
  function set(key: string, value: string): void {
    memory.set(key, value);
    try {
      storage?.setItem(key, value);
    } catch {
      // memory only
    }
  }
  function remove(key: string): void {
    memory.delete(key);
    try {
      storage?.removeItem(key);
    } catch {
      // memory only
    }
  }

  return {
    begin(nowMs) {
      remove(SESSION_STORAGE_KEYS.end);
      set(SESSION_STORAGE_KEYS.start, String(nowMs));
      set(SESSION_STORAGE_KEYS.lastActivity, String(nowMs));
    },
    markActivity(nowMs) {
      set(SESSION_STORAGE_KEYS.lastActivity, String(nowMs));
    },
    read() {
      return {
        start: parseTimestamp(get(SESSION_STORAGE_KEYS.start)),
        lastActivity: parseTimestamp(get(SESSION_STORAGE_KEYS.lastActivity)),
      };
    },
    endSignal() {
      return parseEndSignal(get(SESSION_STORAGE_KEYS.end));
    },
    end(reason, nowMs) {
      remove(SESSION_STORAGE_KEYS.start);
      remove(SESSION_STORAGE_KEYS.lastActivity);
      // The timestamp makes each value new, so the storage event always fires.
      set(SESSION_STORAGE_KEYS.end, `${reason}:${nowMs}`);
    },
  };
}

/** window.localStorage if it exists and works, else null. */
export function browserStorage(): KeyValueStore | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const probe = scopedKey('session.probe');
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    return null;
  }
}
