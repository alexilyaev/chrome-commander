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
  boolean,
  type InferOutput,
  number,
  object,
  parse,
  string,
} from 'valibot';
import type { Rule, RuleInput } from '../../src/shared/rule-schema';
import { EMPTY_LIBRARY, readScript } from '../../src/shared/scripts';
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
  '/close-me-csp':
    '<h1>Sign-in complete</h1><p>You can close this tab now.</p>',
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
    actions: [{ kind: 'close-tab', showCountdown: false }],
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
            headers: {
              'content-type': 'text/html',
              ...(pathname === '/close-me-csp' && {
                'content-security-policy':
                  "default-src 'none'; style-src 'none'",
              }),
            },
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

  test('shows a 3s countdown by default (even under strict CSP), independent of delayMs and Wait, and skips it when turned off', async () => {
    await seed([
      closeOnText('/close-me-csp', {
        actions: [{ kind: 'close-tab' }],
      }),
    ]);

    const tab = await browser.open(`${base}/close-me-csp`);
    let initialText = '';
    let hostPosition = '';

    const shown = await waitFor(async () => {
      const probe = await browser
        .evaluate(
          tab,
          `(() => {
            const host = document.querySelector('chrome-commander-countdown');
            const label = host?.shadowRoot?.querySelector('.label')?.textContent ?? '';
            const position = host ? getComputedStyle(host).position : '';

            return JSON.stringify({ label, position });
          })()`,
        )
        .catch(() => '');

      if (probe === '') {
        return false;
      }

      const parsed = parse(
        object({ label: string(), position: string() }),
        JSON.parse(parse(string(), probe)),
      );

      initialText = parsed.label;
      hostPosition = parsed.position;

      return /^Closing tab in [1-3]s$/.test(initialText);
    }, CLOSE_TIMEOUT_MS);

    expect(shown).toBe(true);
    expect(hostPosition).toBe('fixed');
    expect(await closes(tab)).toBe(true);

    const [defaultEntry] = await settledActivity();

    expect(defaultEntry?.steps.map((step) => step.text)).toEqual([
      'Conditions met: page contains "you can close this tab"',
      'countdown 3 s',
      'close the tab',
    ]);

    // Preceding Wait runs before the independent close countdown begins.
    await seed([
      closeOnText('/close-me', {
        actions: [
          { kind: 'wait', ms: 1000 },
          { kind: 'close-tab', showCountdown: true, countdownSeconds: 2 },
        ],
      }),
    ]);

    const waited = await browser.open(`${base}/close-me`);

    await Bun.sleep(400);
    const duringWait = await browser
      .evaluate(
        waited,
        `document.querySelector('chrome-commander-countdown') !== null`,
      )
      .catch(() => false);

    expect(duringWait).toBe(false);

    const afterWait = await waitFor(async () => {
      const label = await browser
        .evaluate(
          waited,
          `document.querySelector('chrome-commander-countdown')?.shadowRoot?.querySelector('.label')?.textContent ?? ''`,
        )
        .catch(() => '');

      return /^Closing tab in [12]s$/.test(String(label));
    }, CLOSE_TIMEOUT_MS);

    expect(afterWait).toBe(true);
    expect(await closes(waited)).toBe(true);

    const [waitedEntry] = await settledActivity();

    expect(waitedEntry?.steps.map((step) => step.text)).toEqual([
      'Conditions met: page contains "you can close this tab"',
      'wait 1000 ms',
      'countdown 2 s',
      'close the tab',
    ]);

    // When turned off, delayMs still applies with no countdown overlay.
    await seed([
      closeOnText('/close-me', {
        delayMs: 1200,
        actions: [{ kind: 'close-tab', showCountdown: false }],
      }),
    ]);

    const quiet = await browser.open(`${base}/close-me`);

    await Bun.sleep(500);
    const hasOverlay = await browser
      .evaluate(
        quiet,
        `document.querySelector('chrome-commander-countdown') !== null`,
      )
      .catch(() => false);

    expect(hasOverlay).toBe(false);
    expect(await closes(quiet)).toBe(true);
  });

  test('shows the close countdown after a click navigates to another page, without a Wait step', async () => {
    await seed([
      makeRule({
        urlPattern: `${base}/submit`,
        conditions: [{ kind: 'selector', selector: '#confirm', negate: false }],
        actions: [
          { kind: 'click', selector: '#confirm' },
          { kind: 'close-tab', showCountdown: true, countdownSeconds: 2 },
        ],
      }),
    ]);

    const tab = await browser.open(`${base}/submit`);
    const shownOnTarget = await waitFor(async () => {
      const state = await browser
        .evaluate(
          tab,
          `JSON.stringify({
            path: location.pathname,
            label: document.querySelector('chrome-commander-countdown')?.shadowRoot?.querySelector('.label')?.textContent ?? '',
          })`,
        )
        .catch(() => '');

      if (state === '') {
        return false;
      }

      const parsed = parse(
        object({ path: string(), label: string() }),
        JSON.parse(parse(string(), state)),
      );

      return (
        parsed.path === '/keep' && /^Closing tab in [12]s$/.test(parsed.label)
      );
    }, CLOSE_TIMEOUT_MS);

    expect(shownOnTarget).toBe(true);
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
          { kind: 'close-tab', showCountdown: false },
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
        const countdownSelect = document.querySelector('select[aria-label="Close tab countdown"]');
        const secondsInput = document.querySelector('input[aria-label="Seconds to count down"]');
        const defaultCountdown = countdownSelect?.value ?? '';
        const defaultSeconds = secondsInput?.value ?? '';

        set('Seconds to count down', '5');
        save();
        await settle();

        const afterCustomSeconds = await chrome.storage.local.get('rules');
        const savedWithCountdown = afterCustomSeconds.rules.at(-1)?.actions[0];

        const selectAfterSave = document.querySelector('select[aria-label="Close tab countdown"]');
        selectAfterSave.value = 'hide';
        selectAfterSave.dispatchEvent(new Event('change', { bubbles: true }));
        const secondsHidden = document.querySelector('input[aria-label="Seconds to count down"]') === null;
        save();
        await settle();

        const stored = await chrome.storage.local.get('rules');

        return JSON.stringify({
          problems,
          defaultCountdown,
          defaultSeconds,
          savedWithCountdown,
          secondsHidden,
          savedShowCountdown: stored.rules.at(-1)?.actions[0]?.showCountdown,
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
      defaultCountdown: 'show',
      defaultSeconds: '3',
      savedWithCountdown: {
        kind: 'close-tab',
        showCountdown: true,
        countdownSeconds: 5,
      },
      secondsHidden: true,
      savedShowCountdown: false,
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

  test('clicking a rule in the sidebar keeps the sidebar scroll position', async () => {
    const many = Array.from({ length: 18 }, (_unused, index) =>
      makeRule({
        id: `scroll-rule-${index + 1}`,
        name: `Scroll rule ${index + 1}`,
      }),
    );

    await seed(many);
    await waitFor(
      async () =>
        (await browser.evaluate(
          control,
          `document.querySelectorAll('.rule-item').length`,
        )) === many.length,
      CLOSE_TIMEOUT_MS,
    );

    const result = await browser.evaluate(
      control,
      `(async () => {
        const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
        const list = document.querySelector('.rule-list');

        list.scrollTop = 300;
        const before = list.scrollTop;
        const items = [...document.querySelectorAll('.rule-item')];
        const target = items[14];

        target.click();
        const sameList = document.querySelector('.rule-list') === list;
        const afterClick = list.scrollTop;
        const editorName = document.querySelector('[aria-label="Rule name"]')?.value ?? '';
        const selectedIds = [...document.querySelectorAll('.rule-item.is-selected')].map((item) => item.dataset.ruleId);

        target.querySelector('.switch input').click();
        await settle();
        const afterToggle = document.querySelector('.rule-list')?.scrollTop ?? -1;

        return JSON.stringify({
          before,
          sameList,
          afterClick,
          editorName,
          selectedIds,
          afterToggle,
        });
      })()`,
    );

    const parsed = parse(
      object({
        before: number(),
        sameList: boolean(),
        afterClick: number(),
        editorName: string(),
        selectedIds: array(string()),
        afterToggle: number(),
      }),
      JSON.parse(parse(string(), result)),
    );

    expect(parsed.before).toBeGreaterThan(0);
    expect(parsed.sameList).toBe(true);
    expect(parsed.afterClick).toBe(parsed.before);
    expect(parsed.editorName).toBe('Scroll rule 15');
    expect(parsed.selectedIds).toEqual(['scroll-rule-15']);
    expect(parsed.afterToggle).toBe(parsed.before);

    // Reloading the page returns the sidebar to the exact same scroll position.
    await browser.evaluate(control, 'window.stale = true; location.reload()');

    const reloaded = await waitFor(async () => {
      const state = await browser
        .evaluate(
          control,
          `window.stale ? '' : JSON.stringify({
            count: document.querySelectorAll('.rule-item').length,
            scrollTop: document.querySelector('.rule-list')?.scrollTop ?? -1,
            selected: document.querySelector('.rule-item.is-selected')?.dataset.ruleId ?? '',
          })`,
        )
        .catch(() => '');

      if (state === '') {
        return false;
      }

      const after = parse(
        object({ count: number(), scrollTop: number(), selected: string() }),
        JSON.parse(parse(string(), state)),
      );

      return (
        after.count === many.length &&
        after.selected === 'scroll-rule-15' &&
        after.scrollTop === parsed.before
      );
    }, CLOSE_TIMEOUT_MS);

    expect(reloaded).toBe(true);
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

describe('user scripts', () => {
  async function until(tab: string, expression: string): Promise<void> {
    const ready = await waitFor(
      async () =>
        (await browser.evaluate(tab, expression).catch(() => false)) === true,
      CLOSE_TIMEOUT_MS,
    );

    if (!ready) {
      throw new Error(
        `Waiting for ${expression}. Options show ${String(await browser.evaluate(control, 'document.body?.innerText'))}`,
      );
    }
  }

  test('navigates a large script library by filename and retains drafts across history', async () => {
    const tab = await browser.open(
      `chrome-extension://${browser.extensionId}/options.html`,
    );
    const evaluate = (expression: string) => browser.evaluate(tab, expression);
    const last = 'Z #50% & שלום.ts';
    const hash = `#script=${encodeURIComponent(last)}`;
    const scripts = Array.from({ length: 120 }, (_, i) =>
      readScript(
        i === 119 ? last : `file-${i}.ts`,
        `export const metadata = {name:'Script ${i}',matches:['https://example.com/${i}/*']};`,
      ),
    );
    const library = { ...EMPTY_LIBRARY, scripts };
    const selected =
      'document.querySelector(".script-link[aria-current=page] .script-file")?.textContent';
    const input = 'document.querySelector(".script-code textarea")';

    try {
      await until(tab, '!!document.querySelector(".sidebar")');
      await evaluate(
        `chrome.storage.local.set({scripts:${JSON.stringify(library)}})`,
      );
      await evaluate('location.hash="scripts"');
      await until(
        tab,
        `location.hash==="#script=file-0.ts" && ${selected}==="file-0.ts"`,
      );
      expect(
        await evaluate(
          'document.querySelectorAll(".script-code textarea").length',
        ),
      ).toBe(1);
      expect(
        await evaluate(
          'document.querySelector(".script-sidebar").getBoundingClientRect().left',
        ),
      ).toBe(0);
      await evaluate(`{
        const search=document.querySelector('[aria-label="Filter scripts"]');
        search.focus();
        search.value="example.com/119/";
        search.dispatchEvent(new Event('input'));
      }`);
      await until(
        tab,
        'document.querySelectorAll(".script-link:not([hidden])").length===1 && document.activeElement.type==="search"',
      );
      await evaluate(
        'document.querySelector(".script-link:not([hidden])").click()',
      );
      await until(
        tab,
        `location.hash===${JSON.stringify(hash)} && ${selected}===${JSON.stringify(last)}`,
      );
      await evaluate('location.reload()').catch(() => undefined);
      await until(
        tab,
        `${selected}===${JSON.stringify(last)} && ${input}?.value.includes("Script 119") && document.querySelector(".script-list").scrollTop>0`,
      );
      await evaluate(`{
        const input=${input};
        input.value+="\\n".repeat(80)+" // draft";
        input.dispatchEvent(new Event("input"));
        input.setSelectionRange(2, 9);
        input.scrollTop=125;
        history.back();
      }`);
      await until(
        tab,
        `${selected}==="file-0.ts" && ${input}?.value.includes("Script 0")`,
      );
      expect(
        await evaluate(
          'document.querySelectorAll(".script-link.is-dirty").length',
        ),
      ).toBe(1);
      await evaluate('history.forward()');
      await until(
        tab,
        `${selected}===${JSON.stringify(last)} && ${input}?.value.endsWith("// draft")`,
      );
      await until(
        tab,
        `${input}.selectionStart===2 && ${input}.selectionEnd===9 && ${input}.scrollTop===125 && document.querySelector('.script-code pre').scrollTop===125`,
      );
      await evaluate(
        'chrome.storage.local.get("scripts").then(({scripts})=>{ scripts.scripts.pop(); return chrome.storage.local.set({scripts}) })',
      );
      await until(
        tab,
        `document.body.innerText.includes('folder changed') && ${input}.value.endsWith('// draft')`,
      );
      await evaluate('document.querySelector(".script-editor button").click()');
      await until(
        tab,
        '!document.querySelector(".script-link.is-dirty") && location.hash==="#script=file-0.ts"',
      );
      await evaluate('location.hash="script=gone.ts"');
      await until(
        tab,
        `location.hash==="#script=file-0.ts" && ${selected}==="file-0.ts"`,
      );

      // Scrolling the Scripts sidebar, selecting a visible item, and reloading
      // restores the exact sidebar scroll position.
      const beforeScriptScroll = parse(
        number(),
        await evaluate(`(() => {
          const list = document.querySelector('.script-list');
          list.scrollTop = 600;
          const top = list.scrollTop;
          const box = list.getBoundingClientRect();
          const mid = [...list.querySelectorAll('.script-link')].find((link) => {
            const rect = link.getBoundingClientRect();
            return rect.top >= box.top && rect.bottom <= box.bottom;
          });
          mid.click();
          return list.scrollTop;
        })()`),
      );

      expect(beforeScriptScroll).toBeGreaterThan(0);
      await evaluate('window.stale = true; location.reload()').catch(
        () => undefined,
      );
      await until(
        tab,
        `!window.stale && document.querySelectorAll('.script-link').length > 10 && document.querySelector('.script-list')?.scrollTop === ${beforeScriptScroll}`,
      );
    } finally {
      await evaluate('chrome.storage.local.remove("scripts")');
      await browser.closeTab(tab);
    }
  });

  test('highlights the selected script and keeps the exact source in both themes', async () => {
    const tab = await browser.open(
      `chrome-extension://${browser.extensionId}/options.html`,
    );
    const source = 'const link: Element = await cc.waitForElement("<a>");';
    const script = readScript('watch.ts', source);
    const library = { ...EMPTY_LIBRARY, scripts: [script] };
    const evaluate = (expression: string) => browser.evaluate(tab, expression);
    const keywords = 'CSS.highlights.get("script-keyword")?.size';
    const color =
      'getComputedStyle(document.querySelector("pre"), "::highlight(script-keyword)").color';

    try {
      await until(tab, '!!document.querySelector(".sidebar")');
      await evaluate(`window.requests = 0;
        const send = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function(...args) {
          window.requests++;
          return send.apply(this, args);
        };
        chrome.storage.local.set({scripts: ${JSON.stringify(library)}})`);
      expect(await evaluate('window.requests')).toBe(0);
      await browser.setColorScheme(tab, 'light');
      await evaluate('location.hash = "scripts"');
      await until(tab, 'location.hash === "#script=watch.ts"');
      await until(tab, 'CSS.highlights.get("script-type")?.size === 1');
      expect(await evaluate('document.querySelector("pre").textContent')).toBe(
        source,
      );
      expect(
        await evaluate('document.querySelector("pre").childElementCount'),
      ).toBe(0);
      const light = await evaluate(color);

      await browser.setColorScheme(tab, 'dark');
      await until(tab, `${color} !== ${JSON.stringify(light)}`);
      await evaluate('location.hash = "activity"');
      await until(tab, `${keywords} === 0`);
      await evaluate('history.back()');
      await until(tab, `${keywords} > 0`);
      expect(await evaluate('window.requests')).toBe(1);

      // Capture the visible token during input, before a worker reply can
      // conceal a frame of plain text. Both edits shift its offsets.
      await evaluate(`{
        const input = document.querySelector('.script-code textarea');
        const typeText = () => [...CSS.highlights.get('script-type')].map(
          r => r.startContainer.data.slice(r.startOffset, r.endOffset)
        );
        window.duringInput = [];
        for (const text of ['// editing\\n', '// test\\n']) {
          input.value = text + ${JSON.stringify(source)};
          input.dispatchEvent(new Event('input', { bubbles: true }));
          window.duringInput.push(typeText());
        }
      }`);
      await until(tab, 'CSS.highlights.get("script-comment")?.size === 1');
      expect(await evaluate('window.duringInput')).toEqual([
        ['Element'],
        ['Element'],
      ]);
      expect(await evaluate('CSS.highlights.get("script-type").size')).toBe(1);
      expect(await evaluate('window.requests')).toBe(2);
      await evaluate(`{
        const input = document.querySelector('.script-code textarea');
        input.value = ${JSON.stringify(source)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }`);
      await until(
        tab,
        'window.requests === 3 && CSS.highlights.get("script-type")?.size === 1',
      );
      await evaluate('chrome.storage.local.remove("scripts")');
      await until(
        tab,
        'CSS.highlights.get("script-type")?.size === 0 && document.querySelector("#example") && CSS.highlights.get("script-property")?.size === 4',
      );
      expect(await evaluate('window.requests')).toBe(4);
    } finally {
      await evaluate('chrome.storage.local.remove("scripts")');
      await browser.closeTab(tab);
    }
  });

  test('toggles comments and deletes script lines with native undo', async () => {
    const tab = await browser.open(
      `chrome-extension://${browser.extensionId}/options.html`,
    );
    const evaluate = (expression: string) => browser.evaluate(tab, expression);
    const source = 'first();\n  second();\nthird();';
    const library = {
      ...EMPTY_LIBRARY,
      scripts: [readScript('comments.ts', source)],
    };

    try {
      await until(tab, '!!document.querySelector(".sidebar")');
      await evaluate(
        `chrome.storage.local.set({scripts: ${JSON.stringify(library)}})`,
      );
      await evaluate('location.hash = "scripts"');
      await until(tab, 'location.hash === "#script=comments.ts"');
      await evaluate(`{
        window.editor = document.querySelector('.script-code textarea');
        window.toggleComment = () => editor.dispatchEvent(new KeyboardEvent('keydown', {
          key: '/', metaKey: true, bubbles: true, cancelable: true,
        }));
        editor.focus();
        editor.setSelectionRange(14, 14);
        toggleComment();
      }`);
      await until(
        tab,
        `editor.value === ${JSON.stringify(source.replace('second', '// second'))} &&
        editor.selectionStart === 17 && editor.selectionEnd === 17 &&
        document.querySelector('.script-link.is-dirty') &&
        CSS.highlights.get('script-comment')?.size === 1`,
      );
      await evaluate('toggleComment()');
      await until(
        tab,
        `editor.value === ${JSON.stringify(source)} && editor.selectionStart === 14 &&
        !document.querySelector('.script-link.is-dirty')`,
      );
      await evaluate(
        'editor.setSelectionRange(0, 21, "backward"); toggleComment()',
      );
      await until(
        tab,
        `editor.value === ${JSON.stringify('// first();\n//   second();\nthird();')} &&
        editor.selectionDirection === "backward" && editor.selectionEnd === 27`,
      );
      await evaluate('document.execCommand("undo")');
      await until(
        tab,
        `editor.value === ${JSON.stringify(source)} && !document.querySelector('.script-link.is-dirty')`,
      );
      await evaluate(`{
        editor.setSelectionRange(0, 21);
        editor.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'K', metaKey: true, shiftKey: true, bubbles: true, cancelable: true,
        }));
      }`);
      await until(
        tab,
        `editor.value === "third();" && editor.selectionStart === 0 &&
        editor.selectionEnd === 0 && !!document.querySelector('.script-link.is-dirty')`,
      );
      await evaluate('document.execCommand("undo")');
      await until(
        tab,
        `editor.value === ${JSON.stringify(source)} && !document.querySelector('.script-link.is-dirty')`,
      );
    } finally {
      await evaluate('chrome.storage.local.remove("scripts")');
      await browser.closeTab(tab);
    }
  });

  test('creates the example once, edits in place and protects external changes', async () => {
    await browser.evaluate(
      control,
      'chrome.storage.local.remove("scriptsFolderPrompted")',
    );
    const tab = await browser.open(
      `chrome-extension://${browser.extensionId}/options.html#scripts`,
    );
    const evaluate = (expression: string) => browser.evaluate(tab, expression);
    const click = (label: string) =>
      evaluate(
        `[...document.querySelectorAll('.app-scripts button')].find(b => b.textContent === '${label}').click()`,
      );
    const edit = (value: string) =>
      evaluate(`{
      const input = document.querySelector('.script-code textarea');
      input.focus();
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }`);
    const source = 'document.querySelector(".script-code textarea").value';

    try {
      await until(tab, '!!document.querySelector("#example")');
      await evaluate(`(async () => {
        const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('editing', {create:true});
        window.showDirectoryPicker = () => Promise.resolve(folder);
        window.file = () => folder.getFileHandle('YouTube.ts');
        window.readSource = async () => (await (await file()).getFile()).text();
      })()`);
      const initial = parse(string(), await evaluate(source));

      await until(
        tab,
        'document.querySelector("dialog[open] .dialog-title")?.textContent === "Choose a scripts folder"',
      );
      await evaluate(
        'document.querySelector("dialog .button-primary").click()',
      );
      await until(
        tab,
        "location.hash === '#script=YouTube.ts' && !!document.querySelector('.script-link[aria-current]')",
      );
      expect(await evaluate('readSource()')).toBe(initial);
      expect(
        await evaluate(`(async()=>{
        const dir=await window.showDirectoryPicker();
        const read=async name=>(await (await dir.getFileHandle(name)).getFile()).text();
        return JSON.parse(await read('tsconfig.json')).compilerOptions.isolatedModules && (await read('chrome-commander.d.ts')).includes('waitForElement');
      })()`),
      ).toBe(true);
      await edit('invalid {');
      await click('Save');
      await until(
        tab,
        '!!document.querySelector(".script-editor .script-error")?.textContent',
      );
      expect(await evaluate('readSource()')).toBe(initial);
      const updated = `${initial.replace('YouTube distractions', 'Edited script')}\n// new comment`;

      await edit(updated);
      await until(tab, 'CSS.highlights.get("script-comment")?.size === 1');
      await evaluate(
        `document.querySelector('.script-sidebar input').dispatchEvent(new KeyboardEvent('keydown', {key:'s', metaKey:true}))`,
      );
      await until(
        tab,
        'document.querySelector(".script-head h3")?.textContent === "Edited script"',
      );
      expect(await evaluate('readSource()')).toBe(updated);
      expect(await evaluate('location.hash')).toBe('#script=YouTube.ts');
      await edit(initial);
      const external = `${updated}\n// from another editor`;

      await evaluate(`(async () => {
        const writer = await (await file()).createWritable();
        await writer.write(${JSON.stringify(external)});
        await writer.close();
      })()`);
      expect(
        await evaluate(`(() => {
          const button = [...document.querySelectorAll('.script-folder button')]
            .find(b => b.textContent === 'Sync now');
          window.syncStarted = performance.now();
          button.click();
          return button.textContent === 'Syncing…' && button.ariaDisabled === 'true';
        })()`),
      ).toBe(true);
      await until(tab, 'document.body.innerText.includes("folder changed")');
      await until(
        tab,
        `[...document.querySelectorAll('.script-folder button')].some(
          b => b.textContent === 'Sync now' && b.ariaDisabled !== 'true'
        )`,
      );
      expect(await evaluate('performance.now() - syncStarted >= 400')).toBe(
        true,
      );
      expect(await evaluate(source)).toBe(initial);
      await click('Save');
      await until(
        tab,
        'document.querySelector(".script-editor .script-error")?.textContent.includes("changed")',
      );
      expect(await evaluate('readSource()')).toBe(external);
      expect(await evaluate(source)).toBe(initial);
      await click('Discard');
      await until(tab, `${source} === ${JSON.stringify(external)}`);
      await click('Disconnect');
      await until(tab, '!!document.querySelector("#example")');
      await edit(`${initial}\n// unsaved`);
      await click('Save to folder…');
      await until(
        tab,
        'document.querySelector(".script-editor .script-error")?.textContent.includes("already exists")',
      );
      expect(await evaluate('readSource()')).toBe(external);
      await click('Discard');
    } finally {
      await browser.closeTab(tab);
    }
  });

  test('creates named TypeScript drafts, keeps them across navigation and writes only on Save', async () => {
    const tab = await browser.open(
      `chrome-extension://${browser.extensionId}/options.html#scripts`,
    );
    const evaluate = (expression: string) => browser.evaluate(tab, expression);
    const click = (label: string) =>
      evaluate(
        `[...document.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(label)}).click()`,
      );
    const enterTitle = async (title: string, expected: string) => {
      await until(
        tab,
        '!!document.querySelector(\'dialog[open] input[aria-label="Title"]\')',
      );
      expect(
        await evaluate('document.querySelectorAll("dialog input").length'),
      ).toBe(1);
      expect(
        await evaluate(
          'document.querySelector("dialog .button-primary").disabled',
        ),
      ).toBe(true);
      await evaluate(`{
        const input=document.querySelector('dialog input');
        input.value=${JSON.stringify(title)};
        input.dispatchEvent(new Event('input'));
      }`);

      expect(
        await evaluate(
          "document.querySelector('dialog').innerText.includes('Use TypeScript')",
        ),
      ).toBe(false);
      await until(
        tab,
        `document.querySelector('dialog output').value===${JSON.stringify(expected)}`,
      );
      await click('Create draft');
    };
    const input = 'document.querySelector(".script-code textarea")';

    try {
      await until(tab, '!!document.querySelector("#example")');
      await evaluate(`(async()=>{
        const folder=await (await navigator.storage.getDirectory()).getDirectoryHandle('creating',{create:true});
        window.showDirectoryPicker=async()=>folder;
        window.names=async()=> (await Array.fromAsync(folder.keys())).sort();
        window.read=async name=>(await (await folder.getFileHandle(name)).getFile()).text();
      })()`);
      await click('+ New script');
      await enterTitle('Test #1', 'test-1.ts');
      await until(
        tab,
        `location.hash==='#script=test-1.ts' && document.activeElement===${input}`,
      );
      expect(await evaluate(`window.getSelection().toString()`)).toBe(
        'https://example.com/*',
      );
      await evaluate(`{
        const input=${input};
        input.value+='const title: string = document.title;';
        input.dispatchEvent(new Event('input'));
      }`);
      const source = await evaluate(`${input}.value`);

      expect(await evaluate('names()')).toEqual([]);
      await click('Save to folder…');
      await until(
        tab,
        `document.querySelector('.script-state')?.textContent!=='New' && !!document.querySelector('[aria-label="Disable test-1.ts"]')`,
      );
      expect(await evaluate('names()')).toEqual([
        'chrome-commander.d.ts',
        'test-1.ts',
        'tsconfig.json',
      ]);
      expect(await evaluate('read("test-1.ts")')).toBe(source);
      expect(
        await evaluate('document.querySelector(".script-name").textContent'),
      ).toBe('Test #1');
      await click('+ New script');
      await enterTitle('USD/ILS', 'usd-ils.ts');
      await until(
        tab,
        `location.hash==='#script=usd-ils.ts' && ${input}.value.includes('name: "USD/ILS"')`,
      );
      expect(await evaluate('names()')).toEqual([
        'chrome-commander.d.ts',
        'test-1.ts',
        'tsconfig.json',
      ]);
      await evaluate(`document.querySelector('.script-link').click()`);
      await until(
        tab,
        `location.hash==='#script=test-1.ts' && ${input}.value.includes('const title: string')`,
      );
      await evaluate('history.back()');
      await until(
        tab,
        `location.hash==='#script=usd-ils.ts' && document.querySelector('.script-link[aria-current] .script-state')?.textContent==='New'`,
      );
      await evaluate(`(async()=>{
        const folder=await window.showDirectoryPicker();
        const external=await folder.getFileHandle("usd-ils.ts",{create:true});
        const writer=await external.createWritable();
        await writer.write("// external");
        await writer.close();
      })()`);
      await click('Save');
      await until(
        tab,
        `location.hash==='#script=usd-ils-2.ts' && !!document.querySelector('[aria-label="Disable usd-ils-2.ts"]')`,
      );
      expect(await evaluate('read("usd-ils.ts")')).toBe('// external');
      expect(await evaluate('read("usd-ils-2.ts")')).toContain(
        'name: "USD/ILS"',
      );
      expect(await evaluate('read("test-1.ts")')).toBe(source);
      await click('+ New script');
      await enterTitle('USD & ILS', 'usd-ils-3.ts');
      await until(tab, `location.hash==='#script=usd-ils-3.ts'`);
      await click('Discard');
      await until(
        tab,
        `document.querySelectorAll('.script-link').length===3 && location.hash!=='#script=usd-ils-3.ts'`,
      );
      expect(await evaluate('names()')).toEqual([
        'chrome-commander.d.ts',
        'test-1.ts',
        'tsconfig.json',
        'usd-ils-2.ts',
        'usd-ils.ts',
      ]);
      await click('Disconnect');
      await until(tab, '!!document.querySelector("#example")');
    } finally {
      await browser.closeTab(tab);
    }
  });

  test('confirms file deletion, protects newer versions and selects a neighbor', async () => {
    const tab = await browser.open(
      `chrome-extension://${browser.extensionId}/options.html#scripts`,
    );
    const evaluate = (expression: string) => browser.evaluate(tab, expression);
    const click = (label: string) =>
      evaluate(
        `[...document.querySelectorAll('.app-scripts button')].find(b => b.textContent === '${label}').click()`,
      );
    const input = 'document.querySelector(".script-code textarea")';

    try {
      await until(tab, '!!document.querySelector("#example")');
      await evaluate(`(async () => {
        const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('deletion', {create:true});
        window.showDirectoryPicker = async () => folder;
        window.write = async (name, source) => {
          const file = await folder.getFileHandle(name, {create:true});
          const writer = await file.createWritable();
          await writer.write(source);
          await writer.close();
        };
        window.names = async () => (await Array.fromAsync(folder.keys())).sort();
        window.confirm = message => { window.promptText = message; return false; };
        await write('tsconfig.json', '{"custom":true}');
        await write('ignore.js', 'ignored');
        for (const name of ['a.ts','b.ts','c.ts']) await write(name, 'invalid {');
      })()`);
      await click('Link folder…');
      await until(tab, 'location.hash === "#script=a.ts"');
      expect(
        await evaluate(`(async()=>{
        const dir=await window.showDirectoryPicker();
        return (await (await dir.getFileHandle('tsconfig.json')).getFile()).text();
      })()`),
      ).toBe('{"custom":true}');
      await evaluate('location.hash = "script=b.ts"');
      await until(
        tab,
        '!!document.querySelector(\'[aria-label="Delete b.ts"]\')',
      );
      await evaluate(`{
        const input = ${input};
        input.value = 'draft';
        input.dispatchEvent(new Event('input'));
      }`);
      await click('Delete');
      await until(
        tab,
        'window.promptText?.includes("b.ts") && window.promptText.includes("unsaved")',
      );
      expect(await evaluate('names()')).toEqual([
        'a.ts',
        'b.ts',
        'c.ts',
        'chrome-commander.d.ts',
        'ignore.js',
        'tsconfig.json',
      ]);
      expect(await evaluate(`${input}.value`)).toBe('draft');

      await evaluate(
        'window.confirm = () => true; write("b.ts", "replacement")',
      );
      await click('Delete');
      await until(tab, 'document.body.innerText.includes("script changed")');
      expect(await evaluate(`${input}.value`)).toBe('draft');
      await click('Discard');
      await until(tab, `${input}?.value === "replacement"`);
      await evaluate(`{
        const input = ${input};
        input.value = 'second draft';
        input.dispatchEvent(new Event('input'));
      }`);
      await click('Delete');
      await until(
        tab,
        'location.hash === "#script=c.ts" && !document.querySelector(".script-link.is-dirty")',
      );
      expect(await evaluate('names()')).toEqual([
        'a.ts',
        'c.ts',
        'chrome-commander.d.ts',
        'ignore.js',
        'tsconfig.json',
      ]);
      await click('Delete');
      await until(
        tab,
        'location.hash === "#script=a.ts" && document.querySelectorAll(".script-link").length === 1',
      );
      expect(await evaluate('names()')).toEqual([
        'a.ts',
        'chrome-commander.d.ts',
        'ignore.js',
        'tsconfig.json',
      ]);
      await click('Disconnect');
      await until(tab, '!!document.querySelector("#example")');
    } finally {
      await browser.closeTab(tab);
    }
  });

  async function openScriptsWithAccess(): Promise<void> {
    await seed([]);
    await browser.evaluate(
      control,
      'chrome.storage.local.set({scriptsFolderPrompted:true})',
    );

    if (await browser.evaluate(control, '!!chrome.userScripts')) {
      await browser.evaluate(control, 'location.hash = "scripts"');
      await until(control, "document.body?.innerText.includes('Link folder…')");

      return;
    }
    const details = await browser.open(
      `chrome://extensions/?id=${browser.extensionId}`,
    );
    const toggle = `document.querySelector('extensions-manager')?.shadowRoot.querySelector('extensions-detail-view')?.shadowRoot.querySelector('#allow-user-scripts')`;

    await until(
      details,
      `Boolean(${toggle}?.shadowRoot.querySelector("cr-toggle"))`,
    );
    await browser.evaluate(
      details,
      `${toggle}.shadowRoot.querySelector("cr-toggle").click()`,
    );
    await until(details, `${toggle}.checked === true`);
    await browser.closeTab(details);
    control = await browser.open(
      `chrome-extension://${browser.extensionId}/options.html#scripts`,
    );
    await until(control, "document.body?.innerText.includes('Link folder…')");
  }

  test('bulk actions cover filtered scripts and protect drafts and changed revisions', async () => {
    await openScriptsWithAccess();
    const evaluate = (expression: string) =>
      browser.evaluate(control, expression);
    const click = (label: string) => evaluate(`findButton('${label}').click()`);

    await evaluate(`(async () => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('bulk', {create:true});
      window.showDirectoryPicker = async () => folder;
      window.findButton = label => [...document.querySelectorAll('.app-scripts button')].find(b => b.textContent === label);
      window.writeFile = async (name, title) => {
        const file = await folder.getFileHandle(name, {create:true});
        const writer = await file.createWritable();
        await writer.write(title ? "export const metadata = { name: '" + title + "', matches: ['https://example.org/*'] };" : 'invalid {');
        await writer.close();
      };
      for (const name of ['a', 'b', 'c', 'd']) await writeFile(name + '.ts', name);
      await writeFile('invalid.ts');
    })()`);
    await click('Link folder…');
    await until(
      control,
      `location.hash === '#script=a.ts' && !findButton('Enable all').disabled && findButton('Disable all').disabled`,
    );
    await evaluate(`(async () => {
      window.editor = document.querySelector('.script-code textarea');
      editor.value = 'unsaved draft';
      editor.dispatchEvent(new Event('input'));
      const search = document.querySelector('[aria-label="Filter scripts"]');
      search.value = 'a.ts';
      search.dispatchEvent(new Event('input'));
      await writeFile('b.ts', 'Replacement');
      await writeFile('new.ts', 'New');
      findButton('Enable all').click();
    })()`);
    await until(
      control,
      `!findButton('Disable all').disabled && document.querySelector('.script-folder [role=status]').textContent.includes('2 of 6 enabled')`,
    );
    const enabledFiles = `chrome.storage.local.get('scripts').then(({scripts}) => scripts.scripts.filter(s => s.enabled).map(s => s.fileName))`;

    expect(await evaluate(enabledFiles)).toEqual(['c.ts', 'd.ts']);
    await until(
      control,
      'chrome.userScripts.getScripts().then(items => items.length === 2)',
    );
    expect(
      await evaluate(
        'document.querySelectorAll(".script-link:not([hidden])").length',
      ),
    ).toBe(1);
    await click('Disable all');
    await until(
      control,
      `!findButton('Enable all').disabled && findButton('Disable all').disabled`,
    );
    await until(
      control,
      'chrome.userScripts.getScripts().then(items => items.length === 0)',
    );
    expect(await evaluate(enabledFiles)).toEqual([]);
    expect(
      await evaluate('document.querySelector(".script-code textarea").value'),
    ).toBe('unsaved draft');
    await click('Discard');
    await until(control, '!document.querySelector(".script-link.is-dirty")');
    await click('Enable all');
    await until(
      control,
      `!findButton('Disable all').disabled && findButton('Enable all').disabled`,
    );
    expect(await evaluate(enabledFiles)).toEqual([
      'a.ts',
      'b.ts',
      'c.ts',
      'd.ts',
      'new.ts',
    ]);
    await until(
      control,
      'chrome.userScripts.getScripts().then(items => items.length === 5)',
    );
    await click('Disconnect');
    await until(control, "document.body?.innerText.includes('Link folder…')");
  });

  test('runs saved TypeScript on reload and pauses changes from outside the editor', async () => {
    await openScriptsWithAccess();
    const source = `export const metadata = {
      name: 'Test page', matches: ['http://127.0.0.1/late*'], runAt: 'document-start',
    };
    const phase: string = document.readyState;
    cc.addStyle('h1 { display: none !important }');
    const target: Element = await cc.waitForElement('p');
    target.textContent = phase;
    await cc.waitForElement('#finish');`;

    await browser.evaluate(
      control,
      `(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('scripts', { create: true });
      window.showDirectoryPicker = () => Promise.resolve(dir);
      window.writeScript = async text => {
        const file = await dir.getFileHandle('test.ts', { create: true });
        const stream = await file.createWritable();
        await stream.write(text);
        await stream.close();
      };
      await window.writeScript(${JSON.stringify(source)});
    })()`,
    );

    const click = (label: string) =>
      browser.evaluate(
        control,
        `[...document.querySelectorAll('.app-scripts button')].find(b => b.textContent === '${label}').click()`,
      );

    await click('Link folder…');
    await until(
      control,
      'Boolean(document.querySelector(\'[aria-label="Enable test.ts"]\'))',
    );
    await until(
      control,
      'chrome.userScripts.getScripts().then(items => items.length === 0)',
    );
    await click('Enable');
    const registered =
      'chrome.userScripts.getScripts().then(items => items.length)';

    await until(control, `${registered}.then(n => n === 1)`);
    const tab = await browser.open(`${base}/late?secret=hidden`);

    await until(
      tab,
      `document.querySelector('p')?.textContent === 'loading' && getComputedStyle(document.querySelector('h1')).display === 'none'`,
    );
    await browser.evaluate(control, 'chrome.action.openPopup()');
    const popup = await popupTarget();

    await until(
      popup,
      `document.querySelector('.popup-scripts:not([hidden]) .badge')?.textContent === 'Running'`,
    );
    expect(
      await browser.evaluate(
        popup,
        `document.querySelector('.popup-script-name').textContent`,
      ),
    ).toBe('Test page');
    await browser.evaluate(tab, `document.querySelector('p').id='finish'`);
    await until(
      popup,
      `document.querySelector('.popup-scripts .badge')?.textContent === 'Ran'`,
    );
    await until(
      popup,
      `document.querySelector('.popup-section:last-of-type .badge')?.textContent === 'Ran'`,
    );
    await browser
      .evaluate(popup, `document.querySelector('.popup-script-name').click()`)
      .catch(() => undefined);
    const editorUrl = `chrome-extension://${browser.extensionId}/options.html#script=test.ts`;
    const scriptEditor = await waitFor(
      async () =>
        (await browser.targets()).some(
          (target) => target.url === editorUrl && target.targetId !== control,
        ),
      CLOSE_TIMEOUT_MS,
    );

    expect(scriptEditor).toBe(true);
    const editor = (await browser.targets()).find(
      (target) => target.url === editorUrl && target.targetId !== control,
    );

    if (editor) {
      await browser.closeTab(editor.targetId);
    }
    expect(await closes(popup)).toBe(true);
    expect((await settledActivity())[0]).toMatchObject({
      ruleName: 'Test page',
      outcome: 'fired',
      url: `${base}/late`,
    });
    await browser.evaluate(
      control,
      'chrome.storage.local.set({ settings: { enabled: false } })',
    );
    await until(control, `${registered}.then(n => n === 0)`);
    await until(
      control,
      `document.querySelector('.script-state')?.textContent==='Paused'`,
    );
    // Identical URL, with the previous run still present in global activity.
    const other = await browser.open(`${base}/late?secret=hidden`);

    await until(other, '!!document.querySelector("p")');
    await browser.evaluate(control, 'chrome.action.openPopup()');
    const otherPopup = await popupTarget();

    await until(
      otherPopup,
      `!!document.querySelector('.popup-scripts[hidden] h2')`,
    );
    expect(
      await browser.evaluate(
        otherPopup,
        `document.querySelector('.popup-entry')?.innerText.includes('Test page')`,
      ),
    ).toBe(true);
    await browser.closeTab(other);
    await browser.evaluate(
      control,
      'chrome.storage.local.set({ settings: { enabled: true } })',
    );
    await until(control, `${registered}.then(n => n === 1)`);
    const saved = source
      .replace('Test page', 'Edited TypeScript')
      .replace(
        'target.textContent = phase;',
        'target.textContent = "updated";',
      );

    await browser.evaluate(
      control,
      `{
      const input = document.querySelector('.script-code textarea');
      input.value = ${JSON.stringify(saved)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }`,
    );
    await click('Save');
    await until(
      control,
      "document.querySelector('.script-head h3')?.textContent === 'Edited TypeScript' && !!document.querySelector('[aria-label=\"Disable test.ts\"]')",
    );
    expect(
      await browser.evaluate(
        control,
        `(async () => {
      const folder = await window.showDirectoryPicker();
      return (await (await folder.getFileHandle('test.ts')).getFile()).text();
    })()`,
      ),
    ).toBe(saved);
    await browser.evaluate(tab, 'location.reload()').catch(() => undefined);
    await until(tab, `document.querySelector('p')?.textContent === 'updated'`);
    await browser.evaluate(tab, `document.querySelector('p').id='finish'`);
    await until(
      control,
      "chrome.storage.local.get('activity').then(({activity}) => activity[0]?.ruleName === 'Edited TypeScript' && activity[0]?.outcome === 'fired')",
    );
    await browser.closeTab(tab);
    await browser.evaluate(
      control,
      `window.writeScript(${JSON.stringify(`${source}\n// edited`)})`,
    );
    await click('Sync now');
    await until(control, `${registered}.then(n => n === 0)`);
    await until(
      control,
      'Boolean(document.querySelector(\'[aria-label="Enable test.ts"]\'))',
    );
    // An editor can save between the last scan and clicking Enable.
    const replacement = `export const metadata = { name: 'Replacement', matches: ['http://127.0.0.1/form*'] };
      throw new Error(location.href);`;

    await browser.evaluate(
      control,
      `window.writeScript(${JSON.stringify(replacement)})`,
    );
    await click('Enable');
    await until(
      control,
      "document.querySelector('.script-head h3')?.textContent === 'Replacement'",
    );
    await until(control, `${registered}.then(n => n === 0)`);
    await click('Enable');
    await until(control, `${registered}.then(n => n === 1)`);
    const failed = await browser.open(`${base}/form?secret=hidden`);

    await until(
      control,
      "chrome.storage.local.get('activity').then(({activity}) => activity[0]?.outcome === 'failed')",
    );
    const [entry] = await activity();

    expect(entry?.ruleName).toBe('Replacement');
    expect(JSON.stringify(entry)).not.toContain('hidden');
    await browser.evaluate(control, 'chrome.storage.local.set({activity:[]})');
    await browser.evaluate(control, 'chrome.action.openPopup()');
    const failedPopup = await popupTarget();

    await until(
      failedPopup,
      `document.querySelector('.popup-scripts:not([hidden]) .badge')?.textContent === 'Failed'`,
    );
    expect(
      await browser.evaluate(
        failedPopup,
        `document.querySelector('.popup-script-name').textContent`,
      ),
    ).toBe('Replacement');
    await browser.closeTab(failed);
    await browser.evaluate(control, 'window.confirm = () => true');
    await click('Delete');
    await until(control, `${registered}.then(n => n === 0)`);
    await until(
      control,
      'location.hash === "#scripts" && !!document.querySelector("#example") && !document.querySelector(".script-link")',
    );
    await browser.evaluate(
      control,
      'window.showDirectoryPicker().then(folder => folder.removeEntry("tsconfig.json"))',
    );
    await until(
      control,
      `[...document.querySelectorAll('.script-folder button')].some(b => b.textContent === 'Sync now')`,
    );
    await click('Sync now');
    await until(
      control,
      'window.showDirectoryPicker().then(async folder => (await (await folder.getFileHandle("tsconfig.json")).getFile()).size > 0)',
    );
    expect(
      await browser.evaluate(
        control,
        'window.showDirectoryPicker().then(async folder => (await Array.fromAsync(folder.keys())).sort())',
      ),
    ).toEqual(['chrome-commander.d.ts', 'tsconfig.json']);
    expect(
      await browser.evaluate(
        control,
        'document.querySelectorAll("[aria-label^=\\"Delete \\"]").length',
      ),
    ).toBe(0);
    await click('Disconnect');
    await until(control, `${registered}.then(n => n === 0)`);
    await until(control, "document.body?.innerText.includes('Link folder…')");
  });
});
