/**
 * Live-Chrome tier: the built extension in `dist/`, loaded into a real
 * headless Chrome, acting on pages served from this process.
 *
 * Run with `bun run test:e2e`, which builds first. Set `CC_SCREENSHOT_DIR` to
 * keep screenshots of the options page and the popup.
 */

import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from 'bun:test';
import { join } from 'node:path';
import {
  array,
  type InferOutput,
  number,
  object,
  parse,
  string,
} from 'valibot';
import type { Rule, RuleInput } from '../../src/shared/rule-schema';
import {
  ACTIVITY_ENTRY_SCHEMA,
  type ActivityEntry,
} from '../../src/shared/storage';
import { type Browser, launchChrome, waitFor } from '../lib/chrome-harness';
import { makeRule } from '../lib/fakes';
import packageJson from '../../package.json';

const DIST = join(import.meta.dir, '..', '..', 'dist');
const SCREENSHOT_DIR = process.env.CC_SCREENSHOT_DIR;
/** Long enough for a rule to have run, had it been going to. */
const SETTLE_MS = 1200;
const CLOSE_TIMEOUT_MS = 8000;
/** How long a seed waits for the previous test's last run to be logged. */
const PENDING_LOG_MS = 1500;

setDefaultTimeout(40_000);

const PAGES: Record<string, string> = {
  '/close-me': '<h1>Sign-in complete</h1><p>You can close this tab now.</p>',
  '/keep': '<h1>Still working</h1>',
  '/outside': '<p>You can close this tab now.</p>',
  '/late': `<h1>Working</h1>
    <script>
      setTimeout(() => {
        document.body.insertAdjacentHTML('beforeend', '<p>You can close this tab now.</p>');
      }, 500);
    </script>`,
  '/meta': '<meta name="status" content="done"><h1>No visible hint</h1>',
  '/form': `<div id="banner">We use cookies
      <button id="accept" onclick="this.parentElement.remove(); document.body.dataset.accepted = 'yes'">Accept</button>
    </div>
    <input id="name" oninput="document.body.dataset.typed = this.value">`,
  '/spa': `<h1>Single-page app</h1>
    <script>setTimeout(() => history.pushState({}, '', '/spa/done'), 500);</script>`,
  '/go': '<h1>Old address</h1>',
  // Submitting replaces the document, as a sign-in confirmation does.
  '/submit': `<form action="/keep"><button id="confirm">Confirm</button></form>`,
  '/loop': '<h1>Reloads itself</h1>',
};

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let base: string;
/** The options page doubles as a window into the extension's storage. */
let control: string;

async function seed(rules: Rule[], enabled = true): Promise<void> {
  const state = { rules, settings: { enabled }, activity: [] };

  // A tab closes a moment before its run is logged as finished. Clearing the
  // log in that moment would let the entry land in the next test's log.
  await waitFor(
    async () => (await activity())[0]?.outcome !== 'unfinished',
    PENDING_LOG_MS,
  );

  await browser.evaluate(
    control,
    `chrome.storage.local.set(${JSON.stringify(state)})`,
  );
}

async function activity(): Promise<ActivityEntry[]> {
  return parse(
    array(ACTIVITY_ENTRY_SCHEMA),
    await browser.evaluate(
      control,
      `chrome.storage.local.get('activity').then((stored) => stored.activity ?? [])`,
    ),
  );
}

/** The log, once its newest run has an ending. */
async function settledActivity(): Promise<ActivityEntry[]> {
  await waitFor(async () => {
    const [newest] = await activity();

    return newest !== undefined && newest.outcome !== 'unfinished';
  }, CLOSE_TIMEOUT_MS);

  return activity();
}

function closes(tab: string): Promise<boolean> {
  return waitFor(async () => !(await browser.isOpen(tab)), CLOSE_TIMEOUT_MS);
}

async function staysOpen(tab: string): Promise<boolean> {
  await Bun.sleep(SETTLE_MS);

  return browser.isOpen(tab);
}

async function popupTarget(): Promise<string> {
  let found: string | undefined;

  await waitFor(async () => {
    found = (await browser.targets()).find((target) =>
      target.url.endsWith('/popup.html'),
    )?.targetId;

    return found !== undefined;
  }, CLOSE_TIMEOUT_MS);

  if (found === undefined) {
    throw new Error('The popup did not open');
  }

  return found;
}

function closeOnText(path: string, overrides: Partial<RuleInput> = {}): Rule {
  return makeRule({
    name: 'Close finished tabs',
    urlPattern: `${base}${path}`,
    conditions: [
      {
        kind: 'text',
        text: 'you can close this tab',
        selector: '',
        negate: false,
      },
    ],
    ...overrides,
  });
}

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      const body = PAGES[pathname.replace(/\/done$/, '')];

      return body === undefined
        ? new Response('Not found', { status: 404 })
        : new Response(`<!doctype html><title>${pathname}</title>${body}`, {
            headers: { 'content-type': 'text/html' },
          });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
  browser = await launchChrome(DIST);
  control = await browser.open(
    `chrome-extension://${browser.extensionId}/options.html`,
  );

  const ready = await waitFor(
    async () =>
      (await browser
        .evaluate(control, `document.querySelector('.sidebar') !== null`)
        .catch(() => false)) === true,
    10_000,
  );

  expect(ready).toBe(true);
});

afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
});

describe('first install', () => {
  // Must stay first: every later test replaces the stored rules.
  test('seeds one example rule, switched off', async () => {
    // The options page can be up before the service worker has seeded.
    await waitFor(
      async () =>
        (await browser.evaluate(
          control,
          `chrome.storage.local.get('rules').then((all) => all.rules !== undefined)`,
        )) === true,
      CLOSE_TIMEOUT_MS,
    );

    const stored = await browser.evaluate(
      control,
      `chrome.storage.local.get(null).then((all) => JSON.stringify({
        rules: all.rules.map((rule) => [rule.name, rule.enabled]),
        settings: all.settings,
      }))`,
    );

    expect(JSON.parse(parse(string(), stored))).toEqual({
      rules: [['Example: close a finished sign-in tab', false]],
      settings: { enabled: true },
    });
  });
});

