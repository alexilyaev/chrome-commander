import {
  boolean,
  type InferOutput,
  number,
  object,
  optional,
  picklist,
  safeParse,
  string,
} from 'valibot';
import { applyMerge, planMerge } from './rule-merge';
import { parseRules, type Rule } from './rule-schema';
import { readRulesFile, serializeRules } from './rules-file';
import { sameValue } from './same-value';
import { type KeyValueStore, loadRules, RULES_KEY } from './storage';

export const FILE_SYNC_KEY = 'fileSync';
/** The rules as this profile and the file last agreed on them. */
export const FILE_SYNC_BASE_KEY = 'fileSyncBase';

export const FILE_SYNC_STATUSES = [
  'ok',
  'needs-permission',
  'conflict',
  'missing',
  'invalid',
  'error',
] as const;

export const FILE_SYNC_STATE_SCHEMA = object({
  linked: optional(boolean(), false),
  fileName: optional(string(), ''),
  status: optional(picklist(FILE_SYNC_STATUSES), 'ok'),
  detail: optional(string(), ''),
  /** When rules last moved between this profile and the file. */
  lastSyncAt: optional(number(), 0),
});

export type FileSyncState = InferOutput<typeof FILE_SYNC_STATE_SCHEMA>;
export type FileSyncStatus = FileSyncState['status'];

export const UNLINKED_STATE: FileSyncState = {
  linked: false,
  fileName: '',
  status: 'ok',
  detail: '',
  lastSyncAt: 0,
};

/** The sync file as the sync code sees it; a `FileSystemFileHandle` in Chrome. */
export interface SyncFile {
  /** The current name; it changes when the file is renamed. */
  readonly name: string;
  permission: () => Promise<PermissionState>;
  /** Ask for write access; must run while a click still counts as one. */
  allowWrite: () => Promise<boolean>;
  read: () => Promise<string>;
  write: (text: string) => Promise<void>;
  /** Rename the file in its folder, and keep the link to it. */
  rename: (name: string) => Promise<void>;
  remove: () => Promise<void>;
}

export interface FileSyncDeps {
  store: KeyValueStore;
  /** The linked file, or null when the link to it is gone. */
  openFile: () => Promise<SyncFile | null>;
  forgetFile: () => Promise<void>;
  now: () => number;
  /** Runs one sync at a time across the service worker and the pages. */
  withLock: <T>(task: () => Promise<T>) => Promise<T>;
}

export async function loadFileSyncState(
  store: KeyValueStore,
): Promise<FileSyncState> {
  const stored = await store.get([FILE_SYNC_KEY]);
  const parsed = safeParse(FILE_SYNC_STATE_SCHEMA, stored[FILE_SYNC_KEY]);

  return parsed.success ? parsed.output : UNLINKED_STATE;
}

export async function loadSyncBase(
  store: KeyValueStore,
): Promise<Rule[] | null> {
  const stored = await store.get([FILE_SYNC_BASE_KEY]);
  const raw = stored[FILE_SYNC_BASE_KEY];

  return Array.isArray(raw) ? parseRules(raw).rules : null;
}

function isNotFound(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'NotFoundError';
}

const MISSING_DETAIL =
  'The file was moved, renamed or deleted. Choose it again, or stop syncing.';

/** What the sync file holds now, read once, so a commit can tell if it changed. */
export interface FileSnapshot {
  text: string;
  rules: Rule[];
  kind: 'empty' | 'rules';
}

export type ReadResult =
  | { ok: true; snapshot: FileSnapshot }
  | { ok: false; status: FileSyncStatus; detail: string };

export async function readSyncFile(file: SyncFile): Promise<ReadResult> {
  let text: string;

  try {
    text = await file.read();
  } catch (error) {
    return isNotFound(error)
      ? { ok: false, status: 'missing', detail: MISSING_DETAIL }
      : { ok: false, status: 'error', detail: String(error) };
  }

  const parsed = readRulesFile(text);

  if (parsed.kind === 'invalid') {
    return {
      ok: false,
      status: 'invalid',
      detail: `${file.name} is not a Chrome Commander rules file. Nothing was written to it.`,
    };
  }

  if (parsed.kind === 'rules' && parsed.rejected > 0) {
    // Writing the file back would lose them.
    return {
      ok: false,
      status: 'invalid',
      detail: `${parsed.rejected} rule(s) in ${file.name} could not be read. Fix or remove them in the file; nothing was written to it.`,
    };
  }

  return {
    ok: true,
    snapshot: {
      text,
      kind: parsed.kind,
      rules: parsed.kind === 'rules' ? parsed.rules : [],
    },
  };
}

