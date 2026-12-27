import { describe, expect, test } from 'bun:test';
import { createActivityLog } from '../src/background/activity-log';
import {
  createLoopGuard,
  LOOP_GUARD_LIMIT,
  LOOP_GUARD_WINDOW_MS,
} from '../src/background/loop-guard';
import {
  handleRunLog,
  handleTabAction,
  type HandlerDeps,
  type Sender,
} from '../src/background/tab-actions';
import type { CloseCountdownMessage } from '../src/shared/messages';
import type { Rule } from '../src/shared/rule-schema';
import {
  type ActivityEntry,
  ACTIVITY_KEY,
  loadActivity,
  MAX_ACTIVITY_ENTRIES,
  pageAddress,
  RULES_KEY,
  type RunStep,
  SETTINGS_KEY,
} from '../src/shared/storage';
import { createMemoryStore, makeRule } from './lib/fakes';
import type { RunStart } from '../src/background/activity-log';

const SENDER: Sender = {
  tabId: 7,
  frameId: 0,
  url: 'https://example.com/page',
  documentUrl: 'https://example.com/page',
};

interface Harness {
  deps: HandlerDeps;
  calls: string[];
  slept: number[];
  countdowns: { tabId: number; message: CloseCountdownMessage }[];
  activity: () => Promise<ActivityEntry[]>;
  setNow: (now: number) => void;
}

function setup(rules: Rule[], enabled = true): Harness {
  const calls: string[] = [];
  const slept: number[] = [];
  const countdowns: Harness['countdowns'] = [];
  const logStore = createMemoryStore();
  let now = 1000;

  return {
    calls,
    slept,
    countdowns,
    activity: () => loadActivity(logStore),
    setNow: (next) => {
      now = next;
    },
    deps: {
      store: createMemoryStore({
        [RULES_KEY]: rules,
        [SETTINGS_KEY]: { enabled },
      }),
      tabs: {
        remove: async (tabId) => {
          calls.push(`remove ${tabId}`);
        },
        reload: async (tabId) => {
          calls.push(`reload ${tabId}`);
        },
        update: async (tabId, { url }) => {
          calls.push(`update ${tabId} ${url}`);
        },
      },
      guard: createLoopGuard(createMemoryStore()),
      now: () => now,
      sleep: async (ms) => {
        slept.push(ms);
        now += ms;
      },
      record: createActivityLog(logStore).record,
      onCloseCountdown: (tabId, message) => {
        countdowns.push({ tabId, message });
      },
    },
  };
}

let runs = 0;

/** Each call is a new run, as each firing of a rule is. */
function tabAction(actionIndex = 0, ruleId = 'rule-1') {
  runs += 1;

  return {
    type: 'tab-action' as const,
    ruleId,
    runId: `run-${runs}`,
    actionIndex,
  };
}

function step(at: number, status: RunStep['status'], text: string): RunStep {
  return { at, status, text };
}