describe('closing tabs', () => {
  test('closes a tab whose text matches', async () => {
    await seed([closeOnText('/close-me')]);

    const tab = await browser.open(`${base}/close-me`);

    expect(await closes(tab)).toBe(true);

    const [entry] = await settledActivity();

    expect(entry?.outcome).toBe('fired');
    expect(entry?.ruleName).toBe('Close finished tabs');
    expect(entry?.url).toBe(`${base}/close-me`);
  });

  test('leaves alone a page that does not match', async () => {
    await seed([closeOnText('/keep'), closeOnText('/close-me')]);

    const noText = await browser.open(`${base}/keep`);
    const otherUrl = await browser.open(`${base}/outside`);

    expect(await staysOpen(noText)).toBe(true);
    expect(await browser.isOpen(otherUrl)).toBe(true);
    expect(await activity()).toEqual([]);

    await browser.closeTab(noText);
    await browser.closeTab(otherUrl);
  });

  test('one rule covers several URL patterns', async () => {
    await seed([
      closeOnText('', {
        urlPattern: `${base}/close-me*\n/^${base.replaceAll('/', '\\/')}\\/outside$/`,
      }),
    ]);

    const first = await browser.open(`${base}/close-me?code=secret#token`);
    const second = await browser.open(`${base}/outside`);
    const other = await browser.open(`${base}/keep`);

    expect(await closes(first)).toBe(true);
    expect(await closes(second)).toBe(true);
    expect(await browser.isOpen(other)).toBe(true);

    // Read as stored, not through the schema, which would tidy the URLs.
    const stored = await browser.evaluate(
      control,
      `chrome.storage.local.get('activity').then((all) => JSON.stringify(all.activity.map((entry) => entry.url).sort()))`,
    );

    expect(JSON.parse(parse(string(), stored))).toEqual([
      `${base}/close-me`,
      `${base}/outside`,
    ]);

    await browser.closeTab(other);
  });

  test('closes when either side of an OR is true', async () => {
    await seed([
      closeOnText('', {
        urlPattern: `${base}/*`,
        conditions: [
          { kind: 'text', text: 'you can close this tab' },
          { kind: 'selector', selector: 'h1' },
          { kind: 'selector', selector: 'meta[name=status]', join: 'or' },
        ],
      }),
    ]);

    // Text and a heading; a meta tag alone; text without the heading.
    const both = await browser.open(`${base}/close-me`);
    const meta = await browser.open(`${base}/meta`);
    const neither = await browser.open(`${base}/outside`);

    expect(await closes(both)).toBe(true);
    expect(await closes(meta)).toBe(true);
    expect(await staysOpen(neither)).toBe(true);

    await browser.closeTab(neither);
  });

  test('closes when the text appears after load', async () => {
    await seed([closeOnText('/late')]);

    const tab = await browser.open(`${base}/late`);

    expect(await closes(tab)).toBe(true);
  });

  test('an on-load rule checks once, and misses what appears later', async () => {
    await seed([closeOnText('/late', { trigger: 'load', loadAt: 'loaded' })]);

    const late = await browser.open(`${base}/late`);

    expect(await staysOpen(late)).toBe(true);
    expect(await activity()).toEqual([]);
    await browser.closeTab(late);

    await seed([closeOnText('/close-me', { trigger: 'load' })]);

    const tab = await browser.open(`${base}/close-me`);

    expect(await closes(tab)).toBe(true);
    expect((await settledActivity())[0]?.steps[0]?.text).toBe(
      'Checked on page load, when the HTML is ready. Conditions met: page contains "you can close this tab"',
    );
  });

  test('closes on an HTML pattern that is not visible text', async () => {
    await seed([
      makeRule({
        urlPattern: `${base}/*`,
        conditions: [
          {
            kind: 'html',
            pattern: '<meta name="status" content="(done|ok)">',
            flags: 'i',
            selector: '',
            negate: false,
          },
        ],
      }),
    ]);

    const matching = await browser.open(`${base}/meta`);
    const other = await browser.open(`${base}/keep`);

    expect(await closes(matching)).toBe(true);
    expect(await browser.isOpen(other)).toBe(true);

    await browser.closeTab(other);
  });

  test('waits for the delay', async () => {
    await seed([closeOnText('/close-me', { delayMs: 2500 })]);

    const tab = await browser.open(`${base}/close-me`);

    expect(await staysOpen(tab)).toBe(true);
    expect(await closes(tab)).toBe(true);
  });

  test('follows a single-page app to a matching URL', async () => {
    await seed([makeRule({ urlPattern: `${base}/spa/done`, conditions: [] })]);

    const tab = await browser.open(`${base}/spa`);

    expect(await closes(tab)).toBe(true);
    expect((await settledActivity())[0]?.url).toBe(`${base}/spa/done`);
  });
});

describe('switches', () => {
  test('does nothing while automation is off', async () => {
    await seed([closeOnText('/close-me')], false);

    const tab = await browser.open(`${base}/close-me`);

    expect(await staysOpen(tab)).toBe(true);

    await browser.closeTab(tab);
  });

  test('does nothing for a rule that is off, then acts once it is turned on', async () => {
    await seed([closeOnText('/close-me', { enabled: false })]);

    const tab = await browser.open(`${base}/close-me`);

    expect(await staysOpen(tab)).toBe(true);

    // The open page picks the change up without a reload.
    await seed([closeOnText('/close-me')]);

    expect(await closes(tab)).toBe(true);
  });
});

