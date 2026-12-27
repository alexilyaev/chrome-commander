import {
  array,
  boolean,
  check,
  type InferInput,
  type InferOutput,
  integer,
  literal,
  maxValue,
  minLength,
  minValue,
  number,
  object,
  optional,
  picklist,
  pipe,
  safeParse,
  string,
  variant,
} from 'valibot';
import { compileRegExp, isValidUrlPattern } from './url-pattern';

export const MAX_DELAY_MS = 600_000;
export const MAX_WAIT_MS = 60_000;
export const MIN_CLOSE_COUNTDOWN_SECONDS = 1;
export const MAX_CLOSE_COUNTDOWN_SECONDS = 600;
export const DEFAULT_CLOSE_COUNTDOWN_SECONDS = 3;

const NON_EMPTY_STRING = pipe(string(), minLength(1, 'Must not be empty'));

function isHttpUrl(value: string): boolean {
  if (!URL.canParse(value)) {
    return false;
  }

  const { protocol } = new URL(value);

  return protocol === 'http:' || protocol === 'https:';
}

export const CONDITION_JOINS = ['and', 'or'] as const;

/**
 * How a condition combines with the ones before it. AND binds tighter than
 * OR, so `a AND b OR c` reads `(a AND b) OR c`. The first condition's join
 * is ignored.
 */
const JOIN = optional(picklist(CONDITION_JOINS), 'and');

/**
 * A condition is a test against the page. An empty `selector` on the `text`
 * and `html` kinds means the whole page.
 */
export const CONDITION_SCHEMA = variant('kind', [
  object({
    kind: literal('selector'),
    selector: NON_EMPTY_STRING,
    negate: optional(boolean(), false),
    join: JOIN,
  }),
  object({
    kind: literal('text'),
    text: NON_EMPTY_STRING,
    selector: optional(string(), ''),
    negate: optional(boolean(), false),
    join: JOIN,
  }),
  pipe(
    object({
      kind: literal('html'),
      pattern: NON_EMPTY_STRING,
      flags: optional(string(), 'i'),
      selector: optional(string(), ''),
      negate: optional(boolean(), false),
      join: JOIN,
    }),
    check(
      (condition) => compileRegExp(condition.pattern, condition.flags) !== null,
      'Invalid regular expression',
    ),
  ),
]);

/** Actions the content script performs on the page itself. */
const DOM_ACTION_SCHEMAS = [
  object({ kind: literal('click'), selector: NON_EMPTY_STRING }),
  object({ kind: literal('remove'), selector: NON_EMPTY_STRING }),
  object({
    kind: literal('fill'),
    selector: NON_EMPTY_STRING,
    value: string(),
  }),
  object({
    kind: literal('wait'),
    ms: pipe(number(), integer(), minValue(0), maxValue(MAX_WAIT_MS)),
  }),
] as const;

/**
 * Actions the service worker performs on the tab. Each one unloads the page,
 * so it ends the rule's action list.
 */
const TAB_ACTION_SCHEMAS = [
  object({
    kind: literal('close-tab'),
    showCountdown: optional(boolean(), true),
    countdownSeconds: optional(
      pipe(
        number(),
        integer(),
        minValue(MIN_CLOSE_COUNTDOWN_SECONDS),
        maxValue(MAX_CLOSE_COUNTDOWN_SECONDS),
      ),
      DEFAULT_CLOSE_COUNTDOWN_SECONDS,
    ),
  }),
  object({ kind: literal('reload') }),
  object({
    kind: literal('navigate'),
    url: pipe(string(), check(isHttpUrl, 'Must be an http(s) URL')),
  }),
] as const;

export const DOM_ACTION_SCHEMA = variant('kind', DOM_ACTION_SCHEMAS);
export const TAB_ACTION_SCHEMA = variant('kind', TAB_ACTION_SCHEMAS);
export const ACTION_SCHEMA = variant('kind', [
  ...DOM_ACTION_SCHEMAS,
  ...TAB_ACTION_SCHEMAS,
]);

/**
 * `load`: the conditions are checked once, at the moment `loadAt` names.
 * `match`: the page is watched, and checked again as it changes.
 */
