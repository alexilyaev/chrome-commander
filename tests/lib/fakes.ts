import { parse } from 'valibot';
import {
  RULE_SCHEMA,
  type Rule,
  type RuleInput,
} from '../../src/shared/rule-schema';
import type { KeyValueStore } from '../../src/shared/storage';

/** An in-memory stand-in for a `chrome.storage` area. */
export function createMemoryStore(
  initial: Record<string, unknown> = {},
): KeyValueStore & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>(Object.entries(initial));

  return {
    data,
    get: (keys) =>
      Promise.resolve(
        Object.fromEntries(
          keys
            .filter((key) => data.has(key))
            .map((key) => [key, data.get(key)]),
        ),
      ),
    set: (items) => {
      for (const [key, value] of Object.entries(items)) {
        // Storage keeps a copy, never the caller's object.
        data.set(key, structuredClone(value));
      }

      return Promise.resolve();
    },
  };
}

export interface FakeClock {
  now: () => number;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  sleep: (ms: number) => Promise<void>;
  /** Move time forward, running due timers in order and letting promises settle. */
  advance: (ms: number) => Promise<void>;
}

export function createFakeClock(): FakeClock {
  const timers = new Map<number, { at: number; callback: () => void }>();
  let now = 0;
  let nextId = 1;

  const setTimer = (callback: () => void, ms: number): number => {
    const id = nextId;

    nextId += 1;
    timers.set(id, { at: now + ms, callback });

    return id;
  };

  const nextDue = (deadline: number): number | undefined => {
    let due: number | undefined;

    for (const [id, timer] of timers) {
      const earliest = due === undefined ? undefined : timers.get(due);

      if (timer.at <= deadline && (!earliest || timer.at < earliest.at)) {
        due = id;
      }
    }

    return due;
  };

  return {
    now: () => now,
    setTimer,
    clearTimer: (handle) => {
      if (typeof handle === 'number') {
        timers.delete(handle);
      }
    },
    sleep: (ms) =>
      new Promise((resolve) => {
        setTimer(resolve, ms);
      }),
    advance: async (ms) => {
      const deadline = now + ms;

      await Bun.sleep(0);

      for (
        let id = nextDue(deadline);
        id !== undefined;
        id = nextDue(deadline)
      ) {
        const timer = timers.get(id);

        timers.delete(id);

        if (timer) {
          now = timer.at;
          timer.callback();
          await Bun.sleep(0);
        }
      }

      now = deadline;
    },
  };
}

/** A valid rule with the given fields changed. */
export function makeRule(overrides: Partial<RuleInput> = {}): Rule {
  return parse(RULE_SCHEMA, {
    id: 'rule-1',
    name: 'Test rule',
    enabled: true,
    urlPattern: 'https://example.com/*',
    conditions: [{ kind: 'text', text: 'done' }],
    actions: [{ kind: 'close-tab' }],
    ...overrides,
  });
}