describe('page actions', () => {
  test('fills an input and clicks a button', async () => {
    await seed([
      makeRule({
        name: 'Accept cookies',
        urlPattern: `${base}/form`,
        conditions: [{ kind: 'selector', selector: '#banner', negate: false }],
        actions: [
          { kind: 'fill', selector: '#name', value: 'Commander' },
          { kind: 'click', selector: '#accept' },
        ],
      }),
    ]);

    const tab = await browser.open(`${base}/form`);
    const state = `JSON.stringify([document.body?.dataset.typed, document.body?.dataset.accepted, document.querySelector('#banner') === null])`;
    const done = await waitFor(
      async () =>
        (await browser.evaluate(tab, state)) ===
        JSON.stringify(['Commander', 'yes', true]),
      CLOSE_TIMEOUT_MS,
    );

    expect(done).toBe(true);
    expect(await browser.isOpen(tab)).toBe(true);
    // The page changes before the service worker has written the entry.
    expect((await settledActivity()).map((entry) => entry.outcome)).toEqual([
      'fired',
    ]);

    await browser.closeTab(tab);
  });

  test('closes the tab after a wait, although the click left the page', async () => {
    await seed([
      makeRule({
        urlPattern: `${base}/submit`,
        conditions: [{ kind: 'selector', selector: '#confirm', negate: false }],
        actions: [
          { kind: 'click', selector: '#confirm' },
          { kind: 'wait', ms: 500 },
          { kind: 'close-tab' },
        ],
      }),
    ]);

    const tab = await browser.open(`${base}/submit`);

    expect(await closes(tab)).toBe(true);
    // The tab is gone a moment before the entry is closed.
    const [entry] = await settledActivity();

    expect(entry?.outcome).toBe('fired');
    expect(entry?.url).toBe(`${base}/submit`);
    expect(entry?.steps.map((step) => [step.status, step.text])).toEqual([
      ['info', 'Conditions met: #confirm exists'],
      ['ok', 'click #confirm: <button#confirm> "Confirm"'],
      ['info', 'wait 500 ms'],
      ['ok', 'close the tab'],
    ]);

    const [waited, closed] = (entry?.steps ?? []).slice(2);

    expect((closed?.at ?? 0) - (waited?.at ?? 0)).toBeGreaterThanOrEqual(500);
  });

  test('shows where a run stopped when its page went away', async () => {
    await seed([
      makeRule({
        urlPattern: `${base}/submit`,
        conditions: [{ kind: 'selector', selector: '#confirm', negate: false }],
        actions: [
          { kind: 'click', selector: '#confirm' },
          { kind: 'wait', ms: 500 },
          { kind: 'remove', selector: 'h1' },
        ],
      }),
    ]);

    const tab = await browser.open(`${base}/submit`);
    const unloaded = await waitFor(
      async () =>
        ((await activity())[0]?.steps ?? []).some((step) =>
          step.text.startsWith('The page was unloaded'),
        ),
      CLOSE_TIMEOUT_MS,
    );
    const [entry] = await activity();

    expect(unloaded).toBe(true);
    expect(entry?.outcome).toBe('unfinished');
    expect(entry?.steps.map((step) => step.text)).toEqual([
      'Conditions met: #confirm exists',
      'click #confirm: <button#confirm> "Confirm"',
      'wait 500 ms',
      'The page was unloaded before the rule finished: it navigated, reloaded or closed',
    ]);
    // The form's target has an <h1>; the rule never got to remove it.
    expect(
      await browser.evaluate(tab, `document.querySelector('h1') !== null`),
    ).toBe(true);

    await browser.closeTab(tab);
  });

  test('records an action that could not run', async () => {
    await seed([
      makeRule({
        urlPattern: `${base}/keep`,
        conditions: [],
        actions: [{ kind: 'click', selector: '#missing' }],
      }),
    ]);

    const tab = await browser.open(`${base}/keep`);
    const [entry] = await settledActivity();

    expect(entry?.outcome).toBe('failed');
    expect(entry?.detail).toBe('click #missing: No element matches #missing');

    await browser.closeTab(tab);
  });
});

describe('navigation', () => {
  test('sends the tab to another URL', async () => {
    await seed([
      makeRule({
        urlPattern: `${base}/go`,
        conditions: [],
        actions: [{ kind: 'navigate', url: `${base}/keep` }],
      }),
    ]);

    const tab = await browser.open(`${base}/go`);
    const moved = await waitFor(
      async () =>
        (await browser.evaluate(tab, 'location.pathname').catch(() => '')) ===
        '/keep',
      CLOSE_TIMEOUT_MS,
    );

    expect(moved).toBe(true);

    await browser.closeTab(tab);
  });

  test('stops a rule that reloads the page it matches', async () => {
    await seed([
      makeRule({
        name: 'Reload forever',
        urlPattern: `${base}/loop`,
        conditions: [],
        actions: [{ kind: 'reload' }],
      }),
    ]);

    const tab = await browser.open(`${base}/loop`);
    const blocked = await waitFor(
      async () =>
        (await activity()).some((entry) => entry.outcome === 'blocked'),
      30_000,
    );
    const entries = await activity();

    expect(blocked).toBe(true);
    expect(entries.filter((entry) => entry.outcome === 'fired')).toHaveLength(
      10,
    );
    expect(await staysOpen(tab)).toBe(true);
    expect(
      (await activity()).filter((entry) => entry.outcome === 'blocked'),
    ).toHaveLength(1);

    await browser.closeTab(tab);
  });
});

