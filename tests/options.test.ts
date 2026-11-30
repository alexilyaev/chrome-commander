import { describe, expect, test } from 'bun:test';
import { createRule } from '../src/shared/defaults';
import {
  describeRule,
  describeThen,
  describeUrlPatterns,
  describeWhen,
} from '../src/shared/describe';
import { sameValue } from '../src/shared/same-value';
import { matchesFilter } from '../src/ui/options/rule-filter';
import type { Rule } from '../src/shared/rule-schema';
import {
  deserializeRules,
  serializeRules,
} from '../src/ui/options/rule-transfer';
import { formatRoute, parseRoute } from '../src/ui/options/route';
import { dropIndex, moveCondition, moveItem } from '../src/ui/options/reorder';
import { reloadIfRebuilt } from '../src/ui/options/reload-on-rebuild';
import { validateRule } from '../src/ui/options/validate-rule';
import { registerDom } from './lib/dom';
import { makeRule } from './lib/fakes';

registerDom();

describe('validateRule', () => {
  test('accepts a complete rule', () => {
    expect(validateRule(makeRule(), document)).toEqual([]);
  });

  test('explains what a blank new rule still needs', () => {
    expect(validateRule(createRule(), document)).toEqual([
      'Enter a URL pattern.',
      'Condition 1: enter the text to find.',
    ]);
  });

  test('names each URL pattern that is wrong', () => {
    const rule: Rule = {
      ...makeRule(),
      urlPattern: 'https://example.com/*\n/(/\nhttps://other.test/*\n/[/',
    };

    expect(validateRule(rule, document)).toEqual([
      'URL pattern "/(/" is not a valid regular expression.',
      'URL pattern "/[/" is not a valid regular expression.',
    ]);
  });

  test('names the row that is wrong', () => {
    const rule: Rule = {
      ...makeRule(),
      conditions: [
        { kind: 'selector', selector: 'div[', negate: false, join: 'and' },
        {
          kind: 'html',
          pattern: '(',
          flags: 'i',
          selector: '',
          negate: false,
          join: 'and',
        },
      ],
      actions: [
        { kind: 'close-tab' },
        { kind: 'navigate', url: 'example.com' },
      ],
    };

    expect(validateRule(rule, document)).toEqual([
      'Condition 1: "div[" is not a valid CSS selector.',
      'Condition 2: the regular expression is not valid.',
      'Action 1: "close the tab" leaves the page, so it must be the last action.',
      'Action 2: enter a full http(s) URL.',
    ]);
  });

  test('requires an action', () => {
    expect(validateRule({ ...makeRule(), actions: [] }, document)).toEqual([
      'Add at least one action.',
    ]);
  });
});

describe('import and export', () => {
  test('round-trips rules under fresh ids', () => {
    const rules = [
      makeRule({ id: 'a', name: 'A' }),
      makeRule({ id: 'b', name: 'B' }),
    ];
    const imported = deserializeRules(serializeRules(rules));

    expect(imported.rejected).toBe(0);
    expect(imported.rules.map((rule) => rule.name)).toEqual(['A', 'B']);
    expect(imported.rules.map((rule) => rule.id)).not.toContain('a');
    expect(new Set(imported.rules.map((rule) => rule.id)).size).toBe(2);
  });

  test('accepts a bare list and counts invalid entries', () => {
    const imported = deserializeRules(
      JSON.stringify([makeRule(), { nope: true }]),
    );

    expect(imported.rules).toHaveLength(1);
    expect(imported.rejected).toBe(1);
  });

  test('text that is not JSON yields nothing', () => {
    expect(deserializeRules('not json')).toEqual({ rules: [], rejected: 0 });
  });
});

describe('describeUrlPatterns', () => {
  test('shows the first pattern and counts the rest', () => {
    expect(describeUrlPatterns(makeRule())).toBe('https://example.com/*');
    expect(
      describeUrlPatterns(
        makeRule({ urlPattern: 'https://a.test/*\n\nhttps://b.test/*\n*' }),
      ),
    ).toBe('https://a.test/* (+2 more)');
  });
});

describe('describeRule', () => {
  test('reads as a sentence', () => {
    const rule = makeRule({
      conditions: [
        { kind: 'text', text: 'done', selector: '', negate: false },
        { kind: 'selector', selector: '.spinner', negate: true },
      ],
      actions: [{ kind: 'click', selector: '#ok' }, { kind: 'close-tab' }],
    });

    expect(describeRule(rule)).toBe(
      'when page contains "done" and not (.spinner exists) → click #ok, then close the tab',
    );
    expect(describeRule(makeRule({ conditions: [] }))).toBe(
      'on load → close the tab',
    );
  });

  test('says when an on-load rule checks', () => {
    expect(describeRule(makeRule({ trigger: 'load' }))).toBe(
      'on page load if page contains "done" → close the tab',
    );
    expect(describeRule(makeRule({ trigger: 'load', conditions: [] }))).toBe(
      'on page load → close the tab',
    );
  });

  test('brackets the groups once the conditions use OR', () => {
    const rule = makeRule({
      conditions: [
        { kind: 'text', text: 'done' },
        { kind: 'selector', selector: '#ok' },
        { kind: 'selector', selector: '.gone', negate: true, join: 'or' },
      ],
    });

    expect(describeRule(rule)).toBe(
      'when (page contains "done" and #ok exists) or not (.gone exists) → close the tab',
    );
  });
});