describe('handleTabAction', () => {
  test('closes the sender tab after the default 3 s countdown and logs it', async () => {
    const { deps, calls, slept, countdowns, activity } = setup([makeRule()]);
    const message = tabAction();

    expect(await handleTabAction(deps, message, SENDER)).toEqual({
      ok: true,
      error: '',
    });
    expect(slept).toEqual([3000]);
    expect(calls).toEqual(['remove 7']);
    expect(countdowns).toEqual([
      {
        tabId: 7,
        message: {
          type: 'close-countdown',
          id: message.runId,
          ruleId: 'rule-1',
          closeAt: 4000,
        },
      },
      {
        tabId: 7,
        message: {
          type: 'close-countdown',
          id: message.runId,
          ruleId: 'rule-1',
          closeAt: null,
        },
      },
    ]);
    expect(await activity()).toEqual([
      {
        at: 1000,
        ruleId: 'rule-1',
        ruleName: 'Test rule',
        url: 'https://example.com/page',
        outcome: 'fired',
        detail: '',
        runId: message.runId,
        steps: [
          step(1000, 'info', 'countdown 3 s'),
          step(4000, 'ok', 'close the tab'),
        ],
      },
    ]);
  });

  test('runs the waits that lead to a tab action, then the action', async () => {
    const rule = makeRule({
      actions: [
        { kind: 'click', selector: '#confirm' },
        { kind: 'wait', ms: 500 },
        { kind: 'wait', ms: 250 },
        { kind: 'close-tab', showCountdown: false },
      ],
    });
    const { deps, calls, slept, countdowns, activity } = setup([rule]);

    // The click has already sent the tab to a page the rule does not target.
    const result = await handleTabAction(deps, tabAction(1), {
      ...SENDER,
      url: 'https://elsewhere.test/next',
    });

    expect(result.ok).toBe(true);
    expect(slept).toEqual([500, 250]);
    expect(countdowns).toEqual([]);
    expect(calls).toEqual(['remove 7']);
    expect((await activity())[0]).toMatchObject({
      url: 'https://example.com/page',
      outcome: 'fired',
      steps: [
        step(1000, 'info', 'wait 500 ms'),
        step(1500, 'info', 'wait 250 ms'),
        step(1750, 'ok', 'close the tab'),
      ],
    });
  });

  test('runs preceding waits before starting the independent close countdown', async () => {
    const rule = makeRule({
      actions: [
        { kind: 'wait', ms: 1000 },
        { kind: 'close-tab', showCountdown: true, countdownSeconds: 5 },
      ],
    });
    const { deps, calls, slept, countdowns, activity } = setup([rule]);
    const message = tabAction();

    expect((await handleTabAction(deps, message, SENDER)).ok).toBe(true);
    expect(slept).toEqual([1000, 5000]);
    expect(calls).toEqual(['remove 7']);
    // Countdown starts at t = 2000 (after the 1000 ms wait), not at t = 1000.
    expect(countdowns).toEqual([
      {
        tabId: 7,
        message: {
          type: 'close-countdown',
          id: message.runId,
          ruleId: 'rule-1',
          closeAt: 7000,
        },
      },
      {
        tabId: 7,
        message: {
          type: 'close-countdown',
          id: message.runId,
          ruleId: 'rule-1',
          closeAt: null,
        },
      },
    ]);
    expect((await activity())[0]).toMatchObject({
      outcome: 'fired',
      steps: [
        step(1000, 'info', 'wait 1000 ms'),
        step(2000, 'info', 'countdown 5 s'),
        step(7000, 'ok', 'close the tab'),
      ],
    });
  });

  test('does not act if the rule is switched off during the wait or countdown', async () => {
    const duringWait = makeRule({
      actions: [{ kind: 'wait', ms: 500 }, { kind: 'close-tab' }],
    });
    const waitHarness = setup([duringWait]);

    waitHarness.deps.sleep = async () => {
      await waitHarness.deps.store.set({
        [RULES_KEY]: [{ ...duringWait, enabled: false }],
      });
    };

    expect(
      (await handleTabAction(waitHarness.deps, tabAction(), SENDER)).ok,
    ).toBe(false);
    expect(waitHarness.calls).toEqual([]);
    expect(waitHarness.countdowns).toEqual([]);
    expect((await waitHarness.activity())[0]).toMatchObject({
      outcome: 'failed',
      detail: 'The rule no longer exists or is turned off',
    });

    const duringCountdown = makeRule({
      actions: [
        { kind: 'close-tab', showCountdown: true, countdownSeconds: 4 },
      ],
    });
    const cdHarness = setup([duringCountdown]);

    cdHarness.deps.sleep = async () => {
      await cdHarness.deps.store.set({
        [RULES_KEY]: [{ ...duringCountdown, enabled: false }],
      });
    };

    const cdMessage = tabAction();

    expect((await handleTabAction(cdHarness.deps, cdMessage, SENDER)).ok).toBe(
      false,
    );
    expect(cdHarness.calls).toEqual([]);
    expect(cdHarness.countdowns).toEqual([
      {
        tabId: 7,
        message: {
          type: 'close-countdown',
          id: cdMessage.runId,
          ruleId: 'rule-1',
          closeAt: 5000,
        },
      },
      {
        tabId: 7,
        message: {
          type: 'close-countdown',
          id: cdMessage.runId,
          ruleId: 'rule-1',
          closeAt: null,
        },
      },
    ]);
    expect((await cdHarness.activity())[0]).toMatchObject({
      outcome: 'failed',
      detail: 'The rule no longer exists or is turned off',
    });
  });

  test('takes the navigation target from the saved rule', async () => {
    const rule = makeRule({
      actions: [{ kind: 'navigate', url: 'https://example.com/next' }],
    });
    const { deps, calls } = setup([rule]);

    await handleTabAction(deps, tabAction(), SENDER);

    expect(calls).toEqual(['update 7 https://example.com/next']);
  });

  test.each<[string, Rule[], boolean, Sender, number]>([
    ['the rule is unknown', [], true, SENDER, 0],
    ['the rule is off', [makeRule({ enabled: false })], true, SENDER, 0],
    ['automation is off', [makeRule()], false, SENDER, 0],
    [
      'the page is outside the URL pattern',
      [makeRule()],
      true,
      {
        ...SENDER,
        url: 'https://evil.test/',
        documentUrl: 'https://evil.test/',
      },
      0,
    ],
    [
      'the message comes from a sub-frame',
      [makeRule()],
      true,
      { ...SENDER, frameId: 3 },
      0,
    ],
    [
      'the message has no tab',
      [makeRule()],
      true,
      { ...SENDER, tabId: undefined },
      0,
    ],
    ['the position holds no action', [makeRule()], true, SENDER, 5],
    [
      'the position holds a page action',
      [makeRule({ actions: [{ kind: 'click', selector: 'a' }] })],
      true,
      SENDER,
      0,
    ],
  ])('refuses when %s', async (_label, rules, enabled, sender, actionIndex) => {
    const { deps, calls, slept } = setup(rules, enabled);
    const result = await handleTabAction(deps, tabAction(actionIndex), sender);

    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
    expect(slept).toEqual([]);
  });

  test('a turned-away request is added to its run, but starts no entry', async () => {
    const { deps, activity } = setup([makeRule()]);
    const elsewhere = {
      ...SENDER,
      url: 'https://evil.test/',
      documentUrl: 'https://evil.test/',
    };
    const message = tabAction();

    await handleTabAction(deps, message, elsewhere);
    expect(await activity()).toEqual([]);

    await handleRunLog(
      deps,
      {
        type: 'run-log',
        ruleId: 'rule-1',
        runId: message.runId,
        steps: [step(900, 'info', 'Conditions met')],
      },
      SENDER,
    );
    await handleTabAction(deps, message, elsewhere);

    expect((await activity())[0]).toMatchObject({
      outcome: 'failed',
      detail: 'The rule does not target this page',
      steps: [
        step(900, 'info', 'Conditions met'),
        step(1000, 'failed', 'The rule does not target this page'),
      ],
    });
  });

  test('stops a rule that keeps reloading its own tab', async () => {
    const { deps, calls, activity } = setup([
      makeRule({ actions: [{ kind: 'reload' }] }),
    ]);

    for (let attempt = 0; attempt < LOOP_GUARD_LIMIT + 3; attempt += 1) {
      await handleTabAction(deps, tabAction(), SENDER);
    }

    expect(calls).toHaveLength(LOOP_GUARD_LIMIT);
    expect(
      (await activity()).filter((entry) => entry.outcome === 'blocked'),
    ).toHaveLength(3);
  });

  test('closing a tab is never rate-limited', async () => {
    const { deps, calls } = setup([makeRule()]);

    for (let attempt = 0; attempt < LOOP_GUARD_LIMIT + 3; attempt += 1) {
      await handleTabAction(deps, tabAction(), SENDER);
    }

    expect(calls).toHaveLength(LOOP_GUARD_LIMIT + 3);
  });

  test('logs a browser failure', async () => {
    const { deps, activity } = setup([makeRule()]);

    deps.tabs.remove = async () => {
      throw new Error('No tab with id 7');
    };

    const result = await handleTabAction(deps, tabAction(), SENDER);

    const [entry] = await activity();

    expect(result.ok).toBe(false);
    expect(entry?.outcome).toBe('failed');
    expect(entry?.detail).toContain('No tab with id 7');
  });

  test('closes immediately without a countdown when showCountdown is false', async () => {
    const { deps, calls, slept, countdowns } = setup([
      makeRule({
        actions: [
          { kind: 'close-tab', showCountdown: false, countdownSeconds: 5 },
        ],
      }),
    ]);

    expect((await handleTabAction(deps, tabAction(), SENDER)).ok).toBe(true);
    expect(calls).toEqual(['remove 7']);
    expect(slept).toEqual([]);
    expect(countdowns).toEqual([]);
  });
});

