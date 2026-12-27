import { ruleTitle } from './describe';
import {
  type Action,
  type Condition,
  type ConditionJoin,
  DEFAULT_CHECK_MS,
  DEFAULT_CLOSE_COUNTDOWN_SECONDS,
  type Rule,
} from './rule-schema';

export function createRuleId(): string {
  return crypto.randomUUID();
}

export function createCondition(
  kind: Condition['kind'],
  join: ConditionJoin = 'and',
): Condition {
  const shared = { negate: false, join };

  switch (kind) {
    case 'selector':
      return { kind, selector: '', ...shared };
    case 'text':
      return { kind, text: '', selector: '', ...shared };
    case 'html':
      return { kind, pattern: '', flags: 'i', selector: '', ...shared };
  }
}

export function createAction(kind: Action['kind']): Action {
  switch (kind) {
    case 'close-tab':
      return {
        kind,
        showCountdown: true,
        countdownSeconds: DEFAULT_CLOSE_COUNTDOWN_SECONDS,
      };
    case 'reload':
      return { kind };
    case 'navigate':
      return { kind, url: '' };
    case 'click':
    case 'remove':
      return { kind, selector: '' };
    case 'fill':
      return { kind, selector: '', value: '' };
    case 'wait':
      return { kind, ms: 500 };
  }
}

export function createRule(urlPattern = ''): Rule {
  return {
    id: createRuleId(),
    name: '',
    enabled: true,
    urlPattern,
    conditions: [createCondition('text')],
    actions: [createAction('close-tab')],
    delayMs: 0,
    trigger: 'match',
    loadAt: 'dom-ready',
    checkEveryMs: DEFAULT_CHECK_MS,
    runMode: 'once',
  };
}

/** Seeded on first install, switched off, as a starting point to edit. */
export function createExampleRule(): Rule {
  return {
    id: createRuleId(),
    name: 'Example: close a finished sign-in tab',
    enabled: false,
    urlPattern: 'https://example.com/*',
    conditions: [
      {
        kind: 'text',
        text: 'you can close this tab',
        selector: '',
        negate: false,
        join: 'and',
      },
    ],
    actions: [createAction('close-tab')],
    delayMs: 1500,
    trigger: 'match',
    loadAt: 'dom-ready',
    checkEveryMs: DEFAULT_CHECK_MS,
    runMode: 'once',
  };
}

/** A copy under a new id, switched off so that the two do not both run. */
export function duplicateRule(rule: Rule): Rule {
  return {
    ...structuredClone(rule),
    id: createRuleId(),
    name: `${ruleTitle(rule)} (copy)`,
    enabled: false,
  };
}
