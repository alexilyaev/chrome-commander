import { describeAction, ruleTitle } from '../shared/describe';
import {
  ACTION_OK,
  actionFailed,
  type ActionResult,
  type CloseCountdownMessage,
  type RunLogMessage,
  type TabActionMessage,
} from '../shared/messages';
import {
  type Rule,
  type TabAction,
  tabActionTail,
} from '../shared/rule-schema';
import {
  type ActivityOutcome,
  type KeyValueStore,
  loadRules,
  loadSettings,
  runStep,
} from '../shared/storage';
import { matchesUrl } from '../shared/url-pattern';
import type { ActivityLog, RunStart } from './activity-log';
import type { LoopGuard } from './loop-guard';

/** The slice of `chrome.tabs` the service worker drives. */
export interface TabsApi {
  remove: (tabId: number) => Promise<unknown>;
  reload: (tabId: number) => Promise<unknown>;
  update: (tabId: number, properties: { url: string }) => Promise<unknown>;
}

/** Where a message came from, as Chrome reports it. */
export interface Sender {
  tabId: number | undefined;
  frameId: number | undefined;
  /** The tab's address now. It follows a single-page app's URL changes. */
  url: string | undefined;
  /**
   * The address the sending document loaded with. It still names the page a
   * rule ran on when that page's last action has already sent the tab on.
   */
  documentUrl: string | undefined;
}

export interface HandlerDeps {
  store: KeyValueStore;
  tabs: TabsApi;
  guard: LoopGuard;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  record: ActivityLog['record'];
  onCloseCountdown?: (tabId: number, message: CloseCountdownMessage) => void;
}

async function perform(
  tabs: TabsApi,
  tabId: number,
  action: TabAction,
): Promise<void> {
  switch (action.kind) {
    case 'close-tab':
      await tabs.remove(tabId);
      break;
    case 'reload':
      await tabs.reload(tabId);
      break;
    case 'navigate':
      await tabs.update(tabId, { url: action.url });
      break;
  }
}

/** The sender's address that the rule targets, if either of them is. */
function targetedUrl(rule: Rule, sender: Sender): string | undefined {
  return [sender.url, sender.documentUrl].find(
    (url) => url !== undefined && matchesUrl(rule.urlPattern, url),
  );
}

function startOf(deps: HandlerDeps, rule: Rule, sender: Sender): RunStart {
  return {
    at: deps.now(),
    ruleId: rule.id,
    ruleName: ruleTitle(rule),
    url: targetedUrl(rule, sender) ?? '',
  };
}

/** Close a run's entry with a step saying how it ended. */
async function end(
  deps: HandlerDeps,
  runId: string,
  start: RunStart | null,
  outcome: ActivityOutcome,
  text: string,
): Promise<void> {
  await deps.record(
    runId,
    {
      steps: [runStep(deps.now(), outcome === 'fired' ? 'ok' : 'failed', text)],
      outcome,
      detail: outcome === 'fired' ? '' : text,
    },
    start,
  );
}

async function ruleAndSwitch(
  deps: HandlerDeps,
  ruleId: string,
): Promise<Rule | string> {
  const [settings, rules] = await Promise.all([
    loadSettings(deps.store),
    loadRules(deps.store),
  ]);
  const rule = rules.find((candidate) => candidate.id === ruleId);

  if (!settings.enabled) {
    return 'Chrome Commander is turned off';
  }

  return rule?.enabled ? rule : 'The rule no longer exists or is turned off';
}

/**
 * Find the rule a message names and confirm it may act on the sender's page.
 * The content script already checked all of this; checking again here keeps
 * the privileged side from trusting a message on its word.
 */
async function authorize(
  deps: HandlerDeps,
  ruleId: string,
  sender: Sender,
): Promise<Rule | string> {
  if (sender.tabId === undefined || sender.url === undefined) {
    return 'The message did not come from a tab';
  }

  if (sender.frameId !== 0) {
    return 'Rules run in the top frame only';
  }

  const rule = await ruleAndSwitch(deps, ruleId);

  if (typeof rule !== 'string' && targetedUrl(rule, sender) === undefined) {
    return 'The rule does not target this page';
  }

  return rule;
}

