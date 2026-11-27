import {
  ACTIVITY_KEY,
  type ActivityEntry,
  type ActivityOutcome,
  type KeyValueStore,
  loadActivity,
  MAX_ACTIVITY_ENTRIES,
  MAX_RUN_STEPS,
  pageAddress,
  type RunStep,
} from '../shared/storage';

/** What a new log entry needs beyond its steps. */
export interface RunStart {
  at: number;
  ruleId: string;
  ruleName: string;
  url: string;
}

export interface RunUpdate {
  steps: RunStep[];
  /** Ends the run. Until then the entry reads `unfinished`. */
  outcome?: ActivityOutcome;
  detail?: string;
}

export interface ActivityLog {
  /**
   * Add to a run's entry. `start` creates the entry when the run has none
   * yet; without it, an update for an unknown run is dropped.
   */
  record: (
    runId: string,
    update: RunUpdate,
    start: RunStart | null,
  ) => Promise<void>;
  /** Save the stored entries again, in the form this version reads them. */
  rewrite: () => Promise<void>;
}

function applyUpdate(entry: ActivityEntry, update: RunUpdate): ActivityEntry {
  return {
    ...entry,
    // Messages from a page and the service worker's own steps can land out
    // of order; the sort is stable, so equal times keep their order.
    steps: [...entry.steps, ...update.steps]
      .sort((first, second) => first.at - second.at)
      .slice(0, MAX_RUN_STEPS),
    outcome: update.outcome ?? entry.outcome,
    detail: update.detail ?? entry.detail,
  };
}

function recordRun(
  entries: ActivityEntry[],
  runId: string,
  update: RunUpdate,
  start: RunStart | null,
): ActivityEntry[] {
  if (entries.some((entry) => entry.runId === runId)) {
    return entries.map((entry) =>
      entry.runId === runId ? applyUpdate(entry, update) : entry,
    );
  }

  if (!start) {
    return entries;
  }

  const created: ActivityEntry = {
    ...start,
    url: pageAddress(start.url),
    runId,
    outcome: 'unfinished',
    detail: '',
    steps: [],
  };

  return [applyUpdate(created, update), ...entries];
}

/**
 * Changes are read-modify-write on one storage key, so they run one at a
 * time. Only the service worker writes entries.
 */
export function createActivityLog(store: KeyValueStore): ActivityLog {
  let queue: Promise<void> = Promise.resolve();

  function enqueue(
    change: (entries: ActivityEntry[]) => ActivityEntry[],
  ): Promise<void> {
    const write = async (): Promise<void> => {
      const entries = change(await loadActivity(store));

      await store.set({
        [ACTIVITY_KEY]: entries.slice(0, MAX_ACTIVITY_ENTRIES),
      });
    };

    queue = queue.then(write, write);

    return queue;
  }

  return {
    record: (runId, update, start) =>
      enqueue((entries) => recordRun(entries, runId, update, start)),
    rewrite: () => enqueue((entries) => entries),
  };
}
