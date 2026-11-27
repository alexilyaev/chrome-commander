import { describe, expect, test } from 'bun:test';
import { createEngine, type Engine } from '../src/content/engine';
import { ACTION_OK } from '../src/shared/messages';
import {
  EVERY_MATCH_COOLDOWN_MS,
  type LoadMoment,
  MAX_RUNS_PER_PAGE,
  type Rule,
  type RuleInput,
} from '../src/shared/rule-schema';
import { registerDom, setBody } from './lib/dom';
import { createFakeClock, type FakeClock, makeRule } from './lib/fakes';

registerDom();

interface Harness {
  engine: Engine;
  clock: FakeClock;
  tabActions: { ruleId: string; actionIndex: number }[];
  /** Runs the page itself brought to an end, and how. */
  reports: { ruleId: string; outcome: string; detail: string }[];
  /** Every step logged, with the run it belongs to. */
  steps: { runId: string; status: string; text: string }[];
  setUrl: (url: string) => void;
  setReadyState: (readyState: DocumentReadyState) => void;
}

function setup(rules: Rule[], html = '', enabled = true): Harness {
  setBody(html);

  const clock = createFakeClock();
  const tabActions: Harness['tabActions'] = [];
  const reports: Harness['reports'] = [];
  const steps: Harness['steps'] = [];
  let runs = 0;
  let url = 'https://example.com/page';
  let readyState: DocumentReadyState = 'complete';
  const engine = createEngine({
    doc: document,
    getUrl: () => url,
    getReadyState: () => readyState,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    sleep: clock.sleep,
    createRunId: () => {
      runs += 1;

      return `run-${runs}`;
    },
    runTabAction: async (ruleId, _runId, actionIndex) => {
      tabActions.push({ ruleId, actionIndex });

      return ACTION_OK;
    },
    log: (ruleId, runId, logged, ending) => {
      steps.push(
        ...logged.map(({ status, text }) => ({ runId, status, text })),
      );

      if (ending !== undefined) {
        reports.push({
          ruleId,
          outcome: ending,
          detail:
            logged.findLast((step) => step.status === 'failed')?.text ?? '',
        });
      }
    },
  });

  engine.update({ enabled, rules });

  return {
    engine,
    clock,
    tabActions,
    reports,
    steps,
    setUrl: (next) => {
      url = next;
    },
    setReadyState: (next) => {
      readyState = next;
    },
  };
}

describe('matching', () => {
  test('closes the tab when the page matches', async () => {
    const { engine, clock, tabActions, reports } = setup(
      [makeRule()],
      '<p>All done</p>',
    );

    engine.evaluate();
    await clock.advance(0);

    expect(tabActions).toEqual([{ ruleId: 'rule-1', actionIndex: 0 }]);
    // The service worker logs tab actions, so the page reports nothing.
    expect(reports).toEqual([]);
  });

  test('does nothing while the page does not match', async () => {
    const { engine, clock, tabActions } = setup([makeRule()], '<p>Working</p>');

    engine.evaluate();
    await clock.advance(1000);
    expect(tabActions).toEqual([]);

    setBody('<p>Done</p>');
    engine.evaluate();
    await clock.advance(0);
    expect(tabActions).toHaveLength(1);
  });

  test('ignores pages the URL pattern does not cover', async () => {
    const { engine, clock, tabActions, setUrl } = setup(
      [makeRule()],
      '<p>done</p>',
    );

    setUrl('https://other.test/page');
    engine.evaluate();
    await clock.advance(1000);

    expect(tabActions).toEqual([]);
    expect(engine.isWatching()).toBe(false);
  });

  test('a rule with no conditions runs on the URL alone', async () => {
    const { engine, clock, tabActions } = setup([makeRule({ conditions: [] })]);

    engine.evaluate();
    await clock.advance(0);

    expect(tabActions).toHaveLength(1);
  });

  test.each([
    ['the rule is off', [makeRule({ enabled: false })], true],
    ['automation is off', [makeRule()], false],
  ])('does nothing when %s', async (_label, rules, enabled) => {
    const { engine, clock, tabActions } = setup(rules, '<p>done</p>', enabled);

    engine.evaluate();
    await clock.advance(1000);

    expect(tabActions).toEqual([]);
    expect(engine.isWatching()).toBe(false);
  });
});