export async function handleTabAction(
  deps: HandlerDeps,
  message: TabActionMessage,
  sender: Sender,
): Promise<ActionResult> {
  const { runId } = message;
  const rule = await authorize(deps, message.ruleId, sender);

  if (typeof rule === 'string' || sender.tabId === undefined) {
    const reason = typeof rule === 'string' ? rule : 'No tab';

    // No entry is started for a request that was turned away.
    await end(deps, runId, null, 'failed', reason);

    return actionFailed(reason);
  }

  const start = startOf(deps, rule, sender);
  const tail = tabActionTail(rule.actions, message.actionIndex);

  if (!tail) {
    const reason = 'The rule has no tab action at that position';

    await end(deps, runId, start, 'failed', reason);

    return actionFailed(reason);
  }

  let countdownActive = false;

  try {
    for (const wait of tail.waits) {
      await deps.record(
        runId,
        { steps: [runStep(deps.now(), 'info', describeAction(wait))] },
        start,
      );
      await deps.sleep(wait.ms);
    }

    // A wait is long enough for the user to have switched the rule off.
    if (tail.waits.length > 0) {
      const stopped = await ruleAndSwitch(deps, rule.id);

      if (typeof stopped === 'string') {
        await end(deps, runId, start, 'failed', stopped);

        return actionFailed(stopped);
      }
    }

    if (tail.action.kind === 'close-tab' && tail.action.showCountdown) {
      const countdownMs = tail.action.countdownSeconds * 1000;

      await deps.record(
        runId,
        {
          steps: [
            runStep(
              deps.now(),
              'info',
              `countdown ${tail.action.countdownSeconds} s`,
            ),
          ],
        },
        start,
      );
      countdownActive = true;
      deps.onCloseCountdown?.(sender.tabId, {
        type: 'close-countdown',
        id: runId,
        ruleId: rule.id,
        closeAt: deps.now() + countdownMs,
      });
      await deps.sleep(countdownMs);

      // The countdown is long enough for the user to have switched the rule off.
      const stopped = await ruleAndSwitch(deps, rule.id);

      if (typeof stopped === 'string') {
        await end(deps, runId, start, 'failed', stopped);

        return actionFailed(stopped);
      }
    }

    const description = describeAction(tail.action);
    const unloadsIntoRule = tail.action.kind !== 'close-tab';

    if (
      unloadsIntoRule &&
      !(await deps.guard.allow(sender.tabId, rule.id, deps.now()))
    ) {
      const reason = `${description}: stopped, the rule kept re-triggering on this tab`;

      await end(deps, runId, start, 'blocked', reason);

      return actionFailed(reason);
    }

    try {
      await perform(deps.tabs, sender.tabId, tail.action);
    } catch (error) {
      const reason = `${description}: ${String(error)}`;

      await end(deps, runId, start, 'failed', reason);

      return actionFailed(reason);
    }

    await end(deps, runId, start, 'fired', description);

    return ACTION_OK;
  } finally {
    if (countdownActive) {
      deps.onCloseCountdown?.(sender.tabId, {
        type: 'close-countdown',
        id: runId,
        ruleId: rule.id,
        closeAt: null,
      });
    }
  }
}

/** Steps a page reports about a run it is carrying out. */
export async function handleRunLog(
  deps: HandlerDeps,
  message: RunLogMessage,
  sender: Sender,
): Promise<ActionResult> {
  const rule = await authorize(deps, message.ruleId, sender);
  const failure = message.steps.findLast((step) => step.status === 'failed');

  await deps.record(
    message.runId,
    {
      steps: message.steps,
      ...(message.outcome && { outcome: message.outcome }),
      ...(message.outcome === 'failed' && { detail: failure?.text ?? '' }),
    },
    // Only a page the rule targets may start an entry. Later steps of a run
    // are kept even if the page has moved on or the rule was switched off.
    typeof rule === 'string' ? null : startOf(deps, rule, sender),
  );

  return ACTION_OK;
}
