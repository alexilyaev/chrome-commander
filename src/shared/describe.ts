import {
  type Action,
  type Condition,
  conditionGroups,
  type LoadMoment,
  type Rule,
} from './rule-schema';
import { splitUrlPatterns } from './url-pattern';

/** One-line descriptions shared by the activity log and both UI pages. */

export const LOAD_MOMENT_LABELS: Record<LoadMoment, string> = {
  start: 'as soon as the page starts loading',
  'dom-ready': 'when the HTML is ready',
  loaded: 'when the page has fully loaded',
};

export function describeAction(action: Action): string {
  switch (action.kind) {
    case 'close-tab':
      return 'close the tab';
    case 'reload':
      return 'reload the page';
    case 'navigate':
      return `go to ${action.url}`;
    case 'click':
      return `click ${action.selector}`;
    case 'remove':
      return `remove ${action.selector}`;
    case 'fill':
      return `fill ${action.selector}`;
    case 'wait':
      return `wait ${action.ms} ms`;
  }
}

function describeTest(condition: Condition): string {
  const scope = condition.kind !== 'selector' && condition.selector !== '';

  switch (condition.kind) {
    case 'selector':
      return `${condition.selector} exists`;
    case 'text':
      return scope
        ? `${condition.selector} contains "${condition.text}"`
        : `page contains "${condition.text}"`;
    case 'html':
      return scope
        ? `${condition.selector} HTML matches /${condition.pattern}/${condition.flags}`
        : `page HTML matches /${condition.pattern}/${condition.flags}`;
  }
}

export function describeCondition(condition: Condition): string {
  const test = describeTest(condition);

  return condition.negate ? `not (${test})` : test;
}

/** `a and b`, or `(a and b) or c` once the conditions form several groups. */
export function describeConditions(conditions: Condition[]): string {
  const groups = conditionGroups(conditions);

  return groups
    .map((group) => {
      const all = group.map(describeCondition).join(' and ');

      return groups.length > 1 && group.length > 1 ? `(${all})` : all;
    })
    .join(' or ');
}

/** What sets a rule off, to read after the word "when". */
export function describeWhen(rule: Rule): string {
  const conditions = describeConditions(rule.conditions);

  if (rule.trigger === 'load') {
    return rule.conditions.length === 0
      ? 'the page loads'
      : `the page loads, if ${conditions}`;
  }

  return rule.conditions.length === 0 ? 'the URL matches' : conditions;
}

/** What a rule does, to read after the word "then". */
export function describeThen(rule: Rule): string {
  return rule.actions.map(describeAction).join(', then ');
}

export function describeRule(rule: Rule): string {
  const conditions = describeConditions(rule.conditions);
  let when = rule.trigger === 'load' ? 'on page load' : 'on load';

  if (rule.conditions.length > 0) {
    when =
      rule.trigger === 'load'
        ? `on page load if ${conditions}`
        : `when ${conditions}`;
  }

  return `${when} → ${describeThen(rule)}`;
}

/** The first URL pattern, and how many more the rule has. */
export function describeUrlPatterns(rule: Rule): string {
  const [first = '', ...rest] = splitUrlPatterns(rule.urlPattern);

  return rest.length === 0 ? first : `${first} (+${rest.length} more)`;
}

export function ruleTitle(rule: Rule): string {
  return rule.name.trim() === '' ? 'Untitled rule' : rule.name;
}