describe('delay', () => {
  test('waits before running', async () => {
    const { engine, clock, tabActions } = setup(
      [makeRule({ delayMs: 1500 })],
      '<p>done</p>',
    );

    engine.evaluate();
    await clock.advance(1499);
    expect(tabActions).toEqual([]);

    await clock.advance(1);
    expect(tabActions).toHaveLength(1);
  });

  test('a match that goes away during the delay does not run', async () => {
    const { engine, clock, tabActions } = setup(
      [makeRule({ delayMs: 1500 })],
      '<p>done</p>',
    );

    engine.evaluate();
    await clock.advance(500);
    setBody('<p>Working again</p>');
    engine.evaluate();
    await clock.advance(5000);

    expect(tabActions).toEqual([]);
  });

  test('the page is re-checked when the delay ends, even without a mutation', async () => {
    const { engine, clock, tabActions } = setup(
      [makeRule({ delayMs: 1500 })],
      '<p>done</p>',
    );

    engine.evaluate();
    setBody('<p>Working again</p>');
    await clock.advance(5000);
    expect(tabActions).toEqual([]);

    // The next match starts the delay over.
    setBody('<p>done</p>');
    engine.evaluate();
    await clock.advance(1500);
    expect(tabActions).toHaveLength(1);
  });
});

describe('run mode', () => {
  const click = makeRule({
    conditions: [{ kind: 'selector', selector: '#banner', negate: false }],
    actions: [{ kind: 'click', selector: '#banner' }],
  });

  async function toggleBanner(harness: Harness, times: number): Promise<void> {
    for (let index = 0; index < times; index += 1) {
      setBody('');
      harness.engine.evaluate();
      setBody('<div id="banner"></div>');
      harness.engine.evaluate();
      await harness.clock.advance(EVERY_MATCH_COOLDOWN_MS);
    }
  }

  test('once: a second match on the same page does not run again', async () => {
    const harness = setup([click], '<div id="banner"></div>');

    harness.engine.evaluate();
    await harness.clock.advance(0);
    await toggleBanner(harness, 3);

    expect(harness.reports).toHaveLength(1);
  });

  test('once: a new URL counts as a new page', async () => {
    const harness = setup([click], '<div id="banner"></div>');

    harness.engine.evaluate();
    await harness.clock.advance(0);
    harness.setUrl('https://example.com/next');
    harness.engine.evaluate();
    await harness.clock.advance(0);

    expect(harness.reports).toHaveLength(2);
  });

  test('every-match: runs each time the conditions become true again', async () => {
    const harness = setup(
      [{ ...click, runMode: 'every-match' }],
      '<div id="banner"></div>',
    );

    harness.engine.evaluate();
    await harness.clock.advance(0);
    await toggleBanner(harness, 3);

    expect(harness.reports).toHaveLength(4);
  });

  test('every-match: staying matched is not a new match', async () => {
    const harness = setup(
      [{ ...click, runMode: 'every-match' }],
      '<div id="banner"></div>',
    );

    for (let index = 0; index < 5; index += 1) {
      harness.engine.evaluate();
      await harness.clock.advance(EVERY_MATCH_COOLDOWN_MS);
    }

    expect(harness.reports).toHaveLength(1);
  });

  test('every-match: stops a rule that keeps re-triggering', async () => {
    const harness = setup(
      [{ ...click, runMode: 'every-match' }],
      '<div id="banner"></div>',
    );

    harness.engine.evaluate();
    await harness.clock.advance(0);
    await toggleBanner(harness, MAX_RUNS_PER_PAGE + 5);

    const fired = harness.reports.filter(
      (report) => report.outcome === 'fired',
    );
    const failed = harness.reports.filter(
      (report) => report.outcome === 'failed',
    );

    expect(fired).toHaveLength(MAX_RUNS_PER_PAGE);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.detail).toContain(`${MAX_RUNS_PER_PAGE} runs`);
  });
});

