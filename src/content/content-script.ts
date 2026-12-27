import { safeParse } from 'valibot';
import {
  ACTION_RESULT_SCHEMA,
  actionFailed,
  type ActionResult,
  CLOSE_COUNTDOWN_MESSAGE_SCHEMA,
  type Message,
} from '../shared/messages';
import {
  loadRules,
  loadSettings,
  RULES_KEY,
  SETTINGS_KEY,
} from '../shared/storage';
import { createCloseCountdown } from './countdown';
import { createEngine } from './engine';
import { PAGE_SCRIPTS_PORT } from '../shared/page-scripts';
import { createPageScripts } from './page-scripts';

const store = chrome.storage.local;
let observer: MutationObserver | null = null;
let disposed = false;

/** Reloading or updating the extension orphans the scripts already injected. */
function isOrphaned(): boolean {
  return chrome.runtime?.id === undefined;
}

async function send(message: Message): Promise<ActionResult> {
  try {
    const response: unknown = await chrome.runtime.sendMessage(message);
    const parsed = safeParse(ACTION_RESULT_SCHEMA, response);

    return parsed.success
      ? parsed.output
      : actionFailed('Unexpected response from the service worker');
  } catch (error) {
    if (isOrphaned()) {
      dispose();
    }

    return actionFailed(String(error));
  }
}

const countdown = createCloseCountdown({
  doc: document,
  now: () => Date.now(),
  setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: (handle) => {
    if (typeof handle === 'number') {
      clearTimeout(handle);
    }
  },
});

const engine = createEngine({
  doc: document,
  getUrl: () => location.href,
  getReadyState: () => document.readyState,
  now: () => Date.now(),
  setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: (handle) => {
    if (typeof handle === 'number') {
      clearTimeout(handle);
    }
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  // `crypto.randomUUID` is missing on pages served over plain http.
  createRunId: () =>
    Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join(''),
  runTabAction: (ruleId, runId, actionIndex) =>
    send({ type: 'tab-action', ruleId, runId, actionIndex }),
  log: (ruleId, runId, steps, outcome) => {
    void send({ type: 'run-log', ruleId, runId, steps, outcome });
  },
});

/** Watch the DOM only on pages that some enabled rule is watching. */
function syncObserver(): void {
  const needed = !disposed && engine.isWatching();

  if (needed && !observer) {
    observer = new MutationObserver(() => {
      engine.pageChanged();
    });
    observer.observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  } else if (!needed && observer) {
    observer.disconnect();
    observer = null;
  }
}

function onPageHidden(): void {
  engine.pageHidden();
}

/** The page reached a new stage of loading, or its URL or the rules changed. */
function onPageChanged(): void {
  if (!disposed) {
    syncObserver();
    engine.evaluate();
  }
}

async function refresh(): Promise<void> {
  if (isOrphaned()) {
    dispose();

    return;
  }

  const [settings, rules] = await Promise.all([
    loadSettings(store),
    loadRules(store),
  ]);

  countdown.prune(
    settings.enabled
      ? new Set(rules.filter((rule) => rule.enabled).map((rule) => rule.id))
      : new Set(),
  );
  engine.update({ enabled: settings.enabled, rules });
  onPageChanged();
}

function onStorageChanged(
  changes: Record<string, chrome.storage.StorageChange>,
  area: string,
): void {
  if (area === 'local' && (RULES_KEY in changes || SETTINGS_KEY in changes)) {
    void refresh();
  }
}

function dispose(): void {
  if (disposed) {
    return;
  }

  disposed = true;
  engine.dispose();
  countdown.clear();
  syncObserver();
  document.removeEventListener('DOMContentLoaded', onPageChanged);
  window.removeEventListener('load', onPageChanged);
  window.removeEventListener('popstate', onPageChanged);
  window.removeEventListener('hashchange', onPageChanged);
  window.removeEventListener('pagehide', onPageHidden);

  if ('navigation' in window) {
    navigation.removeEventListener('navigatesuccess', onPageChanged);
  }
}

const pageScripts = createPageScripts();

chrome.runtime.onMessage.addListener((message: unknown, sender) => {
  if (sender.id !== chrome.runtime.id) {
    return;
  }

  const countdownUpdate = safeParse(CLOSE_COUNTDOWN_MESSAGE_SCHEMA, message);

  if (countdownUpdate.success) {
    const { id, ruleId, closeAt } = countdownUpdate.output;

    if (closeAt === null) {
      countdown.stop(id);
    } else {
      countdown.start(id, closeAt, ruleId);
    }

    return;
  }

  pageScripts.update(message);
});
chrome.runtime.onConnect.addListener((port) => {
  if (
    port.name === PAGE_SCRIPTS_PORT &&
    port.sender?.id === chrome.runtime.id
  ) {
    pageScripts.subscribe(port);
  }
});

chrome.storage.onChanged.addListener(onStorageChanged);
document.addEventListener('DOMContentLoaded', onPageChanged);
window.addEventListener('load', onPageChanged);
// Single-page apps change the URL without loading a new document.
window.addEventListener('popstate', onPageChanged);
window.addEventListener('hashchange', onPageChanged);
// A navigation ends this script, and with it any run still in progress.
window.addEventListener('pagehide', onPageHidden);

if ('navigation' in window) {
  navigation.addEventListener('navigatesuccess', onPageChanged);
}

void refresh();