describe('handleRunLog', () => {
  function runLog(
    steps: RunStep[],
    outcome?: 'fired' | 'failed',
  ): Parameters<typeof handleRunLog>[1] {
    return {
      type: 'run-log',
      ruleId: 'rule-1',
      runId: 'run-a',
      steps,
      outcome,
    };
  }

  test('builds one entry from the steps of a run', async () => {
    const { deps, activity } = setup([makeRule()]);

    await handleRunLog(
      deps,
      runLog([step(10, 'info', 'Conditions met')]),
      SENDER,
    );

    expect(await activity()).toEqual([
      {
        at: 1000,
        ruleId: 'rule-1',
        ruleName: 'Test rule',
        url: 'https://example.com/page',
        outcome: 'unfinished',
        detail: '',
        runId: 'run-a',
        steps: [step(10, 'info', 'Conditions met')],
      },
    ]);

    await handleRunLog(deps, runLog([step(20, 'ok', 'click a')]), SENDER);
    await handleRunLog(
      deps,
      runLog([step(30, 'failed', 'click b: No element matches b')], 'failed'),
      SENDER,
    );

    const entries = await activity();

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      outcome: 'failed',
      detail: 'click b: No element matches b',
      steps: [
        step(10, 'info', 'Conditions met'),
        step(20, 'ok', 'click a'),
        step(30, 'failed', 'click b: No element matches b'),
      ],
    });
  });

  test('keeps a step that arrives after the page has moved on', async () => {
    const { deps, activity } = setup([makeRule()]);
    const moved = {
      ...SENDER,
      url: 'https://other.test/',
      documentUrl: 'https://other.test/',
    };

    await handleRunLog(
      deps,
      runLog([step(10, 'info', 'Conditions met')]),
      SENDER,
    );
    await handleRunLog(
      deps,
      runLog([step(20, 'info', 'Page unloaded')]),
      moved,
    );

    expect((await activity())[0]?.steps).toHaveLength(2);
  });

  test('puts steps that arrive out of order back in order', async () => {
    const { deps, activity } = setup([makeRule()]);

    await handleRunLog(deps, runLog([step(20, 'ok', 'second')]), SENDER);
    await handleRunLog(deps, runLog([step(10, 'info', 'first')]), SENDER);

    expect((await activity())[0]?.steps.map((entry) => entry.text)).toEqual([
      'first',
      'second',
    ]);
  });

  test('starts no entry for a rule that does not target the page', async () => {
    const { deps, activity } = setup([makeRule()]);

    await handleRunLog(deps, runLog([step(10, 'info', 'Conditions met')]), {
      ...SENDER,
      url: 'https://other.test/',
      documentUrl: 'https://other.test/',
    });

    expect(await activity()).toEqual([]);
  });
});