async function updateState(
  store: KeyValueStore,
  current: FileSyncState,
  patch: Partial<FileSyncState>,
): Promise<FileSyncState> {
  const next = { ...current, ...patch };

  if (!sameValue(next, current)) {
    await store.set({ [FILE_SYNC_KEY]: next });
  }

  return next;
}

function permissionState(file: SyncFile): Partial<FileSyncState> {
  return {
    status: 'needs-permission',
    detail: `Chrome needs your permission again to use ${file.name}.`,
  };
}

/** Another writer, such as the other profile, got to the file first. */
const STALE = 'stale';

/**
 * Give the file, the stored rules and the base `merged`, writing only what
 * differs, and store `state` with them.
 */
async function commit(
  deps: FileSyncDeps,
  file: SyncFile,
  merged: Rule[],
  local: Rule[],
  snapshot: FileSnapshot,
  state: FileSyncState,
): Promise<FileSyncState | typeof STALE> {
  const writeFile =
    snapshot.kind === 'empty' || !sameValue(merged, snapshot.rules);
  const writeLocal = !sameValue(merged, local);

  if (writeFile) {
    // The lock only covers this profile, so look again just before writing.
    if ((await file.read()) !== snapshot.text) {
      return STALE;
    }

    await file.write(serializeRules(merged));
  }

  const next: FileSyncState = {
    ...state,
    status: 'ok',
    detail: '',
    lastSyncAt: writeFile || writeLocal ? deps.now() : state.lastSyncAt,
  };

  // One write, so no reader sees the rules without the base that goes with them.
  await deps.store.set({
    ...(writeLocal && { [RULES_KEY]: merged }),
    [FILE_SYNC_BASE_KEY]: merged,
    [FILE_SYNC_KEY]: next,
  });

  return next;
}

const MAX_ATTEMPTS = 3;

async function syncAttempt(
  deps: FileSyncDeps,
  file: SyncFile,
  state: FileSyncState,
): Promise<FileSyncState | typeof STALE> {
  const read = await readSyncFile(file);

  if (!read.ok) {
    return updateState(deps.store, state, {
      status: read.status,
      detail: read.detail,
    });
  }

  const local = await loadRules(deps.store);
  // An emptied file starts over from this profile's rules.
  const plan =
    read.snapshot.kind === 'empty'
      ? planMerge(local, local, local)
      : planMerge(await loadSyncBase(deps.store), local, read.snapshot.rules);

  if (plan.conflicts.length > 0) {
    return updateState(deps.store, state, {
      status: 'conflict',
      detail: `${plan.conflicts.length} rule(s) changed both here and in ${file.name}.`,
    });
  }

  return commit(deps, file, applyMerge(plan), local, read.snapshot, state);
}

/**
 * Bring this profile and the linked file to the same rules. A rule changed on
 * both sides since they last agreed stops the sync with a `conflict` status,
 * for the options page to settle.
 */
export function syncWithFile(deps: FileSyncDeps): Promise<FileSyncState> {
  return deps.withLock(async () => {
    const state = await loadFileSyncState(deps.store);

    if (!state.linked) {
      return state;
    }

    const file = await deps.openFile();

    if (!file) {
      return updateState(deps.store, state, {
        status: 'missing',
        detail: MISSING_DETAIL,
      });
    }

    if ((await file.permission()) !== 'granted') {
      return updateState(deps.store, state, permissionState(file));
    }

    try {
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        const result = await syncAttempt(deps, file, state);

        if (result !== STALE) {
          return result;
        }
      }

      return await updateState(deps.store, state, {
        status: 'error',
        detail: `${file.name} kept changing while this profile tried to sync it. It will try again later.`,
      });
    } catch (error) {
      return updateState(
        deps.store,
        state,
        error instanceof DOMException && error.name === 'NotAllowedError'
          ? permissionState(file)
          : {
              status: 'error',
              detail: `Could not sync ${file.name}: ${String(error)}`,
            },
      );
    }
  });
}