describe('options page route', () => {
  test('a hash round-trips to the same place', () => {
    for (const route of [
      { kind: 'rules' },
      { kind: 'activity' },
      { kind: 'rule', id: 'c46ed2d5-6d28-4abd-be0b-a3b5b8e27966' },
      { kind: 'rule', id: 'odd id/#=&' },
      { kind: 'new', urlPattern: 'https://example.com/*' },
    ] as const) {
      expect(parseRoute(formatRoute(route))).toEqual(route);
    }

    expect(formatRoute({ kind: 'rules' })).toBe('');
    expect(formatRoute({ kind: 'rule', id: 'abc' })).toBe('#rule=abc');
  });

  test('a hash that names nothing opens the rules list', () => {
    for (const hash of ['', '#', '#rule=', '#rule=%E0%A4%A', '#elsewhere']) {
      expect(parseRoute(hash)).toEqual({ kind: 'rules' });
    }
  });
});

describe('reordering', () => {
  test('a dropped row lands before or after the row it was dropped on', () => {
    // Rows 0..3. Dragging row 0:
    expect(dropIndex(0, 2, false)).toBe(1);
    expect(dropIndex(0, 2, true)).toBe(2);
    expect(dropIndex(0, 3, true)).toBe(3);
    // Dragging row 3:
    expect(dropIndex(3, 1, false)).toBe(1);
    expect(dropIndex(3, 1, true)).toBe(2);
    expect(dropIndex(3, 0, false)).toBe(0);
    // Dropping a row next to itself leaves it where it is.
    expect(dropIndex(2, 2, false)).toBe(2);
    expect(dropIndex(2, 2, true)).toBe(2);
    expect(dropIndex(2, 1, true)).toBe(2);
    expect(dropIndex(2, 3, false)).toBe(2);
  });

  test('moves one item and keeps the order of the rest', () => {
    const items = ['a', 'b', 'c', 'd'];

    moveItem(items, 0, 2);
    expect(items).toEqual(['b', 'c', 'a', 'd']);

    moveItem(items, 3, 0);
    expect(items).toEqual(['d', 'b', 'c', 'a']);
  });

  test('conditions move, and the AND and OR between rows stay put', () => {
    const { conditions } = makeRule({
      conditions: [
        { kind: 'selector', selector: '#a' },
        { kind: 'selector', selector: '#b', join: 'or' },
        { kind: 'selector', selector: '#c' },
      ],
    });

    moveCondition(conditions, 0, 2);

    expect(
      conditions.map((condition) => [
        condition.kind === 'selector' && condition.selector,
        condition.join,
      ]),
    ).toEqual([
      ['#b', 'and'],
      ['#c', 'or'],
      ['#a', 'and'],
    ]);
  });
});

describe('rule list', () => {
  test('says what sets a rule off and what it does, as two phrases', () => {
    const rule = makeRule({
      conditions: [{ kind: 'selector', selector: '#ok' }],
      actions: [{ kind: 'click', selector: '#ok' }, { kind: 'close-tab' }],
    });

    expect(describeWhen(rule)).toBe('#ok exists');
    expect(describeThen(rule)).toBe('click #ok, then close the tab');
    expect(describeWhen({ ...rule, trigger: 'load' })).toBe(
      'the page loads, if #ok exists',
    );
    expect(describeWhen({ ...rule, trigger: 'load', conditions: [] })).toBe(
      'the page loads',
    );
    expect(describeWhen({ ...rule, conditions: [] })).toBe('the URL matches');
  });

  test('the filter looks at the name, the URL patterns and the description', () => {
    const rule = makeRule({
      name: 'Close sign-in tab',
      urlPattern: 'https://login.example.com/*',
    });

    expect(matchesFilter(rule, '')).toBe(true);
    expect(matchesFilter(rule, 'SIGN-IN')).toBe(true);
    expect(matchesFilter(rule, 'login.example')).toBe(true);
    expect(matchesFilter(rule, 'close the tab')).toBe(true);
    // Every word has to be found, wherever it is.
    expect(matchesFilter(rule, 'sign-in example')).toBe(true);
    expect(matchesFilter(rule, 'sign-in banner')).toBe(false);
  });
});

describe('sameValue', () => {
  test('compares data, not key order or identity', () => {
    const rule = makeRule();

    expect(sameValue(rule, structuredClone(rule))).toBe(true);
    expect(
      sameValue({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 }),
    ).toBe(true);
    expect(sameValue(rule, { ...rule, name: 'Other' })).toBe(false);
    expect(sameValue(rule, { ...rule, extra: undefined })).toBe(false);
    expect(sameValue([1, 2], [2, 1])).toBe(false);
    expect(sameValue([1, 2], [1, 2, 3])).toBe(false);
    expect(sameValue([], {})).toBe(false);
    expect(sameValue(null, {})).toBe(false);
    expect(sameValue(0, '0')).toBe(false);
  });
});

describe('reloadIfRebuilt', () => {
  const loaded = {
    version: '0.1.0',
    version_name: '0.1.0 (2026-11-30 10:00:00)',
  };

  async function run(
    built: unknown,
  ): Promise<{ result: boolean; reloads: number }> {
    let reloads = 0;
    const result = await reloadIfRebuilt({
      loaded,
      readBuilt: async () => built,
      reload: () => {
        reloads += 1;
      },
    });

    return { result, reloads };
  }

  test('reloads when dist/ holds a newer build', async () => {
    expect(
      await run({
        version: '0.1.0',
        version_name: '0.1.0 (2026-11-30 11:00:00)',
      }),
    ).toEqual({ result: true, reloads: 1 });
  });

  test('leaves the build Chrome loaded alone', async () => {
    expect(await run({ ...loaded })).toEqual({ result: false, reloads: 0 });
  });

  test('ignores a manifest it cannot read', async () => {
    expect(await run('not a manifest')).toEqual({ result: false, reloads: 0 });
  });
});
