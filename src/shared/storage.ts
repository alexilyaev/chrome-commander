import {
  array,
  boolean,
  type InferOutput,
  number,
  object,
  optional,
  picklist,
  safeParse,
  pipe,
  string,
  transform,
} from 'valibot';
import { parseRules, type Rule } from './rule-schema';

/** The slice of `chrome.storage.StorageArea` this extension depends on. */
export interface KeyValueStore {
  get: (keys: string[]) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
}

export const RULES_KEY = 'rules';
export const SETTINGS_KEY = 'settings';
export const ACTIVITY_KEY = 'activity';

export const MAX_ACTIVITY_ENTRIES = 200;

export const SETTINGS_SCHEMA = object({
  enabled: optional(boolean(), true),
});

/** `unfinished`: the run started and no ending has been recorded for it. */
export const ACTIVITY_OUTCOMES = [
  'fired',
  'failed',
  'blocked',
  'unfinished',
] as const;

export const MAX_RUN_STEPS = 100;

/** One thing a run did, or one thing that happened to it. */
export const RUN_STEP_SCHEMA = object({
  at: number(),
  status: picklist(['ok', 'failed', 'info']),
  text: string(),
});

/**
 * A page's address without its query string or fragment. Those can carry
 * sign-in codes and tokens, which the activity log must not keep.
 */
export function pageAddress(url: string): string {
  if (/^https?:/i.test(url) && URL.canParse(url)) {
    const { origin, pathname } = new URL(url);

    return `${origin}${pathname}`;
  }

  return url.split(/[?#]/, 1)[0] ?? '';
}

export const ACTIVITY_ENTRY_SCHEMA = object({
  at: number(),
  ruleId: string(),
  ruleName: string(),
  // Entries saved by 0.1.0 held the full URL; reading them strips it.
  url: pipe(string(), transform(pageAddress)),
  outcome: picklist(ACTIVITY_OUTCOMES),
  detail: optional(string(), ''),
  // Entries saved before runs were traced have neither.
  runId: optional(string(), ''),
  steps: optional(array(RUN_STEP_SCHEMA), []),
});

export type Settings = InferOutput<typeof SETTINGS_SCHEMA>;
export type ActivityEntry = InferOutput<typeof ACTIVITY_ENTRY_SCHEMA>;
export type ActivityOutcome = ActivityEntry['outcome'];
export type RunStep = InferOutput<typeof RUN_STEP_SCHEMA>;

export function runStep(
  at: number,
  status: RunStep['status'],
  text: string,
): RunStep {
  return { at, status, text };
}

export const DEFAULT_SETTINGS: Settings = { enabled: true };

export async function loadRules(store: KeyValueStore): Promise<Rule[]> {
  const stored = await store.get([RULES_KEY]);

  return parseRules(stored[RULES_KEY]).rules;
}

export async function saveRules(
  store: KeyValueStore,
  rules: Rule[],
): Promise<void> {
  await store.set({ [RULES_KEY]: rules });
}

/**
 * Change the rules as they are stored now. A page's own copy can be behind:
 * the file sync may have brought in rules since the page loaded them.
 */
export async function updateRules(
  store: KeyValueStore,
  change: (rules: Rule[]) => Rule[],
): Promise<Rule[]> {
  const next = change(await loadRules(store));

  await saveRules(store, next);

  return next;
}

export async function loadSettings(store: KeyValueStore): Promise<Settings> {
  const stored = await store.get([SETTINGS_KEY]);
  const parsed = safeParse(SETTINGS_SCHEMA, stored[SETTINGS_KEY]);

  return parsed.success ? parsed.output : DEFAULT_SETTINGS;
}

export async function saveSettings(
  store: KeyValueStore,
  settings: Settings,
): Promise<void> {
  await store.set({ [SETTINGS_KEY]: settings });
}

/** Newest entry first. */
export async function loadActivity(
  store: KeyValueStore,
): Promise<ActivityEntry[]> {
  const stored = await store.get([ACTIVITY_KEY]);
  const parsed = safeParse(array(ACTIVITY_ENTRY_SCHEMA), stored[ACTIVITY_KEY]);

  return parsed.success ? parsed.output : [];
}

export async function clearActivity(store: KeyValueStore): Promise<void> {
  await store.set({ [ACTIVITY_KEY]: [] });
}
