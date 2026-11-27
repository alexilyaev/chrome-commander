import {
  describeAction,
  describeConditions,
  LOAD_MOMENT_LABELS,
} from '../shared/describe';
import type { ActionResult, RunEnding } from '../shared/messages';
import {
  EVERY_MATCH_COOLDOWN_MS,
  isTabAction,
  type LoadMoment,
  MAX_RUNS_PER_PAGE,
  type Rule,
  tabActionTail,
} from '../shared/rule-schema';
import { type RunStep, runStep } from '../shared/storage';
import { matchesUrl } from '../shared/url-pattern';
import { evaluateConditions } from './conditions';
import { runDomAction } from './dom-actions';

export interface EngineState {
  enabled: boolean;
  rules: Rule[];
}

export interface EngineDeps {
  doc: Document;
  getUrl: () => string;
  /** `document.readyState`: how far the page has got with loading. */
  getReadyState: () => DocumentReadyState;
  now: () => number;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  sleep: (ms: number) => Promise<void>;
  createRunId: () => string;
  /**
   * Hand the rest of a run to the service worker: the waits from
   * `actionIndex` on and the tab action they lead to.
   */
  runTabAction: (
    ruleId: string,
    runId: string,
    actionIndex: number,
  ) => Promise<ActionResult>;
  /** Add steps to a run's log entry; `ending` closes the run. */
  log: (
    ruleId: string,
    runId: string,
    steps: RunStep[],
    ending?: RunEnding,
  ) => void;
}

export interface Engine {
  update: (state: EngineState) => void;
  /**
   * Check every rule now. Call it when the page reaches a new stage of
   * loading, when its URL changes, and when the rules change.
   */
  evaluate: () => void;
  /**
   * The document changed. Watched rules are checked again, each no more
   * often than its own interval allows.
   */
  pageChanged: () => void;
  /** Whether any enabled rule is watching the page at the current URL. */
  isWatching: () => boolean;
  /** The document is going away; say so in the log of any run it cuts short. */
  pageHidden: () => void;
  dispose: () => void;
}

interface RuleRuntime {
  /** URL at which the rule was last seen fully matched. */
  matchedUrl: string | null;
  /** URL of the last run, which is what `once` compares against. */
  firedUrl: string | null;
  /** URL at which an on-load rule has had its one check. */
  loadCheckedUrl: string | null;
  /** When a watched rule was last checked, and the check queued after it. */
  lastCheckAt: number;
  queuedCheck: { handle: unknown } | null;
  pending: { handle: unknown } | null;
  running: boolean;
  /** The run this page is still responsible for finishing. */
  activeRunId: string | null;
  lastRunAt: number;
  runs: number;
  capped: boolean;
}

function createRuntime(): RuleRuntime {
  return {
    matchedUrl: null,
    firedUrl: null,
    loadCheckedUrl: null,
    lastCheckAt: Number.NEGATIVE_INFINITY,
    queuedCheck: null,
    pending: null,
    running: false,
    activeRunId: null,
    lastRunAt: Number.NEGATIVE_INFINITY,
    runs: 0,
    capped: false,
  };
}

function describeTrigger(rule: Rule): string {
  const met =
    rule.conditions.length === 0
      ? 'The URL matched; the rule has no conditions'
      : `Conditions met: ${describeConditions(rule.conditions)}`;

  const checked =
    rule.trigger === 'load'
      ? `Checked on page load, ${LOAD_MOMENT_LABELS[rule.loadAt]}. ${met}`
      : met;

  return rule.delayMs > 0
    ? `${checked}. Still met after the ${rule.delayMs} ms delay`
    : checked;
}

