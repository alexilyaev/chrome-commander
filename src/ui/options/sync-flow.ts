import {
  DEFAULT_SYNC_FILE_NAME,
  normalizeFileName,
} from '../../shared/file-name';
import {
  type FileSyncDeps,
  linkFile,
  loadSyncBase,
  moveToFile,
  readSyncFile,
  renameFile,
  type SyncFile,
  syncWithFile,
} from '../../shared/file-sync';
import {
  applyMerge,
  type ConflictChoice,
  type MergePlan,
  planMerge,
  type RuleConflict,
} from '../../shared/rule-merge';
import type { Rule } from '../../shared/rule-schema';
import { loadRules } from '../../shared/storage';

export type LinkMode = 'merge' | 'replace';

/** What to do when the name the user chose is taken in that folder. */
export type TakenChoice = 'link' | 'rename';

export interface NameRequest {
  /** A file for a new link, or a new name for the linked file. */
  kind: 'new' | 'rename';
  /** The folder the new file goes in, or the linked file's current name. */
  context: string;
  initial: string;
  /** Why the last answer was refused; empty the first time. */
  error: string;
}

/** What the flows need from the page: the pickers, the questions, and the handle store. */
export interface SyncUi {
  /** A picked folder or file; null when the user cancelled. */
  pickFolder: () => Promise<PickedFolder | null>;
  pickExistingFile: () => Promise<PickedFile | null>;
  /** The name typed, as typed; null when the user cancelled. */
  askFileName: (request: NameRequest) => Promise<string | null>;
  nameTaken: (
    fileName: string,
    folderName: string,
  ) => Promise<TakenChoice | null>;
  /**
   * Whether Chrome can rename the linked file where it is: it needs write
   * access to the folder, which only a file made with New file… comes with.
   */
  canRenameInPlace: () => Promise<boolean>;
  /** Why the linked file cannot take `name` in its folder, or null. */
  renameRefusal: (name: string) => Promise<string | null>;
  /**
   * Chrome's save window, in the linked file's folder: the file to move the
   * rules to. 'same' when the user picked the linked file itself.
   */
  pickRenamedFile: (currentName: string) => Promise<PickedFile | 'same' | null>;
  /** The file is empty: write this profile's rules to it? */
  confirmFill: (fileName: string, ruleCount: number) => Promise<boolean>;
  chooseMode: (
    fileName: string,
    fileRuleCount: number,
    localRuleCount: number,
  ) => Promise<LinkMode | null>;
  /** Which version to keep; null when the user gave up on the whole thing. */
  resolveConflict: (
    conflict: RuleConflict,
    position: number,
    total: number,
  ) => Promise<ConflictChoice | null>;
}

export interface PickedFile {
  file: SyncFile;
  /** Keep the file for the service worker and later visits. */
  remember: () => Promise<void>;
}

export interface PickedFolder {
  name: string;
  has: (fileName: string) => Promise<boolean>;
  /** The file of that name, created empty when there is none. */
  file: (fileName: string) => Promise<PickedFile>;
}

export type FlowResult =
  | { kind: 'linked'; message: string }
  | { kind: 'cancelled' }
  | { kind: 'failed'; message: string };

const CHANGED_MEANWHILE =
  'The rules or the file changed while you were deciding. Nothing was written; try again.';
const NO_WRITE_ACCESS =
  'Chrome was not allowed to change the file, so it is not linked.';

async function chooseAll(
  plan: MergePlan,
  ui: SyncUi,
): Promise<Map<string, ConflictChoice> | null> {
  const choices = new Map<string, ConflictChoice>();

  for (const [index, conflict] of plan.conflicts.entries()) {
    const choice = await ui.resolveConflict(
      conflict,
      index + 1,
      plan.conflicts.length,
    );

    if (choice === null) {
      return null;
    }

    choices.set(conflict.id, choice);
  }

  return choices;
}

