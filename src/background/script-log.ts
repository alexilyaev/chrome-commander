import { object, picklist, safeParse, string } from 'valibot';
import { loadLibrary } from '../shared/scripts';
import type { PageScriptUpdate } from '../shared/page-scripts';
import { type KeyValueStore, runStep } from '../shared/storage';
import type { ActivityLog } from './activity-log';
import type { LoopGuard } from './loop-guard';

const REPORT = object({
  id: string(),
  phase: picklist(['started', 'finished', 'failed']),
});

interface ScriptLogDeps {
  store: KeyValueStore;
  guard: LoopGuard;
  record: ActivityLog['record'];
  notify: (tabId: number, documentId: string, update: PageScriptUpdate) => void;
  disable: (id: string, reason: string) => Promise<void>;
  now: () => number;
}

export async function logScript(
  deps: ScriptLogDeps,
  message: unknown,
  sender: Pick<
    chrome.runtime.MessageSender,
    'documentId' | 'frameId' | 'url'
  > & {
    tab?: Pick<chrome.tabs.Tab, 'id'>;
  },
): Promise<void> {
  const parsed = safeParse(REPORT, message);
  const tabId = sender.tab?.id;

  if (
    !parsed.success ||
    sender.frameId !== 0 ||
    tabId === undefined ||
    !sender.documentId ||
    !sender.url
  ) {
    return;
  }

  const { id, phase } = parsed.output;
  const runId = `script:${id}:${sender.documentId}`;
  const at = deps.now();

  if (phase !== 'started') {
    deps.notify(tabId, sender.documentId, { id, phase });
    const failed = phase === 'failed';
    const detail = failed
      ? 'Script failed. See the page console.'
      : 'Script finished';

    await deps.record(
      runId,
      {
        outcome: failed ? 'failed' : 'fired',
        detail,
        steps: [runStep(at, failed ? 'failed' : 'ok', detail)],
      },
      null,
    );

    return;
  }

  const { scripts } = await loadLibrary(deps.store);
  const script = scripts.find((item) => item.id === id);

  if (!script?.enabled || !script.metadata) {
    return;
  }

  const start = {
    at,
    ruleId: id,
    ruleName: script.metadata.name,
    url: sender.url,
  };

  deps.notify(tabId, sender.documentId, {
    id,
    phase,
    at,
    name: script.metadata.name,
    fileName: script.fileName,
  });

  await deps.record(
    runId,
    {
      steps: [
        runStep(at, 'info', `Script started at ${script.metadata.runAt}`),
      ],
    },
    start,
  );

  // document_start cannot wait for a worker round trip. Stop future loads.
  if (!(await deps.guard.allow(tabId, id, at))) {
    const reason =
      'Too many script runs in one tab. Switched off to stop a possible reload loop.';

    await deps.disable(id, reason);
    await deps.record(runId, { steps: [runStep(at, 'info', reason)] }, null);
  }
}