describe('actions', () => {
  test('run in order and report once', async () => {
    const rule = makeRule({
      actions: [
        { kind: 'fill', selector: 'input', value: 'hi' },
        { kind: 'wait', ms: 300 },
        { kind: 'remove', selector: '.ad' },
      ],
    });
    const { engine, clock, reports } = setup(
      [rule],
      '<p>done</p><input /><div class="ad"></div>',
    );

    engine.evaluate();
    await clock.advance(299);
    expect(document.querySelector('input')?.value).toBe('hi');
    expect(document.querySelector('.ad')).not.toBeNull();

    await clock.advance(1);
    expect(document.querySelector('.ad')).toBeNull();
    expect(reports).toEqual([
      { ruleId: 'rule-1', outcome: 'fired', detail: '' },
    ]);
  });

  test('stop at the first failure', async () => {
    const rule = makeRule({
      actions: [{ kind: 'click', selector: '#missing' }, { kind: 'close-tab' }],
    });
    const { engine, clock, reports, tabActions } = setup([rule], '<p>done</p>');

    engine.evaluate();
    await clock.advance(0);

    expect(tabActions).toEqual([]);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.outcome).toBe('failed');
    expect(reports[0]?.detail).toContain('click #missing');
  });

  test('a tab action ends the list and passes its position', async () => {
    const rule = makeRule({
      actions: [{ kind: 'click', selector: 'button' }, { kind: 'close-tab' }],
    });
    const { engine, clock, tabActions } = setup(
      [rule],
      '<p>done</p><button></button>',
    );

    engine.evaluate();
    await clock.advance(0);

    expect(tabActions).toEqual([{ ruleId: 'rule-1', actionIndex: 1 }]);
  });
});

describe('updates', () => {
  test('saving an edited rule re-arms it on an open page', async () => {
    const { engine, clock, tabActions } = setup([makeRule()], '<p>done</p>');

    engine.evaluate();
    await clock.advance(0);
    engine.update({ enabled: true, rules: [makeRule({ name: 'Renamed' })] });
    engine.evaluate();
    await clock.advance(0);

    expect(tabActions).toHaveLength(2);
  });

  test('an unchanged rule does not run again', async () => {
    const { engine, clock, tabActions } = setup([makeRule()], '<p>done</p>');

    engine.evaluate();
    await clock.advance(0);
    engine.update({ enabled: true, rules: [makeRule()] });
    engine.evaluate();
    await clock.advance(0);

    expect(tabActions).toHaveLength(1);
  });

  test('dispose cancels a pending run', async () => {
    const { engine, clock, tabActions } = setup(
      [makeRule({ delayMs: 1000 })],
      '<p>done</p>',
    );

    engine.evaluate();
    engine.dispose();
    await clock.advance(5000);

    expect(tabActions).toEqual([]);
  });
});

describe('run log', () => {
  test('records what triggered the run and what each action touched', async () => {
    const rule = makeRule({
      delayMs: 200,
      conditions: [
        { kind: 'text', text: 'done', selector: '', negate: false },
        { kind: 'selector', selector: '#ok', negate: false },
      ],
      actions: [
        { kind: 'click', selector: '#ok' },
        { kind: 'wait', ms: 100 },
        { kind: 'remove', selector: '.ad' },
      ],
    });
    const { engine, clock, steps, reports } = setup(
      [rule],
      '<p>done</p><button id="ok">Confirm</button><i class="ad"></i><i class="ad"></i>',
    );

    engine.evaluate();
    await clock.advance(300);

    expect(steps).toEqual([
      {
        runId: 'run-1',
        status: 'info',
        text: 'Conditions met: page contains "done" and #ok exists. Still met after the 200 ms delay',
      },
      {
        runId: 'run-1',
        status: 'ok',
        text: 'click #ok: <button#ok> "Confirm"',
      },
      { runId: 'run-1', status: 'info', text: 'wait 100 ms' },
      { runId: 'run-1', status: 'ok', text: 'remove .ad: 2 elements' },
    ]);
    expect(reports).toEqual([
      { ruleId: 'rule-1', outcome: 'fired', detail: '' },
    ]);
  });

  test('hands the waits before a tab action to the service worker', async () => {
    const rule = makeRule({
      actions: [
        { kind: 'click', selector: 'button' },
        { kind: 'wait', ms: 500 },
        { kind: 'close-tab' },
      ],
    });
    const { engine, clock, tabActions, steps } = setup(
      [rule],
      '<p>done</p><button></button>',
    );

    engine.evaluate();
    // No time passes: the page does not sit through the wait itself.
    await clock.advance(0);

    expect(tabActions).toEqual([{ ruleId: 'rule-1', actionIndex: 1 }]);
    expect(steps.map((step) => step.text)).toEqual([
      'Conditions met: page contains "done"',
      'click button: <button>',
    ]);
  });

  test('a wait followed by a page action stays on the page', async () => {
    const rule = makeRule({
      actions: [
        { kind: 'wait', ms: 500 },
        { kind: 'click', selector: 'button' },
        { kind: 'close-tab' },
      ],
    });
    const { engine, clock, tabActions } = setup(
      [rule],
      '<p>done</p><button></button>',
    );

    engine.evaluate();
    await clock.advance(499);
    expect(tabActions).toEqual([]);

    await clock.advance(1);
    expect(tabActions).toEqual([{ ruleId: 'rule-1', actionIndex: 2 }]);
  });

  test('says so when the page goes away in the middle of a run', async () => {
    const rule = makeRule({
      actions: [
        { kind: 'wait', ms: 500 },
        { kind: 'click', selector: 'button' },
      ],
    });
    const { engine, clock, steps, reports } = setup(
      [rule],
      '<p>done</p><button></button>',
    );

    engine.evaluate();
    await clock.advance(100);
    engine.pageHidden();
    // Once is enough, and a run that is not in progress has nothing to add.
    engine.pageHidden();

    expect(steps.map((step) => step.text)).toEqual([
      'Conditions met: page contains "done"',
      'wait 500 ms',
      'The page was unloaded before the rule finished: it navigated, reloaded or closed',
    ]);
    expect(reports).toEqual([]);
  });

  test("a run handed to the service worker is no longer the page's to report", async () => {
    const { engine, clock, steps } = setup([makeRule()], '<p>done</p>');

    engine.evaluate();
    await clock.advance(0);
    engine.pageHidden();

    expect(steps).toHaveLength(1);
  });
});

