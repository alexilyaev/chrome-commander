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
import { renderRuleEditor } from '../src/ui/options/rule-editor';
import { dropIndex, moveCondition, moveItem } from '../src/ui/options/reorder';
import { reloadIfRebuilt } from '../src/ui/options/reload-on-rebuild';
import {
  readSidebarScroll,
  writeSidebarScroll,
} from '../src/ui/options/sidebar-scroll';
import {
  deleteLines,
  toggleLineComments,
} from '../src/ui/options/script-editor';
import { validateRule } from '../src/ui/options/validate-rule';
import { registerDom } from './lib/dom';
import { makeRule } from './lib/fakes';

registerDom();

describe('script line comments', () => {
  test('toggles an indented line and keeps the caret in the code', () => {
    expect(toggleLineComments('a\n  run()\nb', 6, 6)).toEqual({
      from: 2,
      to: 9,
      text: '  // run()',
      selectionStart: 9,
      selectionEnd: 9,
    });
    expect(toggleLineComments('a\n  // run()\nb', 9, 9)).toEqual({
      from: 2,
      to: 12,
      text: '  run()',
      selectionStart: 6,
      selectionEnd: 6,
    });
  });

  test('handles empty lines and comments without a space', () => {
    expect(toggleLineComments('\nnext', 0, 0)).toMatchObject({
      text: '// ',
      selectionStart: 3,
      selectionEnd: 3,
    });
    expect(toggleLineComments('//run()', 1, 1)).toMatchObject({
      text: 'run()',
      selectionStart: 0,
      selectionEnd: 0,
    });
  });

  test('aligns markers and preserves indentation inside a template literal', () => {
    const source = [
      'cc.addStyle(`',
      '  #pane-side .cc-selected-chat {',
      '    outline: 5px solid red !important;',
      '    outline-offset: -5px;',
      '  }',
      '`);',
    ].join('\n');
    const edit = toggleLineComments(source, 0, source.length);

    expect(edit.text).toBe(`// ${source.replaceAll('\n', '\n// ')}`);
    expect(
      toggleLineComments(edit.text, edit.selectionStart, edit.selectionEnd)
        .text,
    ).toBe(source);
  });

  test('uses the shortest nonblank indent even when the first line is deeper', () => {
    const source = '    run();\n\n  }';

    expect(toggleLineComments(source, 4, source.length).text).toBe(
      '  //   run();\n\n  // }',
    );
  });

  test('round trips a mixed selection, skipping blanks and the next line at column one', () => {
    const lines = 'one\n\n\t// two\n';
    const commented = '// one\n\n// \t// two\n';

    expect(toggleLineComments(`${lines}three`, 0, lines.length)).toMatchObject({
      text: commented.slice(0, -1),
      selectionStart: 0,
      selectionEnd: commented.length,
    });
    expect(
      toggleLineComments(`${commented}three`, 0, commented.length),
    ).toMatchObject({
      text: lines.slice(0, -1),
      selectionStart: 0,
      selectionEnd: lines.length,
    });
  });
});