describe('loop guard', () => {
  test('lets a quiet rule through again after the window', async () => {
    const guard = createLoopGuard(createMemoryStore());

    for (let attempt = 0; attempt < LOOP_GUARD_LIMIT; attempt += 1) {
      expect(await guard.allow(1, 'r', attempt)).toBe(true);
    }

    // Refused attempts count too, so a rule that keeps trying stays blocked
    // well past the window that its first attempts fell in.
    let last = 0;

    for (let at = 1000; at <= 3 * LOOP_GUARD_WINDOW_MS; at += 1000) {
      expect(await guard.allow(1, 'r', at)).toBe(false);
      last = at;
    }

    expect(await guard.allow(1, 'r', last + LOOP_GUARD_WINDOW_MS)).toBe(true);
  });

  test('counts each tab and rule separately', async () => {
    const guard = createLoopGuard(createMemoryStore());

    for (let attempt = 0; attempt <= LOOP_GUARD_LIMIT; attempt += 1) {
      await guard.allow(1, 'r', attempt);
    }

    expect(await guard.allow(1, 'r', 50)).toBe(false);
    expect(await guard.allow(2, 'r', 50)).toBe(true);
    expect(await guard.allow(1, 'other', 50)).toBe(true);
  });
});

describe('activity log', () => {
  function start(at: number): RunStart {
    return { at, ruleId: 'r', ruleName: 'R', url: 'https://example.com/' };
  }

  test('keeps the newest entries first and drops the oldest', async () => {
    const store = createMemoryStore();
    const log = createActivityLog(store);

    await Promise.all(
      Array.from({ length: MAX_ACTIVITY_ENTRIES + 10 }, (_unused, at) =>
        log.record(`run-${at}`, { steps: [], outcome: 'fired' }, start(at)),
      ),
    );

    const entries = await loadActivity(store);

    expect(entries).toHaveLength(MAX_ACTIVITY_ENTRIES);
    expect(entries[0]?.at).toBe(MAX_ACTIVITY_ENTRIES + 9);
    expect(entries.at(-1)?.at).toBe(10);
  });

  test('keeps the page address without its query string or fragment', async () => {
    const store = createMemoryStore();
    const log = createActivityLog(store);

    await log.record(
      'run-1',
      { steps: [] },
      {
        ...start(1),
        url: 'https://user:pw@example.com/cb.openid?code=secret&state=x#frag',
      },
    );

    expect((await loadActivity(store))[0]?.url).toBe(
      'https://example.com/cb.openid',
    );
    expect(pageAddress('about:blank?x=1#y')).toBe('about:blank');
    expect(pageAddress('')).toBe('');
  });

  test('rewriting strips the query strings an older version saved', async () => {
    const store = createMemoryStore();
    const log = createActivityLog(store);
    const old = {
      ...start(1),
      outcome: 'fired',
      detail: '',
      url: 'https://example.com/a?code=secret',
    };

    await store.set({ [ACTIVITY_KEY]: [old] });
    await log.rewrite();

    expect((await store.get([ACTIVITY_KEY]))[ACTIVITY_KEY]).toEqual([
      { ...old, url: 'https://example.com/a', runId: '', steps: [] },
    ]);
  });
});