describe('on page load', () => {
  const onLoad = (overrides: Partial<RuleInput> = {}): Rule =>
    makeRule({ trigger: 'load', ...overrides });

  test('checks once, at the chosen moment, and not again as the page changes', async () => {
    const { engine, clock, tabActions, setReadyState } = setup(
      [onLoad({ loadAt: 'loaded' })],
      '<p>Working</p>',
    );

    setReadyState('interactive');
    engine.evaluate();
    setBody('<p>done</p>');
    engine.pageChanged();
    await clock.advance(1000);
    // Not loaded yet, so nothing has been checked.
    expect(tabActions).toEqual([]);

    setBody('<p>Working</p>');
    setReadyState('complete');
    engine.evaluate();
    setBody('<p>done</p>');
    engine.pageChanged();
    engine.evaluate();
    await clock.advance(1000);
    // The one check found no match; the text that came later is not seen.
    expect(tabActions).toEqual([]);
    expect(engine.isWatching()).toBe(false);
  });

  test.each<[LoadMoment, DocumentReadyState, boolean]>([
    ['start', 'loading', true],
    ['dom-ready', 'loading', false],
    ['dom-ready', 'interactive', true],
    ['loaded', 'interactive', false],
    ['loaded', 'complete', true],
  ])(
    '%s is checked while the page is %s: %p',
    async (loadAt, readyState, runs) => {
      const { engine, clock, tabActions, setReadyState } = setup(
        [onLoad({ loadAt })],
        '<p>done</p>',
      );

      setReadyState(readyState);
      engine.evaluate();
      await clock.advance(0);

      expect(tabActions).toHaveLength(runs ? 1 : 0);
    },
  );

  test('runs once per page, and again when the address changes', async () => {
    const { engine, clock, tabActions, setUrl } = setup(
      [onLoad()],
      '<p>done</p>',
    );

    engine.evaluate();
    engine.evaluate();
    await clock.advance(0);
    expect(tabActions).toHaveLength(1);

    setUrl('https://example.com/next');
    engine.evaluate();
    await clock.advance(0);
    expect(tabActions).toHaveLength(2);
  });

  test('says in the log when it checked', async () => {
    const { engine, clock, steps } = setup([onLoad()], '<p>done</p>');

    engine.evaluate();
    await clock.advance(0);

    expect(steps[0]?.text).toBe(
      'Checked on page load, when the HTML is ready. Conditions met: page contains "done"',
    );
  });
});

describe('check interval', () => {
  test('a watched page is checked at most once per interval, and never misses a change', async () => {
    const { engine, clock, tabActions } = setup(
      [makeRule({ checkEveryMs: 1000 })],
      '<p>Working</p>',
    );

    engine.evaluate();
    await clock.advance(100);
    setBody('<p>done</p>');
    engine.pageChanged();
    engine.pageChanged();
    await clock.advance(899);
    // Inside the interval: the change waits for its end.
    expect(tabActions).toEqual([]);

    await clock.advance(1);
    expect(tabActions).toHaveLength(1);
  });

  test('a page that has been quiet for the interval is checked at once', async () => {
    const { engine, clock, tabActions } = setup(
      [makeRule({ checkEveryMs: 1000 })],
      '<p>Working</p>',
    );

    engine.evaluate();
    await clock.advance(1000);
    setBody('<p>done</p>');
    engine.pageChanged();
    await clock.advance(0);

    expect(tabActions).toHaveLength(1);
  });
});