export const TRIGGERS = ['load', 'match'] as const;
/** As early as possible; once the HTML is parsed; once everything has loaded. */
export const LOAD_MOMENTS = ['start', 'dom-ready', 'loaded'] as const;
export const MIN_CHECK_MS = 100;
export const MAX_CHECK_MS = 60_000;
export const DEFAULT_CHECK_MS = 250;
export const RUN_MODES = ['once', 'every-match'] as const;
/** Shortest gap between two runs of one `every-match` rule. */
export const EVERY_MATCH_COOLDOWN_MS = 1000;
/** A rule whose own actions keep re-triggering it stops here. */
export const MAX_RUNS_PER_PAGE = 100;

export const RULE_SCHEMA = object({
  id: NON_EMPTY_STRING,
  name: string(),
  enabled: boolean(),
  // One pattern per line; the rule targets a page that matches any of them.
  urlPattern: pipe(string(), check(isValidUrlPattern, 'Invalid URL pattern')),
  // See `conditionGroups`. No conditions means the URL alone triggers.
  conditions: array(CONDITION_SCHEMA),
  actions: pipe(array(ACTION_SCHEMA), minLength(1, 'Add at least one action')),
  delayMs: optional(
    pipe(number(), integer(), minValue(0), maxValue(MAX_DELAY_MS)),
    0,
  ),
  trigger: optional(picklist(TRIGGERS), 'match'),
  loadAt: optional(picklist(LOAD_MOMENTS), 'dom-ready'),
  // The shortest gap between two checks of a watched page.
  checkEveryMs: optional(
    pipe(number(), integer(), minValue(MIN_CHECK_MS), maxValue(MAX_CHECK_MS)),
    DEFAULT_CHECK_MS,
  ),
  // For a watched page. `once`: one run per page URL. `every-match`: again
  // each time the conditions go from unmet to met.
  runMode: optional(picklist(RUN_MODES), 'once'),
});

export type Condition = InferOutput<typeof CONDITION_SCHEMA>;
export type ConditionJoin = (typeof CONDITION_JOINS)[number];
export type RuleInput = InferInput<typeof RULE_SCHEMA>;
export type DomAction = InferOutput<typeof DOM_ACTION_SCHEMA>;
export type TabAction = InferOutput<typeof TAB_ACTION_SCHEMA>;
export type Action = InferOutput<typeof ACTION_SCHEMA>;
export type RunMode = (typeof RUN_MODES)[number];
export type Trigger = (typeof TRIGGERS)[number];
export type LoadMoment = (typeof LOAD_MOMENTS)[number];
export type Rule = InferOutput<typeof RULE_SCHEMA>;

export function isTabAction(action: Action): action is TabAction {
  return (
    action.kind === 'close-tab' ||
    action.kind === 'reload' ||
    action.kind === 'navigate'
  );
}

/**
 * The conditions split at each OR. A rule's conditions hold when every
 * condition of at least one group does.
 */
export function conditionGroups(conditions: Condition[]): Condition[][] {
  const groups: Condition[][] = [[]];

  for (const [index, condition] of conditions.entries()) {
    if (index > 0 && condition.join === 'or') {
      groups.push([condition]);
    } else {
      groups.at(-1)?.push(condition);
    }
  }

  return groups;
}

export type WaitAction = Extract<Action, { kind: 'wait' }>;

export interface TabActionTail {
  waits: WaitAction[];
  action: TabAction;
}

/**
 * The waits, if any, that lead from `index` straight to a tab action. The
 * service worker runs such a tail, because a page that an earlier action sent
 * elsewhere takes its content script, and any wait in it, down with it.
 */
export function tabActionTail(
  actions: Action[],
  index: number,
): TabActionTail | null {
  const waits: WaitAction[] = [];

  for (const action of actions.slice(index)) {
    if (action.kind === 'wait') {
      waits.push(action);
    } else {
      return isTabAction(action) ? { waits, action } : null;
    }
  }

  return null;
}

export interface ParsedRules {
  rules: Rule[];
  rejected: number;
}

/** Keep every valid rule and count the rest, so one bad entry loses nothing else. */
export function parseRules(raw: unknown): ParsedRules {
  if (!Array.isArray(raw)) {
    return { rules: [], rejected: 0 };
  }

  const rules: Rule[] = [];
  const seen = new Set<string>();

  for (const candidate of raw) {
    const parsed = safeParse(RULE_SCHEMA, candidate);

    if (parsed.success && !seen.has(parsed.output.id)) {
      seen.add(parsed.output.id);
      rules.push(parsed.output);
    }
  }

  return { rules, rejected: raw.length - rules.length };
}