export function createEngine(deps: EngineDeps): Engine {
  const runtimes = new Map<string, RuleRuntime>();
  let state: EngineState = { enabled: false, rules: [] };

  function runtimeOf(ruleId: string): RuleRuntime {
    const existing = runtimes.get(ruleId);

    if (existing) {
      return existing;
    }

    const created = createRuntime();

    runtimes.set(ruleId, created);

    return created;
  }

  function cancel(runtime: RuleRuntime): void {
    if (runtime.pending) {
      deps.clearTimer(runtime.pending.handle);
      runtime.pending = null;
    }
  }

  /** Stop everything a runtime has scheduled, before it is thrown away. */
  function discard(runtime: RuleRuntime): void {
    cancel(runtime);

    if (runtime.queuedCheck) {
      deps.clearTimer(runtime.queuedCheck.handle);
      runtime.queuedCheck = null;
    }
  }

  function hasReached(moment: LoadMoment): boolean {
    const readyState = deps.getReadyState();

    switch (moment) {
      case 'start':
        return true;
      case 'dom-ready':
        return readyState !== 'loading';
      case 'loaded':
        return readyState === 'complete';
    }
  }

  function targetsUrl(rule: Rule, url: string): boolean {
    return state.enabled && rule.enabled && matchesUrl(rule.urlPattern, url);
  }

  function isMet(rule: Rule, url: string): boolean {
    return (
      targetsUrl(rule, url) && evaluateConditions(rule.conditions, deps.doc)
    );
  }

  async function runActions(
    rule: Rule,
    runId: string,
    runtime: RuleRuntime,
  ): Promise<void> {
    const step = (status: RunStep['status'], text: string): RunStep =>
      runStep(deps.now(), status, text);

    for (const [index, action] of rule.actions.entries()) {
      if (isTabAction(action) || tabActionTail(rule.actions, index)) {
        // From here on only waits and a tab action remain. An earlier action
        // may have sent the page elsewhere, which would end a wait here, so
        // the service worker runs them and logs how the run ends.
        runtime.activeRunId = null;
        await deps.runTabAction(rule.id, runId, index);

        return;
      }

      if (action.kind === 'wait') {
        deps.log(rule.id, runId, [step('info', describeAction(action))]);
      }

      const result = await runDomAction(action, deps.doc, deps.sleep);
      const description = describeAction(action);

      if (!result.ok) {
        deps.log(
          rule.id,
          runId,
          [step('failed', `${description}: ${result.error}`)],
          'failed',
        );

        return;
      }

      if (action.kind !== 'wait') {
        deps.log(rule.id, runId, [
          step(
            'ok',
            result.note === '' ? description : `${description}: ${result.note}`,
          ),
        ]);
      }
    }

    deps.log(rule.id, runId, [], 'fired');
  }

  async function fire(ruleId: string, url: string): Promise<void> {
    const rule = state.rules.find((candidate) => candidate.id === ruleId);
    const runtime = runtimeOf(ruleId);

    if (!rule || deps.getUrl() !== url || !isMet(rule, url)) {
      // The match went away during the delay. The next match starts over.
      runtime.matchedUrl = null;

      return;
    }

    if (runtime.runs >= MAX_RUNS_PER_PAGE) {
      if (!runtime.capped) {
        runtime.capped = true;
        deps.log(
          rule.id,
          deps.createRunId(),
          [
            runStep(
              deps.now(),
              'failed',
              `Stopped after ${MAX_RUNS_PER_PAGE} runs on this page`,
            ),
          ],
          'failed',
        );
      }

      return;
    }

    const runId = deps.createRunId();

    runtime.running = true;
    runtime.activeRunId = runId;
    runtime.firedUrl = url;
    runtime.lastRunAt = deps.now();
    runtime.runs += 1;
    deps.log(rule.id, runId, [
      runStep(deps.now(), 'info', describeTrigger(rule)),
    ]);

    try {
      await runActions(rule, runId, runtime);
    } catch (error) {
      deps.log(
        rule.id,
        runId,
        [runStep(deps.now(), 'failed', String(error))],
        'failed',
      );
    } finally {
      runtime.running = false;
      runtime.activeRunId = null;
    }
  }

  function schedule(rule: Rule, runtime: RuleRuntime, url: string): void {
    const cooldown =
      rule.trigger === 'match' && rule.runMode === 'every-match'
        ? runtime.lastRunAt + EVERY_MATCH_COOLDOWN_MS - deps.now()
        : 0;
    const handle = deps.setTimer(
      () => {
        runtime.pending = null;
        void fire(rule.id, url);
      },
      Math.max(rule.delayMs, cooldown, 0),
    );

    runtime.pending = { handle };
  }

  /** One check per page load: the page's later changes are not followed. */
  function checkOnLoad(rule: Rule, url: string): void {
    const runtime = runtimeOf(rule.id);

    if (
      !targetsUrl(rule, url) ||
      !hasReached(rule.loadAt) ||
      runtime.loadCheckedUrl === url
    ) {
      return;
    }

    // A single-page app's change of address counts as a new page load.
    runtime.loadCheckedUrl = url;
    cancel(runtime);

    if (evaluateConditions(rule.conditions, deps.doc) && !runtime.running) {
      schedule(rule, runtime, url);
    }
  }

  function checkWatched(rule: Rule, url: string): void {
    const runtime = runtimeOf(rule.id);

    runtime.lastCheckAt = deps.now();

    if (!isMet(rule, url)) {
      cancel(runtime);
      runtime.matchedUrl = null;

      return;
    }

    // Watched rules are edge-triggered: only a new match, or the same match
    // at a new URL, schedules a run.
    if (runtime.matchedUrl === url) {
      return;
    }

    cancel(runtime);
    runtime.matchedUrl = url;

    const alreadyRan = rule.runMode === 'once' && runtime.firedUrl === url;

    if (!alreadyRan && !runtime.running) {
      schedule(rule, runtime, url);
    }
  }

  function evaluate(): void {
    const url = deps.getUrl();

    for (const rule of state.rules) {
      if (rule.trigger === 'load') {
        checkOnLoad(rule, url);
      } else {
        checkWatched(rule, url);
      }
    }
  }

  function pageChanged(): void {
    const url = deps.getUrl();

    for (const rule of state.rules) {
      const runtime = runtimeOf(rule.id);

      if (
        rule.trigger !== 'match' ||
        !targetsUrl(rule, url) ||
        runtime.queuedCheck
      ) {
        continue;
      }

      const wait = runtime.lastCheckAt + rule.checkEveryMs - deps.now();

      if (wait <= 0) {
        checkWatched(rule, url);
        continue;
      }

      // Changes inside the interval are not lost: one check follows it.
      runtime.queuedCheck = {
        handle: deps.setTimer(() => {
          const current = state.rules.find(
            (candidate) => candidate.id === rule.id,
          );

          runtime.queuedCheck = null;

          if (current?.trigger === 'match') {
            checkWatched(current, deps.getUrl());
          }
        }, wait),
      };
    }
  }

  function update(next: EngineState): void {
    const previous = new Map(
      state.rules.map((rule) => [rule.id, JSON.stringify(rule)]),
    );
    const kept = new Set<string>();

    for (const rule of next.rules) {
      // An edited rule starts fresh, so saving it re-arms it on open pages.
      if (previous.get(rule.id) === JSON.stringify(rule)) {
        kept.add(rule.id);
      }
    }

    for (const [ruleId, runtime] of runtimes) {
      if (!kept.has(ruleId)) {
        discard(runtime);
        runtimes.delete(ruleId);
      }
    }

    state = next;
  }

  function dispose(): void {
    for (const runtime of runtimes.values()) {
      discard(runtime);
    }

    runtimes.clear();
    state = { enabled: false, rules: [] };
  }

  function pageHidden(): void {
    for (const [ruleId, runtime] of runtimes) {
      if (runtime.activeRunId !== null) {
        deps.log(ruleId, runtime.activeRunId, [
          runStep(
            deps.now(),
            'info',
            'The page was unloaded before the rule finished: it navigated, reloaded or closed',
          ),
        ]);
        runtime.activeRunId = null;
      }
    }
  }

  return {
    update,
    evaluate,
    pageChanged,
    pageHidden,
    isWatching: () =>
      state.rules.some(
        (rule) => rule.trigger === 'match' && targetsUrl(rule, deps.getUrl()),
      ),
    dispose,
  };
}