describe('extension pages', () => {
  test('the options page lists rules, validates, and saves a new one', async () => {
    await seed([
      closeOnText('/close-me'),
      makeRule({
        id: 'rule-2',
        name: 'Accept cookies',
        urlPattern: 'https://*.example.com/*',
        conditions: [{ kind: 'selector', selector: '#banner', negate: false }],
        actions: [{ kind: 'click', selector: '#accept' }],
        runMode: 'every-match',
      }),
    ]);

    const listed = await waitFor(
      async () =>
        (await browser.evaluate(
          control,
          `document.querySelectorAll('.rule-item').length`,
        )) === 2,
      CLOSE_TIMEOUT_MS,
    );

    expect(listed).toBe(true);

    const version = String(
      await browser.evaluate(
        control,
        `document.getElementById('version').textContent`,
      ),
    );

    expect(version).toStartWith(`v${packageJson.version} (`);
    expect(version).toMatch(/\(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\)$/);

    const result = await browser.evaluate(
      control,
      `(async () => {
        const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
        const set = (label, value) => {
          const input = document.querySelector('[aria-label="' + label + '"]');

          input.value = value;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const save = () => document.querySelector('form.editor button[type=submit]').click();

        [...document.querySelectorAll('button')].find((button) => button.textContent === '+ New rule').click();
        save();

        const problems = [...document.querySelectorAll('.problems li')].map((item) => item.textContent);

        set('Rule name', 'Made in the UI');
        set('URL patterns', 'https://ui.test/*\\nhttps://ui-two.test/*');
        set('Text to find', 'hello');
        save();
        await settle();

        const stored = await chrome.storage.local.get('rules');

        return JSON.stringify({
          problems,
          names: stored.rules.map((rule) => rule.name),
          listed: document.querySelectorAll('.rule-item').length,
          stillInvalid: document.querySelectorAll('.problems li').length,
        });
      })()`,
    );

    expect(JSON.parse(parse(string(), result))).toEqual({
      problems: [
        'Enter a URL pattern.',
        'Condition 1: enter the text to find.',
      ],
      names: ['Close finished tabs', 'Accept cookies', 'Made in the UI'],
      listed: 3,
      stillInvalid: 0,
    });

    if (SCREENSHOT_DIR !== undefined) {
      await browser.setColorScheme(control, 'light');
      await browser.screenshot(control, join(SCREENSHOT_DIR, 'options.png'));
      await browser.evaluate(
        control,
        `[...document.querySelectorAll('.tab')].find((tab) => tab.textContent === 'Activity').click()`,
      );
      await browser.screenshot(control, join(SCREENSHOT_DIR, 'activity.png'));
      await browser.evaluate(
        control,
        `[...document.querySelectorAll('.tab')].find((tab) => tab.textContent === 'Rules').click()`,
      );
    }
  });

  test('duplicates a rule, and joins conditions with OR', async () => {
    await seed([makeRule({ id: 'first', name: 'First rule' })]);
    await waitFor(
      async () =>
        (await browser.evaluate(
          control,
          `document.querySelectorAll('.rule-item').length`,
        )) === 1,
      CLOSE_TIMEOUT_MS,
    );

    const result = await browser.evaluate(
      control,
      `(async () => {
        const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
        const press = (label) => [...document.querySelectorAll('button')].find((button) => button.textContent === label).click();
        const set = (element, value, event) => {
          element.value = value;
          element.dispatchEvent(new Event(event, { bubbles: true }));
        };

        document.querySelector('.rule-item').click();
        press('Duplicate');
        await settle();

        const copied = (await chrome.storage.local.get('rules')).rules;
        const editing = document.querySelector('[aria-label="Rule name"]').value;

        press('+ Add condition');
        set(document.querySelector('select[aria-label="Combine with the conditions above"]'), 'or', 'change');
        set([...document.querySelectorAll('[aria-label="Text to find"]')].at(-1), 'finished', 'input');

        const watching = document.querySelector('select[aria-label="Check every"]').value;

        set(document.querySelector('select[aria-label="Run"]'), 'load', 'change');
        set(document.querySelector('select[aria-label="Check when"]'), 'loaded', 'change');
        document.querySelector('form.editor button[type=submit]').click();
        await settle();

        const saved = (await chrome.storage.local.get('rules')).rules;

        return JSON.stringify({
          copied: copied.map((rule) => [rule.name, rule.enabled]),
          sameId: copied[0].id === copied[1].id,
          editing,
          opened: location.hash === '#rule=' + copied[1].id,
          joins: saved.map((rule) => rule.conditions.map((condition) => condition.join)),
          watching,
          runs: saved.map((rule) => [rule.trigger, rule.loadAt]),
          summary: [...document.querySelectorAll('.rule-item.is-selected .rule-item-flow dd')].map((line) => line.textContent),
          problems: document.querySelectorAll('.problems li').length,
        });
      })()`,
    );

    expect(JSON.parse(parse(string(), result))).toEqual({
      copied: [
        ['First rule', true],
        ['First rule (copy)', false],
      ],
      sameId: false,
      editing: 'First rule (copy)',
      opened: true,
      joins: [['and'], ['and', 'or']],
      watching: '250',
      runs: [
        ['match', 'dom-ready'],
        ['load', 'loaded'],
      ],
      summary: [
        'the page loads, if page contains "done" or page contains "finished"',
        'close the tab',
      ],
      problems: 0,
    });

    if (SCREENSHOT_DIR !== undefined) {
      await browser.setColorScheme(control, 'light');
      await browser.screenshot(control, join(SCREENSHOT_DIR, 'or.png'));
    }
  });

  test('conditions are reordered by dragging the grip, or with the arrow keys', async () => {
    await seed([
      makeRule({
        id: 'ordered',
        conditions: [
          { kind: 'selector', selector: '#a' },
          { kind: 'selector', selector: '#b', join: 'or' },
          { kind: 'selector', selector: '#c' },
        ],
      }),
    ]);
    await waitFor(
      async () =>
        (await browser.evaluate(
          control,
          `document.querySelectorAll('.rule-item').length`,
        )) === 1,
      CLOSE_TIMEOUT_MS,
    );
    await browser.evaluate(
      control,
      `document.querySelector('.rule-item').click()`,
    );

    const ROW_SCHEMA = object({
      join: string(),
      selector: string(),
      grip: object({ x: number(), y: number() }),
      field: object({ x: number(), y: number() }),
      bottom: number(),
    });
    const rows = async (): Promise<InferOutput<typeof ROW_SCHEMA>[]> =>
      parse(
        array(ROW_SCHEMA),
        JSON.parse(
          parse(
            string(),
            await browser.evaluate(
              control,
              `JSON.stringify([...document.querySelectorAll('.drag-handle')].map((handle) => {
                const row = handle.closest('.row');
                const input = row.querySelector('[aria-label="CSS selector"]');
                const middle = (element) => {
                  const box = element.getBoundingClientRect();

                  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
                };

                return {
                  join: row.querySelector('select.join')?.value ?? 'If',
                  selector: input.value,
                  grip: middle(handle),
                  field: middle(input),
                  bottom: row.getBoundingClientRect().bottom,
                };
              }))`,
            ),
          ),
        ),
      );
    const order = async (): Promise<string[][]> =>
      (await rows()).map((row) => [row.join, row.selector]);
    const start = await rows();
    const [first, , last] = start;

    if (!first || !last) {
      throw new Error('The editor did not show three conditions');
    }

    expect(await order()).toEqual([
      ['If', '#a'],
      ['or', '#b'],
      ['and', '#c'],
    ]);

    // Dragging a field selects its text; only the grip moves a row.
    await browser.drag(control, first.field, {
      x: last.field.x,
      y: last.bottom - 3,
    });
    expect(await order()).toEqual([
      ['If', '#a'],
      ['or', '#b'],
      ['and', '#c'],
    ]);

    // The row goes to the end; the OR and the AND stay where they were.
    await browser.drag(control, first.grip, {
      x: last.field.x,
      y: last.bottom - 3,
    });
    await waitFor(
      async () => (await rows())[0]?.selector === '#b',
      CLOSE_TIMEOUT_MS,
    );
    expect(await order()).toEqual([
      ['If', '#b'],
      ['or', '#c'],
      ['and', '#a'],
    ]);

    const focused = await browser.evaluate(
      control,
      `(() => {
        const grips = [...document.querySelectorAll('.drag-handle')];

        grips[2].focus();
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));

        return [...document.querySelectorAll('.drag-handle')].indexOf(document.activeElement);
      })()`,
    );

    expect(focused).toBe(1);
    expect(await order()).toEqual([
      ['If', '#b'],
      ['or', '#a'],
      ['and', '#c'],
    ]);

    await browser.evaluate(
      control,
      `document.querySelector('form.editor button[type=submit]').click()`,
    );

    const saved = await waitFor(
      async () =>
        (await browser.evaluate(
          control,
          `chrome.storage.local.get('rules').then((all) => all.rules[0].conditions.map((condition) => condition.join + ' ' + condition.selector).join(', '))`,
        )) === 'and #b, or #a, and #c',
      CLOSE_TIMEOUT_MS,
    );

    expect(saved).toBe(true);
  });

  test('Save is greyed out until the rule differs from the saved one', async () => {
    await seed([makeRule({ id: 'first', name: 'First rule' })]);
    await waitFor(
      async () =>
        (await browser.evaluate(
          control,
          `document.querySelectorAll('.rule-item').length`,
        )) === 1,
      CLOSE_TIMEOUT_MS,
    );

    const result = await browser.evaluate(
      control,
      `(async () => {
        const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
        const save = () => document.querySelector('form.editor button[type=submit]');
        const state = () => [save().disabled, document.querySelector('#dirty-status').textContent];
        const name = () => document.querySelector('[aria-label="Rule name"]');
        const type = (value) => {
          name().value = value;
          name().dispatchEvent(new Event('input', { bubbles: true }));
        };
        const press = (label) => [...document.querySelectorAll('button')].find((button) => button.textContent === label).click();

        document.querySelector('.rule-item').click();

        const opened = state();

        type('First rule!');

        const edited = state();

        type('First rule');

        const undone = state();

        // Adding a row and removing it again also ends where it began.
        press('+ Add condition');

        const added = state();

        [...document.querySelectorAll('[aria-label="Remove condition"]')].at(-1).click();

        const removed = state();

        // The list's switch saves at once, so it leaves nothing to save.
        document.querySelector('.rule-item .switch input').click();
        await settle();

        const toggled = state();

        type('Renamed');
        save().click();
        await settle();

        const saved = state();

        press('+ New rule');

        return JSON.stringify({
          opened, edited, undone, added, removed, toggled, saved,
          fresh: state(),
          stored: (await chrome.storage.local.get('rules')).rules.map((rule) => [rule.name, rule.enabled]),
        });
      })()`,
    );

    expect(JSON.parse(parse(string(), result))).toEqual({
      opened: [true, ''],
      edited: [false, 'Unsaved changes'],
      undone: [true, ''],
      added: [false, 'Unsaved changes'],
      removed: [true, ''],
      toggled: [true, ''],
      saved: [true, ''],
      // A new rule has never been saved, so it can be, even untouched.
      fresh: [false, ''],
      stored: [['Renamed', false]],
    });
  });

  test('a long rule list can be filtered without losing the typing focus', async () => {
    const names = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'];

    await seed(names.slice(0, 5).map((name) => makeRule({ id: name, name })));
    await waitFor(
      async () =>
        (await browser.evaluate(
          control,
          `document.querySelectorAll('.rule-item').length`,
        )) === 5,
      CLOSE_TIMEOUT_MS,
    );
    // A short list has no filter box.
    expect(
      await browser.evaluate(
        control,
        `document.querySelector('[aria-label="Filter rules"]') === null`,
      ),
    ).toBe(true);

    await seed(
      names.map((name) =>
        makeRule({
          id: name,
          name,
          urlPattern: `https://${name.toLowerCase()}.test/*`,
        }),
      ),
    );
    await waitFor(
      async () =>
        (await browser.evaluate(
          control,
          `document.querySelectorAll('.rule-item').length`,
        )) === 6,
      CLOSE_TIMEOUT_MS,
    );

    const result = await browser.evaluate(
      control,
      `(() => {
        const box = document.querySelector('[aria-label="Filter rules"]');
        const type = (value) => {
          box.focus();
          box.value = value;
          box.dispatchEvent(new Event('input', { bubbles: true }));

          return [...document.querySelectorAll('.rule-item-name')].map((name) => name.textContent);
        };

        return JSON.stringify({
          byName: type('gam'),
          byUrl: type('zeta.test'),
          none: type('nothing like this'),
          message: document.querySelector('.rule-list-empty')?.textContent,
          focused: document.activeElement === box,
          cleared: type('').length,
        });
      })()`,
    );

    expect(JSON.parse(parse(string(), result))).toEqual({
      byName: ['Gamma'],
      byUrl: ['Zeta'],
      none: [],
      message: 'No rule matches “nothing like this”.',
      focused: true,
      cleared: 6,
    });
  });

  test('an activity row opens to show the steps of its run', async () => {
    await seed([closeOnText('/close-me')]);

    const tab = await browser.open(`${base}/close-me`);

    expect(await closes(tab)).toBe(true);
    await settledActivity();

    const view = (): Promise<unknown> =>
      browser.evaluate(
        control,
        `JSON.stringify({
          rows: document.querySelectorAll('.activity-row').length,
          open: document.querySelector('.activity-row')?.getAttribute('aria-expanded'),
          steps: [...document.querySelectorAll('.steps .step-text')].map((step) => step.textContent),
        })`,
      );
    const click = (selector: string): Promise<unknown> =>
      browser.evaluate(
        control,
        `document.querySelector('${selector}').click()`,
      );

    await browser.evaluate(
      control,
      `[...document.querySelectorAll('.tab')].find((tab) => tab.textContent === 'Activity').click()`,
    );

    expect(await view()).toBe(
      JSON.stringify({ rows: 1, open: 'false', steps: [] }),
    );

    await click('.activity-row');

    expect(await view()).toBe(
      JSON.stringify({
        rows: 1,
        open: 'true',
        steps: [
          'Conditions met: page contains "you can close this tab"',
          'close the tab',
        ],
      }),
    );

    if (SCREENSHOT_DIR !== undefined) {
      await browser.setColorScheme(control, 'light');
      await browser.screenshot(control, join(SCREENSHOT_DIR, 'run-steps.png'));
    }

    await click('.activity-row');

    expect(await view()).toBe(
      JSON.stringify({ rows: 1, open: 'false', steps: [] }),
    );

    await browser.evaluate(
      control,
      `[...document.querySelectorAll('.tab')].find((tab) => tab.textContent === 'Rules').click()`,
    );
  });

  test('reloading the options page lands on the rule that was open', async () => {
    await seed([
      makeRule({ id: 'first', name: 'First rule' }),
      makeRule({ id: 'second', name: 'Second rule' }),
    ]);

    const shown = (): Promise<unknown> =>
      browser
        .evaluate(
          control,
          `window.stale ? 'stale' : JSON.stringify({
            hash: location.hash,
            name: document.querySelector('[aria-label="Rule name"]')?.value ?? null,
            selected: document.querySelector('.rule-item.is-selected .rule-item-name')?.textContent ?? null,
            activity: document.querySelector('.tab.is-active')?.textContent === 'Activity',
          })`,
        )
        .catch(() => '');
    const reloadsTo = async (expected: object): Promise<boolean> => {
      // The mark dies with the old document, so a match is the new one.
      await browser.evaluate(control, 'window.stale = true; location.reload()');

      return waitFor(
        async () => (await shown()) === JSON.stringify(expected),
        CLOSE_TIMEOUT_MS,
      );
    };
    const second = {
      hash: '#rule=second',
      name: 'Second rule',
      selected: 'Second rule',
      activity: false,
    };

    await waitFor(
      async () =>
        (await browser.evaluate(
          control,
          `document.querySelectorAll('.rule-item').length`,
        )) === 2,
      CLOSE_TIMEOUT_MS,
    );
    await browser.evaluate(
      control,
      `document.querySelectorAll('.rule-item')[1].click()`,
    );

    expect(await shown()).toBe(JSON.stringify(second));
    expect(await reloadsTo(second)).toBe(true);

    await browser.evaluate(
      control,
      `[...document.querySelectorAll('.tab')].find((tab) => tab.textContent === 'Activity').click()`,
    );

    expect(
      await reloadsTo({
        hash: '#activity',
        name: null,
        selected: null,
        activity: true,
      }),
    ).toBe(true);

    // A rule that no longer exists opens the plain list.
    await browser.evaluate(control, `location.hash = '#rule=gone'`);

    expect(
      await waitFor(
        async () =>
          (await shown()) ===
          JSON.stringify({
            hash: '',
            name: null,
            selected: null,
            activity: false,
          }),
        CLOSE_TIMEOUT_MS,
      ),
    ).toBe(true);
  });

  test('the popup lists the rules for the current page and switches automation off', async () => {
    await seed([
      closeOnText('/close-me'),
      makeRule({ id: 'site', name: 'Site rule', urlPattern: `${base}/keep*` }),
      makeRule({
        id: 'other',
        name: 'Elsewhere',
        urlPattern: 'https://nope.test/*',
      }),
    ]);
    expect(await closes(await browser.open(`${base}/close-me`))).toBe(true);

    const site = await browser.open(`${base}/keep`);

    // The real toolbar popup, opened over the page it describes.
    await browser.evaluate(control, 'chrome.action.openPopup()');

    const popup = await popupTarget();
    const text = parse(
      string(),
      await browser.evaluate(popup, 'document.body.innerText'),
    );

    expect(text).toContain(`RULES FOR ${new URL(base).host.toUpperCase()}`);
    expect(text).toContain('Site rule');
    expect(text).not.toContain('Elsewhere');
    expect(text).toContain('Close finished tabs');
    expect(text).toContain('Ran');

    if (SCREENSHOT_DIR !== undefined) {
      await browser.setColorScheme(popup, 'light');
      await browser.screenshot(popup, join(SCREENSHOT_DIR, 'popup.png'));
    }

    await browser.evaluate(
      popup,
      `document.querySelector('#master input').click()`,
    );

    const off = await waitFor(
      async () =>
        (await browser.evaluate(
          control,
          `chrome.storage.local.get('settings').then((stored) => stored.settings.enabled)`,
        )) === false,
      CLOSE_TIMEOUT_MS,
    );

    expect(off).toBe(true);

    // "+ Rule for this site" opens the options page with the pattern filled in.
    await browser.evaluate(
      popup,
      `document.querySelector('.popup-foot .button-primary').click()`,
    );

    let editor: string | undefined;
    const opened = await waitFor(async () => {
      editor = (await browser.targets()).find(
        (target) =>
          target.url.includes('/options.html') && target.targetId !== control,
      )?.targetId;

      return (
        editor !== undefined &&
        (await browser
          .evaluate(
            editor,
            `document.querySelector('[aria-label="URL patterns"]')?.value`,
          )
          .catch(() => '')) === `${base}/*`
      );
    }, CLOSE_TIMEOUT_MS);

    expect(opened).toBe(true);

    if (editor !== undefined) {
      await browser.closeTab(editor);
    }

    await browser.closeTab(site);
  });
});