async function finish(
  deps: FileSyncDeps,
  picked: PickedFile,
  rules: Rule[],
  local: Rule[],
  fileText: string,
  message: string,
): Promise<FlowResult> {
  await picked.remember();

  const linked = await linkFile(deps, {
    file: picked.file,
    rules,
    local,
    fileText,
  });

  return linked
    ? { kind: 'linked', message }
    : { kind: 'failed', message: CHANGED_MEANWHILE };
}

function syncedMessage(fileName: string, count: number): string {
  return `Syncing ${count} rule(s) with ${fileName}.`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Create a file in a folder the user picks, under a name they choose, and
 * fill it with this profile's rules. A name already taken there, as by a
 * file another profile syncs with, is linked as an existing file instead.
 */
export async function linkNewFile(
  deps: FileSyncDeps,
  ui: SyncUi,
): Promise<FlowResult> {
  const folder = await ui.pickFolder();

  if (!folder) {
    return { kind: 'cancelled' };
  }

  let initial = DEFAULT_SYNC_FILE_NAME;
  let error = '';

  for (;;) {
    const answer = await ui.askFileName({
      kind: 'new',
      context: folder.name,
      initial,
      error,
    });

    if (answer === null) {
      return { kind: 'cancelled' };
    }

    const checked = normalizeFileName(answer);

    initial = answer;

    if (!checked.ok) {
      error = checked.error;
      continue;
    }

    const { name } = checked;

    if (await folder.has(name)) {
      const choice = await ui.nameTaken(name, folder.name);

      if (choice === null) {
        return { kind: 'cancelled' };
      }

      if (choice === 'rename') {
        error = '';
        continue;
      }
    }

    let picked: PickedFile;

    try {
      picked = await folder.file(name);
    } catch (failure) {
      // Such as a name the operating system refuses, or a folder of that name.
      error = `Could not create ${name}: ${errorText(failure)}`;
      continue;
    }

    // The user chose this file by name, so an empty one is filled unasked.
    return linkPickedFile(deps, ui, picked, false);
  }
}

/** Link a file the user picks. */
export async function linkExistingFile(
  deps: FileSyncDeps,
  ui: SyncUi,
): Promise<FlowResult> {
  const picked = await ui.pickExistingFile();

  return picked
    ? linkPickedFile(deps, ui, picked, true)
    : { kind: 'cancelled' };
}

/**
 * An empty file gets this profile's rules, after a yes unless the user just
 * created it; one with rules is merged with them, or replaces them, as the
 * user chooses.
 */
async function linkPickedFile(
  deps: FileSyncDeps,
  ui: SyncUi,
  picked: PickedFile,
  askBeforeFilling: boolean,
): Promise<FlowResult> {
  const { file } = picked;
  const read = await readSyncFile(file);

  if (!read.ok) {
    return { kind: 'failed', message: read.detail };
  }

  const { snapshot } = read;
  const local = await loadRules(deps.store);

  if (snapshot.rules.length === 0) {
    if (askBeforeFilling && !(await ui.confirmFill(file.name, local.length))) {
      return { kind: 'cancelled' };
    }

    if (!(await file.allowWrite())) {
      return { kind: 'failed', message: NO_WRITE_ACCESS };
    }

    return finish(
      deps,
      picked,
      local,
      local,
      snapshot.text,
      syncedMessage(file.name, local.length),
    );
  }

  const mode = await ui.chooseMode(
    file.name,
    snapshot.rules.length,
    local.length,
  );

  if (mode === null) {
    return { kind: 'cancelled' };
  }

  // Asked straight after the click, while Chrome still counts it as one.
  if (!(await file.allowWrite())) {
    return { kind: 'failed', message: NO_WRITE_ACCESS };
  }

  let rules = snapshot.rules;

  if (mode === 'merge') {
    const plan = planMerge(null, local, snapshot.rules);
    const choices = await chooseAll(plan, ui);

    if (!choices) {
      return { kind: 'cancelled' };
    }

    rules = applyMerge(plan, choices);
  }

  return finish(
    deps,
    picked,
    rules,
    local,
    snapshot.text,
    syncedMessage(file.name, rules.length),
  );
}

/** Give the linked file a name the user chooses. */
export async function renameLinkedFile(
  deps: FileSyncDeps,
  ui: SyncUi,
): Promise<FlowResult> {
  const file = await deps.openFile();

  if (!file) {
    return { kind: 'failed', message: 'The file is no longer linked.' };
  }

  if (!(await ui.canRenameInPlace())) {
    return saveUnderNewName(deps, ui, file);
  }

  const current = file.name;
  let initial = current;
  let error = '';

  for (;;) {
    const answer = await ui.askFileName({
      kind: 'rename',
      context: current,
      initial,
      error,
    });

    if (answer === null) {
      return { kind: 'cancelled' };
    }

    const checked = normalizeFileName(answer);

    initial = answer;

    if (!checked.ok) {
      error = checked.error;
      continue;
    }

    if (checked.name === current) {
      return { kind: 'cancelled' };
    }

    const refusal = await ui.renameRefusal(checked.name);

    if (refusal !== null) {
      error = refusal;
      continue;
    }

    const renamed = await renameFile(deps, checked.name);

    if (renamed.ok) {
      return { kind: 'linked', message: renamedMessage(current, checked.name) };
    }

    error = renamed.detail;
  }
}

function renamedMessage(from: string, to: string, leftBehind = false): string {
  const old = leftBehind
    ? ` Chrome could not delete ${from}; delete it yourself.`
    : '';

  return `Renamed ${from} to ${to}.${old} Other profiles synced with it need to choose it again.`;
}

/** Rename through Chrome's save window: the rules move to the file picked there. */
async function saveUnderNewName(
  deps: FileSyncDeps,
  ui: SyncUi,
  file: SyncFile,
): Promise<FlowResult> {
  const current = file.name;
  // Picking the linked file itself may leave it empty; it is put back.
  const before = await file.read().catch(() => null);
  const picked = await ui.pickRenamedFile(current);

  if (picked === null) {
    return { kind: 'cancelled' };
  }

  if (picked === 'same') {
    if (before !== null && (await file.read()) !== before) {
      await file.write(before);
    }

    return { kind: 'cancelled' };
  }

  const moved = await moveToFile(deps, picked.file, picked.remember);

  return moved.ok
    ? {
        kind: 'linked',
        message: renamedMessage(current, picked.file.name, !moved.removedOld),
      }
    : { kind: 'failed', message: moved.detail };
}

/** Settle the rules that changed both here and in the file since the last sync. */
export async function resolveSyncConflicts(
  deps: FileSyncDeps,
  ui: SyncUi,
): Promise<FlowResult> {
  const file = await deps.openFile();

  if (!file) {
    return { kind: 'failed', message: 'The file is no longer linked.' };
  }

  const read = await readSyncFile(file);

  if (!read.ok) {
    return { kind: 'failed', message: read.detail };
  }

  const local = await loadRules(deps.store);
  const plan = planMerge(
    await loadSyncBase(deps.store),
    local,
    read.snapshot.rules,
  );

  if (plan.conflicts.length === 0) {
    await syncWithFile(deps);

    return { kind: 'linked', message: 'Nothing left to resolve.' };
  }

  const choices = await chooseAll(plan, ui);

  if (!choices) {
    return { kind: 'cancelled' };
  }

  const rules = applyMerge(plan, choices);
  const linked = await linkFile(deps, {
    file,
    rules,
    local,
    fileText: read.snapshot.text,
  });

  return linked
    ? { kind: 'linked', message: syncedMessage(file.name, rules.length) }
    : { kind: 'failed', message: CHANGED_MEANWHILE };
}