export interface LinkRequest {
  file: SyncFile;
  /** What the user agreed to: the rules both sides will hold. */
  rules: Rule[];
  /** The local rules and file text the user saw when deciding. */
  local: Rule[];
  fileText: string;
}

/**
 * Link `file` and give both sides `rules`. Returns false, with nothing
 * written, when the local rules or the file changed while the user was
 * deciding; the decision has to be made again on what is there now.
 */
export function linkFile(
  deps: FileSyncDeps,
  request: LinkRequest,
): Promise<boolean> {
  return deps.withLock(async () => {
    const { file } = request;
    const local = await loadRules(deps.store);
    const fileText = await file.read().catch(() => null);

    if (!sameValue(local, request.local) || fileText !== request.fileText) {
      return false;
    }

    const linked: FileSyncState = {
      linked: true,
      fileName: file.name,
      status: 'ok',
      detail: '',
      lastSyncAt: deps.now(),
    };
    // The file the user saw, so the check before writing compares with it.
    const parsed = readRulesFile(request.fileText);
    const snapshot: FileSnapshot = {
      text: request.fileText,
      kind: parsed.kind === 'rules' ? 'rules' : 'empty',
      rules: parsed.kind === 'rules' ? parsed.rules : [],
    };
    const result = await commit(
      deps,
      file,
      request.rules,
      local,
      snapshot,
      linked,
    );

    return result !== STALE;
  });
}

export function unlinkFile(deps: FileSyncDeps): Promise<void> {
  return deps.withLock(async () => {
    await deps.forgetFile();
    await deps.store.set({
      [FILE_SYNC_KEY]: UNLINKED_STATE,
      [FILE_SYNC_BASE_KEY]: null,
    });
  });
}

export type RenameResult = { ok: true } | { ok: false; detail: string };

function renameError(error: unknown, name: string): string {
  if (error instanceof DOMException) {
    switch (error.name) {
      case 'NotAllowedError':
        return 'Chrome was not allowed to rename the file. It needs permission to change the folder the file is in.';
      case 'NotFoundError':
        return MISSING_DETAIL;
      case 'InvalidModificationError':
      case 'NoModificationAllowedError':
        return `Could not rename it to ${name}; a file with that name may already exist.`;
      default:
        break;
    }
  }

  return `Could not rename it to ${name}: ${String(error)}`;
}

export type MoveResult =
  { ok: true; removedOld: boolean } | { ok: false; detail: string };

/**
 * Link `target` in place of the linked file, with the same contents, and
 * delete the old file. For a rename Chrome will not do in place: that needs
 * write access to the file's folder, and a file linked on its own has none.
 */
export function moveToFile(
  deps: FileSyncDeps,
  target: SyncFile,
  remember: () => Promise<void>,
): Promise<MoveResult> {
  return deps.withLock(async () => {
    const state = await loadFileSyncState(deps.store);
    const current = state.linked ? await deps.openFile() : null;

    if (!current) {
      return { ok: false, detail: 'The file is no longer linked.' };
    }

    const read = await readSyncFile(current);

    if (!read.ok) {
      return { ok: false, detail: read.detail };
    }

    await target.write(read.snapshot.text);
    await remember();
    await updateState(deps.store, state, { fileName: target.name });

    try {
      await current.remove();

      return { ok: true, removedOld: true };
    } catch {
      return { ok: true, removedOld: false };
    }
  });
}

/** Rename the linked file. Other profiles linked to it lose it and must choose it again. */
export function renameFile(
  deps: FileSyncDeps,
  name: string,
): Promise<RenameResult> {
  return deps.withLock(async () => {
    const state = await loadFileSyncState(deps.store);
    const file = state.linked ? await deps.openFile() : null;

    if (!file) {
      return { ok: false, detail: 'The file is no longer linked.' };
    }

    try {
      await file.rename(name);
    } catch (error) {
      return { ok: false, detail: renameError(error, name) };
    }

    await updateState(deps.store, state, { fileName: file.name });

    return { ok: true };
  });
}
