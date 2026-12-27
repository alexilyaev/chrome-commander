import { safeParse } from 'valibot';
import { createExampleRule } from '../shared/defaults';
import { syncWithFile } from '../shared/file-sync';
import {
  type ActionResult,
  type CloseCountdownMessage,
  MESSAGE_SCHEMA,
} from '../shared/messages';
import {
  DEFAULT_SETTINGS,
  loadSettings,
  RULES_KEY,
  SETTINGS_KEY,
} from '../shared/storage';
import { chromeFileSyncDeps } from '../shared/sync-handle';
import { syncScripts } from '../shared/scripts';
import { logScript } from './script-log';
import { createActivityLog } from './activity-log';
import { createLoopGuard } from './loop-guard';
import {
  handleRunLog,
  handleTabAction,
  type HandlerDeps,
  type Sender,
} from './tab-actions';

/** Chrome stops a service worker that has been idle for 30 seconds. */
const KEEP_ALIVE_MS = 20_000;

const store = chrome.storage.local;
const activityLog = createActivityLog(store);
const fileSync = chromeFileSyncDeps(store);
/** Rules saved in a burst, as by typing in the popup, reach the file once. */
const RULES_SETTLE_MS = 300;
/** Another profile may have changed the file; look at most this often. */
const FILE_CHECK_EVERY_MS = 5000;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
let lastFileCheck = 0;

function syncFile(): void {
  checkScripts();
  lastFileCheck = Date.now();
  void syncWithFile(fileSync).catch((error: unknown) => {
    console.error('File sync failed', error);
  });
}

function syncFileSoon(): void {
  clearTimeout(settleTimer);
  settleTimer = setTimeout(syncFile, RULES_SETTLE_MS);
}

/** Moments the user may have come from another profile, which shares the file. */
function checkFile(): void {
  if (Date.now() - lastFileCheck >= FILE_CHECK_EVERY_MS) {
    syncFile();
  }
}

/** A wait the service worker survives: any extension API call counts as activity. */
async function sleep(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= KEEP_ALIVE_MS) {
    await new Promise((resolve) => {
      setTimeout(resolve, Math.min(left, KEEP_ALIVE_MS));
    });
    await chrome.runtime.getPlatformInfo();
  }
}

/** Active close-tab countdowns per tab, re-pushed after navigation. */
const activeCountdowns = new Map<number, Map<string, CloseCountdownMessage>>();
const COUNTDOWN_RETRY_MS = 100;

function sendTabCountdown(
  tabId: number,
  message: CloseCountdownMessage,
  retry = false,
): void {
  void chrome.tabs.sendMessage(tabId, message, { frameId: 0 }).catch(() => {
    if (!retry) {
      return;
    }

    setTimeout(() => {
      const current = activeCountdowns.get(tabId)?.get(message.id);

      if (current) {
        sendTabCountdown(tabId, current);
      }
    }, COUNTDOWN_RETRY_MS);
  });
}

function handleCloseCountdown(
  tabId: number,
  message: CloseCountdownMessage,
): void {
  if (message.closeAt === null) {
    const forTab = activeCountdowns.get(tabId);

    forTab?.delete(message.id);

    if (forTab?.size === 0) {
      activeCountdowns.delete(tabId);
    }
  } else {
    let forTab = activeCountdowns.get(tabId);

    if (!forTab) {
      forTab = new Map();
      activeCountdowns.set(tabId, forTab);
    }

    forTab.set(message.id, message);
  }

  sendTabCountdown(tabId, message, message.closeAt !== null);
}

const deps: HandlerDeps = {
  store,
  tabs: {
    remove: (tabId) => chrome.tabs.remove(tabId),
    reload: (tabId) => chrome.tabs.reload(tabId),
    update: (tabId, properties) => chrome.tabs.update(tabId, properties),
  },
  guard: createLoopGuard(chrome.storage.session),
  now: () => Date.now(),
  sleep,
  record: activityLog.record,
  onCloseCountdown: handleCloseCountdown,
};

async function seedOnFirstInstall(): Promise<void> {
  const stored = await store.get([RULES_KEY, SETTINGS_KEY]);

  // One write, so no page ever sees the rules without the settings.
  await store.set({
    ...(stored[RULES_KEY] === undefined && {
      [RULES_KEY]: [createExampleRule()],
    }),
    ...(stored[SETTINGS_KEY] === undefined && {
      [SETTINGS_KEY]: DEFAULT_SETTINGS,
    }),
  });
}

async function syncBadge(): Promise<void> {
  const { enabled } = await loadSettings(store);

  await chrome.action.setBadgeText({ text: enabled ? '' : 'OFF' });
  await chrome.action.setBadgeBackgroundColor({ color: '#6b7280' });
  await chrome.action.setTitle({
    title: enabled ? 'Chrome Commander' : 'Chrome Commander (off)',
  });
}

function route(message: unknown, sender: Sender): Promise<ActionResult> | null {
  const parsed = safeParse(MESSAGE_SCHEMA, message);

  if (!parsed.success) {
    return null;
  }

  return parsed.output.type === 'tab-action'
    ? handleTabAction(deps, parsed.output, sender)
    : handleRunLog(deps, parsed.output, sender);
}

chrome.runtime.onInstalled.addListener(() => {
  void seedOnFirstInstall().then(syncBadge).then(syncFile);
  // An update may change what the log is allowed to keep.
  void activityLog.rewrite();
});

chrome.runtime.onStartup.addListener(() => {
  void syncBadge();
  syncFile();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && SETTINGS_KEY in changes) {
    checkScripts();
    void syncBadge();
  }

  if (area === 'local' && RULES_KEY in changes) {
    syncFileSoon();
  }
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) {
    checkFile();
  }
});
chrome.tabs.onActivated.addListener(checkFile);
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading') {
    checkFile();
  }

  if (change.status === 'loading' || change.status === 'complete') {
    const forTab = activeCountdowns.get(tabId);

    if (forTab) {
      for (const message of forTab.values()) {
        sendTabCountdown(tabId, message, change.status === 'loading');
      }
    }
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  activeCountdowns.delete(tabId);
});

chrome.runtime.onMessage.addListener(
  (message: unknown, sender, sendResponse: (result: ActionResult) => void) => {
    // Only this extension's own content scripts may ask for anything.
    if (sender.id !== chrome.runtime.id) {
      return false;
    }

    const handled = route(message, {
      tabId: sender.tab?.id,
      frameId: sender.frameId,
      url: sender.tab?.url ?? sender.url,
      documentUrl: sender.url,
    });

    if (!handled) {
      return false;
    }

    void handled
      .catch((error: unknown) => ({ ok: false, error: String(error) }))
      .then(sendResponse);

    // Keep the message channel open for the asynchronous response.
    return true;
  },
);

function checkScripts(): void {
  void syncScripts(store).catch((error: unknown) => {
    console.error('Script sync failed', error);
  });
}

chrome.runtime.onUserScriptMessage.addListener(
  (message: unknown, sender, reply) => {
    if (sender.id !== chrome.runtime.id) {
      return false;
    }

    void logScript(
      {
        ...deps,
        notify: (tabId, documentId, update) => {
          // The document may have navigated away before its report arrived.
          void chrome.tabs
            .sendMessage(tabId, update, { documentId })
            .catch(() => undefined);
        },
        disable: (id, reason) =>
          syncScripts(store, { id, enabled: false, reason }),
      },
      message,
      sender,
    ).then(
      () => {
        reply();
      },
      (error: unknown) => {
        console.error('Script activity failed', error);
        reply();
      },
    );

    return true;
  },
);
