import { array, number, safeParse } from 'valibot';
import type { KeyValueStore } from '../shared/storage';

export const LOOP_GUARD_LIMIT = 10;
export const LOOP_GUARD_WINDOW_MS = 60_000;

const ATTEMPTS_SCHEMA = array(number());

export interface LoopGuard {
  /** Record an attempt and say whether it may go ahead. */
  allow: (tabId: number, ruleId: string, now: number) => Promise<boolean>;
}

/**
 * A rule that reloads or navigates can match again on the page it lands on.
 * Allow a burst, then refuse. Refused attempts count too, so a rule stays
 * blocked until it has been quiet for a full window.
 *
 * State lives in session storage because the service worker is short-lived.
 */
export function createLoopGuard(store: KeyValueStore): LoopGuard {
  return {
    allow: async (tabId, ruleId, now) => {
      const key = `loop-guard:${tabId}:${ruleId}`;
      const stored = await store.get([key]);
      const parsed = safeParse(ATTEMPTS_SCHEMA, stored[key]);
      const recent = (parsed.success ? parsed.output : []).filter(
        (at) => now - at < LOOP_GUARD_WINDOW_MS,
      );

      await store.set({ [key]: [...recent, now].slice(-LOOP_GUARD_LIMIT - 1) });

      return recent.length < LOOP_GUARD_LIMIT;
    },
  };
}
