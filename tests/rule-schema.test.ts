import { describe, expect, test } from 'bun:test';
import { safeParse } from 'valibot';
import { createExampleRule, createRule } from '../src/shared/defaults';
import {
  conditionGroups,
  parseRules,
  RULE_SCHEMA,
} from '../src/shared/rule-schema';
import { createCondition, duplicateRule } from '../src/shared/defaults';
import { makeRule } from './lib/fakes';

describe('RULE_SCHEMA', () => {
  test('fills in defaults', () => {
    const rule = makeRule();

    expect(rule.delayMs).toBe(0);
    expect(rule.runMode).toBe('once');
    expect(rule.conditions[0]).toEqual({
      kind: 'text',
      text: 'done',
      selector: '',
      negate: false,
      join: 'and',
    });
    expect(rule.actions[0]).toEqual({
      kind: 'close-tab',
      showCountdown: true,
      countdownSeconds: 3,
    });
  });

  test('preserves close-tab countdown settings when explicitly configured', () => {
    const disabled = makeRule({
      actions: [{ kind: 'close-tab', showCountdown: false }],
    });
    const custom = makeRule({
      actions: [
        { kind: 'close-tab', showCountdown: true, countdownSeconds: 7 },
      ],
    });

    expect(disabled.actions[0]).toEqual({
      kind: 'close-tab',
      showCountdown: false,
      countdownSeconds: 3,
    });
    expect(custom.actions[0]).toEqual({
      kind: 'close-tab',
      showCountdown: true,
      countdownSeconds: 7,
    });
  });

  test('the seeded example rule is valid and switched off', () => {
    const example = createExampleRule();

    expect(safeParse(RULE_SCHEMA, example).success).toBe(true);
    expect(example.enabled).toBe(false);
  });

  test('a blank new rule is not yet valid', () => {
    expect(safeParse(RULE_SCHEMA, createRule()).success).toBe(false);
  });

  test.each([
    ['no actions', { actions: [] }],
    ['an invalid URL pattern', { urlPattern: '/(/' }],
    ['an invalid HTML regex', { conditions: [{ kind: 'html', pattern: '(' }] }],
    [
      'a non-http navigation',
      { actions: [{ kind: 'navigate', url: 'javascript:alert(1)' }] },
    ],
    ['a negative delay', { delayMs: -1 }],
    [
      'a zero close-tab countdown',
      { actions: [{ kind: 'close-tab', countdownSeconds: 0 }] },
    ],
    [
      'a non-integer close-tab countdown',
      { actions: [{ kind: 'close-tab', countdownSeconds: 1.5 }] },
    ],
    ['an unknown action', { actions: [{ kind: 'explode' }] }],
  ])('rejects %s', (_label, overrides) => {
    const candidate = { ...makeRule(), ...overrides };

    expect(safeParse(RULE_SCHEMA, candidate).success).toBe(false);
  });
});

describe('parseRules', () => {
  test('keeps valid rules and counts the rest', () => {
    const parsed = parseRules([
      makeRule({ id: 'a' }),
      { id: 'broken' },
      makeRule({ id: 'b' }),
      makeRule({ id: 'a' }),
    ]);

    expect(parsed.rules.map((rule) => rule.id)).toEqual(['a', 'b']);
    expect(parsed.rejected).toBe(2);
  });

  test('anything that is not a list is no rules', () => {
    expect(parseRules(undefined)).toEqual({ rules: [], rejected: 0 });
    expect(parseRules({ rules: [] })).toEqual({ rules: [], rejected: 0 });
  });
});

describe('conditionGroups', () => {
  test('starts a new group at each OR, and ignores the first join', () => {
    const joins = ['or', 'and', 'or', 'or', 'and'] as const;
    const conditions = joins.map((join) => createCondition('selector', join));

    expect(conditionGroups(conditions).map((group) => group.length)).toEqual([
      2, 1, 2,
    ]);
    expect(conditionGroups([])).toEqual([[]]);
  });
});

describe('duplicateRule', () => {
  test('copies everything under a new id, switched off', () => {
    const rule = makeRule({ name: 'Close it' });
    const copy = duplicateRule(rule);

    expect(copy).toEqual({
      ...rule,
      id: copy.id,
      name: 'Close it (copy)',
      enabled: false,
    });
    expect(copy.id).not.toBe(rule.id);
    expect(copy.conditions).not.toBe(rule.conditions);
    expect(duplicateRule(makeRule({ name: ' ' })).name).toBe(
      'Untitled rule (copy)',
    );
  });
});