describe('file sync', () => {
  // The pickers are native dialogs, out of reach here. A file in the origin
  // private file system goes into the same IndexedDB slot a picked file does,
  // and needs no permission.
  const FILE_NAME = 'synced-rules.json';
  const OPFS_FILE = `navigator.storage.getDirectory().then((dir) => dir.getFileHandle(${JSON.stringify(FILE_NAME)}, { create: true }))`;

  async function writeFile(rules: Rule[]): Promise<void> {
    await browser.evaluate(
      control,
      `(async () => {
        const writable = await (await ${OPFS_FILE}).createWritable();
        await writable.write(${JSON.stringify(JSON.stringify({ version: 1, rules }))});
        await writable.close();
      })()`,
    );
  }

  async function fileRuleNames(name = FILE_NAME): Promise<string[]> {
    const text = await browser.evaluate(
      control,
      `navigator.storage.getDirectory()
        .then((dir) => dir.getFileHandle(${JSON.stringify(name)}))
        .then((handle) => handle.getFile())
        .then((file) => file.text())
        .catch(() => '')`,
    );

    return typeof text === 'string' && text.trim() !== ''
      ? parse(
          object({ rules: array(object({ name: string() })) }),
          JSON.parse(text),
        ).rules.map((rule) => rule.name)
      : [];
  }

  async function storedRuleNames(): Promise<string[]> {
    return parse(
      array(string()),
      await browser.evaluate(
        control,
        `chrome.storage.local.get('rules').then((stored) => stored.rules.map((rule) => rule.name))`,
      ),
    );
  }

  async function syncStatus(): Promise<unknown> {
    return browser.evaluate(
      control,
      `chrome.storage.local.get('fileSync').then((stored) => stored.fileSync?.status)`,
    );
  }

  /** Link the file holding `rules`, as if it had just been synced. */
  async function link(rules: Rule[]): Promise<void> {
    await seed(rules);
    await writeFile(rules);
    await browser.evaluate(
      control,
      `(async () => {
        const handle = await ${OPFS_FILE};
        const db = await new Promise((resolve, reject) => {
          const request = indexedDB.open('chrome-commander', 1);
          request.onupgradeneeded = () => request.result.createObjectStore('file-sync');
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        await new Promise((resolve) => {
          const transaction = db.transaction('file-sync', 'readwrite');
          transaction.objectStore('file-sync').put(handle, 'file');
          // Linked on its own, as with the open picker: no folder.
          transaction.objectStore('file-sync').delete('folder');
          transaction.oncomplete = resolve;
        });
        db.close();
        await chrome.storage.local.set({
          fileSyncBase: ${JSON.stringify(rules)},
          fileSync: { linked: true, fileName: ${JSON.stringify(FILE_NAME)}, status: 'ok', detail: '', lastSyncAt: 0 },
        });
      })()`,
    );
  }

  async function sees(check: () => Promise<boolean>): Promise<boolean> {
    return waitFor(check, CLOSE_TIMEOUT_MS);
  }

  const first = makeRule({ id: 'sync-1', name: 'First', enabled: false });
  const second = makeRule({ id: 'sync-2', name: 'Second', enabled: false });

  test('a rule saved in this profile reaches the file', async () => {
    await link([first]);
    await browser.evaluate(
      control,
      `chrome.storage.local.set({ rules: ${JSON.stringify([first, second])} })`,
    );

    expect(
      await sees(async () => (await fileRuleNames()).join() === 'First,Second'),
    ).toBe(true);
  });

  test('a rule changed in the file reaches this profile', async () => {
    await link([first]);
    await writeFile([{ ...first, name: 'Changed elsewhere' }]);

    // The service worker looks at the file as tabs change, at most every 5 s.
    const site = await browser.open(`${base}/keep`);
    const arrived = await waitFor(async () => {
      await browser.evaluate(site, 'location.reload()').catch(() => undefined);

      return (await storedRuleNames()).join() === 'Changed elsewhere';
    }, 12_000);

    await browser.closeTab(site);
    expect(arrived).toBe(true);
  });

  test('a rule changed on both sides is settled in the options page', async () => {
    await link([first]);
    await writeFile([{ ...first, name: 'There' }]);
    await browser.evaluate(
      control,
      `chrome.storage.local.set({ rules: ${JSON.stringify([{ ...first, name: 'Here' }])} })`,
    );

    expect(await sees(async () => (await syncStatus()) === 'conflict')).toBe(
      true,
    );

    const resolveShown = await sees(async () =>
      browser
        .evaluate(
          control,
          `[...document.querySelectorAll('.sync-panel button')].some((button) => button.textContent === 'Resolve…')`,
        )
        .then((shown) => shown === true),
    );

    expect(resolveShown).toBe(true);

    await browser.evaluate(
      control,
      `[...document.querySelectorAll('.sync-panel button')].find((button) => button.textContent === 'Resolve…').click()`,
    );

    const dialog = await sees(async () =>
      browser
        .evaluate(
          control,
          `document.querySelector('dialog[open] .conflict-table tr.is-different td')?.textContent`,
        )
        .then((text) => text === 'Here'),
    );

    expect(dialog).toBe(true);

    await browser.evaluate(
      control,
      `[...document.querySelectorAll('dialog[open] button')].find((button) => button.textContent === 'Keep the file’s version').click()`,
    );

    expect(
      await sees(
        async () =>
          (await storedRuleNames()).join() === 'There' &&
          (await syncStatus()) === 'ok',
      ),
    ).toBe(true);
    expect(await fileRuleNames()).toEqual(['There']);
  });

  /** Click a button by its label, in the sync panel or the open dialog. */
  async function press(scope: string, label: string): Promise<boolean> {
    return waitFor(
      async () =>
        (await browser.evaluate(
          control,
          `(() => {
            const target = [...document.querySelectorAll(${JSON.stringify(`${scope} button`)})]
              .find((button) => button.textContent === ${JSON.stringify(label)});
            target?.click();
            return target !== undefined;
          })()`,
        )) === true,
      CLOSE_TIMEOUT_MS,
    );
  }

  /** Open the sync panel's More menu, and click an item once it shows. */
  async function pressInMenu(label: string): Promise<boolean> {
    return waitFor(
      async () =>
        (await browser.evaluate(
          control,
          `(() => {
            const menu = document.querySelector('.sync-panel .menu');
            if (!menu) return false;
            if (!menu.matches(':popover-open')) {
              document.querySelector('.sync-panel-more').click();
            }
            const target = [...menu.querySelectorAll('button')]
              .find((button) => button.textContent === ${JSON.stringify(label)});
            if (!target?.checkVisibility()) return false;
            target.click();
            return true;
          })()`,
        )) === true,
      CLOSE_TIMEOUT_MS,
    );
  }

  async function typeName(name: string): Promise<boolean> {
    return waitFor(
      async () =>
        (await browser.evaluate(
          control,
          `(() => {
            const input = document.querySelector('dialog[open] input');
            if (!input) return false;
            input.value = ${JSON.stringify(name)};
            return true;
          })()`,
        )) === true,
      CLOSE_TIMEOUT_MS,
    );
  }

  async function linkedName(): Promise<unknown> {
    return browser.evaluate(
      control,
      `chrome.storage.local.get('fileSync').then((stored) => stored.fileSync?.linked ? stored.fileSync.fileName : null)`,
    );
  }

  /** Unlinked, with the folder picker answering with the private file system. */
  async function startUnlinked(rules: Rule[], files: string[]): Promise<void> {
    await seed(rules);
    await browser.evaluate(
      control,
      `(async () => {
        // Under the sync's lock, so a sync of the last test's file cannot
        // store its link again afterwards.
        await navigator.locks.request('chrome-commander-file-sync', () =>
          chrome.storage.local.remove(['fileSync', 'fileSyncBase']),
        );
        const dir = await navigator.storage.getDirectory();
        for (const name of ${JSON.stringify(files)}) {
          await dir.removeEntry(name).catch(() => undefined);
        }
        window.showDirectoryPicker = () => Promise.resolve(dir);
      })()`,
    );
  }

  test('a new file is created under the name typed after picking a folder', async () => {
    await startUnlinked([first], ['profile-a.json']);

    expect(await press('.sync-panel', 'New file…')).toBe(true);
    expect(await typeName('profile-a')).toBe(true);
    expect(await press('dialog[open]', 'Create and sync')).toBe(true);
    expect(
      await sees(async () => (await linkedName()) === 'profile-a.json'),
    ).toBe(true);
    expect(await fileRuleNames('profile-a.json')).toEqual(['First']);
  });

  test('a name another profile already uses is merged, not overwritten', async () => {
    await startUnlinked([first], ['shared.json']);
    await browser.evaluate(
      control,
      `(async () => {
        const dir = await navigator.storage.getDirectory();
        const writable = await (await dir.getFileHandle('shared.json', { create: true })).createWritable();
        await writable.write(${JSON.stringify(JSON.stringify({ version: 1, rules: [second] }))});
        await writable.close();
      })()`,
    );

    expect(await press('.sync-panel', 'New file…')).toBe(true);
    expect(await typeName('shared')).toBe(true);
    expect(await press('dialog[open]', 'Create and sync')).toBe(true);
    expect(await press('dialog[open]', 'Sync with it')).toBe(true);
    expect(await press('dialog[open]', 'Merge')).toBe(true);
    expect(await sees(async () => (await linkedName()) === 'shared.json')).toBe(
      true,
    );
    expect(await storedRuleNames()).toEqual(['Second', 'First']);
    expect(await fileRuleNames('shared.json')).toEqual(['Second', 'First']);
  });

  async function reachesFile(name: string): Promise<boolean> {
    await browser.evaluate(
      control,
      `chrome.storage.local.set({ rules: ${JSON.stringify([first, second])} })`,
    );

    return sees(
      async () => (await fileRuleNames(name)).join() === 'First,Second',
    );
  }

  test('a file made in a picked folder is renamed in place', async () => {
    await startUnlinked(
      [first],
      ['in-place.json', 'renamed.json', 'taken.json'],
    );
    await browser.evaluate(
      control,
      `navigator.storage.getDirectory().then((dir) => dir.getFileHandle('taken.json', { create: true }))`,
    );

    expect(await press('.sync-panel', 'New file…')).toBe(true);
    expect(await typeName('in-place')).toBe(true);
    expect(await press('dialog[open]', 'Create and sync')).toBe(true);
    expect(
      await sees(async () => (await linkedName()) === 'in-place.json'),
    ).toBe(true);

    expect(await pressInMenu('Rename…')).toBe(true);
    expect(await typeName('taken')).toBe(true);
    expect(await press('dialog[open]', 'Rename')).toBe(true);
    expect(
      await sees(async () =>
        browser
          .evaluate(
            control,
            `document.querySelector('dialog[open] .dialog-error')?.textContent ?? ''`,
          )
          .then(
            (text) =>
              typeof text === 'string' && text.includes('already has a file'),
          ),
      ),
    ).toBe(true);

    expect(await typeName('renamed')).toBe(true);
    expect(await press('dialog[open]', 'Rename')).toBe(true);
    expect(
      await sees(async () => (await linkedName()) === 'renamed.json'),
    ).toBe(true);
    expect(await fileRuleNames('renamed.json')).toEqual(['First']);
    expect(await fileRuleNames('in-place.json')).toEqual([]);
    expect(await reachesFile('renamed.json')).toBe(true);
  });

  test('a file linked on its own is renamed through the save window', async () => {
    await startUnlinked([], ['saved-as.json']);
    await link([first]);
    // Chrome's save window, answering with a new file next to the old one.
    await browser.evaluate(
      control,
      `window.showSaveFilePicker = () =>
        navigator.storage.getDirectory().then((dir) => dir.getFileHandle('saved-as.json', { create: true }))`,
    );

    expect(await pressInMenu('Rename…')).toBe(true);
    expect(
      await sees(async () => (await linkedName()) === 'saved-as.json'),
    ).toBe(true);
    expect(await fileRuleNames('saved-as.json')).toEqual(['First']);
    expect(
      await browser.evaluate(
        control,
        `navigator.storage.getDirectory().then((dir) => dir.getFileHandle(${JSON.stringify(FILE_NAME)})).then(() => 'kept', () => 'deleted')`,
      ),
    ).toBe('deleted');
    expect(await reachesFile('saved-as.json')).toBe(true);
  });

  test('the options page shows the link, and stopping leaves the file alone', async () => {
    await link([first, second]);

    expect(
      await sees(async () =>
        browser
          .evaluate(
            control,
            `document.querySelector('.sync-panel')?.textContent ?? ''`,
          )
          .then(
            (text) =>
              typeof text === 'string' &&
              text.includes(`Synced with ${FILE_NAME}`),
          ),
      ),
    ).toBe(true);

    expect(await press('.sync-panel', 'Sync now')).toBe(true);
    expect(
      await sees(async () =>
        browser
          .evaluate(
            control,
            `document.querySelector('.sync-panel [role="status"]')?.textContent ?? ''`,
          )
          .then(
            (text) =>
              typeof text === 'string' &&
              text.includes('Checked the file just now'),
          ),
      ),
    ).toBe(true);

    await browser.evaluate(control, `window.confirm = () => true`);
    expect(await pressInMenu('Stop syncing')).toBe(true);

    expect(
      await sees(async () =>
        browser
          .evaluate(
            control,
            `chrome.storage.local.get('fileSync').then((stored) => stored.fileSync.linked)`,
          )
          .then((linked) => linked === false),
      ),
    ).toBe(true);
    expect(await fileRuleNames()).toEqual(['First', 'Second']);
  });
});