describe('script line deletion', () => {
  test('deletes the current line and clamps the caret to the next line', () => {
    expect(deleteLines('a\nlong\nb\nc', 5, 5)).toEqual({
      from: 2,
      to: 7,
      text: '',
      selectionStart: 3,
      selectionEnd: 3,
    });
  });

  test('deletes partially selected lines and stops at column one', () => {
    expect(deleteLines('one\ntwo\nthree', 2, 8)).toEqual({
      from: 0,
      to: 8,
      text: '',
      selectionStart: 2,
      selectionEnd: 2,
    });
  });

  test('removes the preceding newline at EOF, including an empty final line', () => {
    expect(deleteLines('a\nb\nc', 2, 5)).toEqual({
      from: 1,
      to: 5,
      text: '',
      selectionStart: 1,
      selectionEnd: 1,
    });
    expect(deleteLines('a\n', 2, 2)).toMatchObject({ from: 1, to: 2 });
    expect(deleteLines('one', 0, 3)).toMatchObject({
      from: 0,
      to: 3,
      selectionStart: 0,
    });
  });
});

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
        { kind: 'close-tab', showCountdown: true, countdownSeconds: 3 },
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

  test('rejects an out-of-range close-tab countdown when shown', () => {
    const rule: Rule = {
      ...makeRule(),
      actions: [
        { kind: 'close-tab', showCountdown: true, countdownSeconds: 0 },
      ],
    };

    expect(validateRule(rule, document)).toEqual([
      'Action 1: enter a countdown between 1 and 600 seconds.',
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
      { kind: 'scripts' },
      { kind: 'scripts', fileName: 'Test #1 & 50% + ש.ts' },
      { kind: 'rule', id: 'c46ed2d5-6d28-4abd-be0b-a3b5b8e27966' },
      { kind: 'rule', id: 'odd id/#=&' },
      { kind: 'new', urlPattern: 'https://example.com/*' },
    ] as const) {
      expect(parseRoute(formatRoute(route))).toEqual(route);
    }

    expect(formatRoute({ kind: 'rules' })).toBe('');
    expect(formatRoute({ kind: 'rule', id: 'abc' })).toBe('#rule=abc');
    expect(formatRoute({ kind: 'scripts', fileName: 'one #.ts' })).toBe(
      '#script=one%20%23.ts',
    );
    expect(formatRoute(parseRoute('#script=one.js'))).toBe('#script=one.ts');
    expect(parseRoute('#script=%E0%A4%A')).toEqual({ kind: 'scripts' });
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

describe('rule editor', () => {
  test('shows a countdown dropdown and seconds input next to Close the tab, defaulting to 3s', () => {
    const rule = createRule('https://example.com/*');
    let changes = 0;
    let restructures = 0;
    const render = (): HTMLElement =>
      renderRuleEditor(
        { rule, isNew: true, dirty: false, problems: [] },
        {
          onChange: () => {
            changes += 1;
          },
          onRestructure: () => {
            restructures += 1;
          },
          onSave: () => undefined,
          onDelete: () => undefined,
          onDuplicate: () => undefined,
          onDiscard: () => undefined,
        },
      );

    let form = render();
    let select = form.querySelector<HTMLSelectElement>(
      'select[aria-label="Close tab countdown"]',
    );
    let seconds = form.querySelector<HTMLInputElement>(
      'input[aria-label="Seconds to count down"]',
    );

    expect(select?.value).toBe('show');
    expect(
      [...(select?.options ?? [])].map((option) => [option.value, option.text]),
    ).toEqual([
      ['show', 'Show countdown'],
      ['hide', 'No countdown'],
    ]);
    expect(seconds?.value).toBe('3');
    expect(seconds?.step).toBe('1');
    expect(seconds?.min).toBe('1');

    if (seconds) {
      seconds.value = '5';
      seconds.dispatchEvent(new Event('input'));
    }

    expect(changes).toBe(1);
    expect(rule.actions[0]).toEqual({
      kind: 'close-tab',
      showCountdown: true,
      countdownSeconds: 5,
    });

    if (select) {
      select.value = 'hide';
      select.dispatchEvent(new Event('change'));
    }

    expect(restructures).toBe(1);
    expect(rule.actions[0]).toEqual({
      kind: 'close-tab',
      showCountdown: false,
      countdownSeconds: 5,
    });

    form = render();
    select = form.querySelector<HTMLSelectElement>(
      'select[aria-label="Close tab countdown"]',
    );
    seconds = form.querySelector<HTMLInputElement>(
      'input[aria-label="Seconds to count down"]',
    );

    expect(select?.value).toBe('hide');
    expect(seconds).toBeNull();

    // Clearing the seconds field and hiding the countdown restores the default so validation passes.
    rule.actions[0] = {
      kind: 'close-tab',
      showCountdown: true,
      countdownSeconds: 0,
    };
    form = render();
    select = form.querySelector<HTMLSelectElement>(
      'select[aria-label="Close tab countdown"]',
    );

    if (select) {
      select.value = 'hide';
      select.dispatchEvent(new Event('change'));
    }

    expect(rule.actions[0]).toEqual({
      kind: 'close-tab',
      showCountdown: false,
      countdownSeconds: 3,
    });
  });
});

describe('sidebar scroll persistence', () => {
  test('round-trips non-negative scroll positions and ignores invalid values', () => {
    const saved = new Map<string, string>();
    const storage = {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => {
        saved.set(key, value);
      },
    };

    expect(readSidebarScroll('k', storage)).toBeNull();

    writeSidebarScroll('k', 247.5, storage);
    expect(readSidebarScroll('k', storage)).toBe(247.5);

    writeSidebarScroll('k', 0, storage);
    expect(readSidebarScroll('k', storage)).toBe(0);

    writeSidebarScroll('k', -10, storage);
    writeSidebarScroll('k', Number.NaN, storage);
    expect(readSidebarScroll('k', storage)).toBe(0);

    saved.set('k', 'not-a-number');
    expect(readSidebarScroll('k', storage)).toBeNull();

    saved.set('k', '');
    expect(readSidebarScroll('k', storage)).toBeNull();
  });
});
