import { describe, expect, test } from 'bun:test';
import {
  FILE_SYNC_BASE_KEY,
  FILE_SYNC_KEY,
  type FileSyncDeps,
  type FileSyncState,
  loadFileSyncState,
  type SyncFile,
  syncWithFile,
  unlinkFile,
} from '../src/shared/file-sync';
import { applyMerge, planMerge } from '../src/shared/rule-merge';
import type { Rule } from '../src/shared/rule-schema';
import { readRulesFile, serializeRules } from '../src/shared/rules-file';
import { loadRules, RULES_KEY } from '../src/shared/storage';
import { normalizeFileName } from '../src/shared/file-name';
import {
  linkExistingFile,
  linkNewFile,
  type LinkMode,
  type NameRequest,
  renameLinkedFile,
  type SyncUi,
  type TakenChoice,
} from '../src/ui/options/sync-flow';
import { createMemoryStore, makeRule } from './lib/fakes';

const a = makeRule({ id: 'a', name: 'A' });
const b = makeRule({ id: 'b', name: 'B' });
const c = makeRule({ id: 'c', name: 'C' });

function edited(rule: Rule, name: string): Rule {
  return { ...rule, name };
}

interface FakeFile extends SyncFile {
  name: string;
  text: string;
  writes: number;
  granted: PermissionState;
  canWrite: boolean;
  /** What a rename throws, to play a name the system refuses. */
  renameError?: DOMException;
  /** Runs before each read, to play another profile writing meanwhile. */
  beforeRead?: () => void;
}

function createFile(text = ''): FakeFile {
  const file: FakeFile = {
    name: 'rules.json',
    text,
    writes: 0,
    granted: 'granted',
    canWrite: true,
    permission: () => Promise.resolve(file.granted),
    allowWrite: () => Promise.resolve(file.canWrite),
    rename: (name) => {
      if (file.renameError) {
        return Promise.reject(file.renameError);
      }

      file.name = name;

      return Promise.resolve();
    },
    remove: () => Promise.resolve(),
    read: () => {
      file.beforeRead?.();

      return Promise.resolve(file.text);
    },
    write: (next) => {
      file.text = next;
      file.writes += 1;

      return Promise.resolve();
    },
  };

  return file;
}

function fileRules(file: FakeFile): Rule[] {
  const parsed = readRulesFile(file.text);

  return parsed.kind === 'rules' ? parsed.rules : [];
}

const LINKED: FileSyncState = {
  linked: true,
  fileName: 'rules.json',
  status: 'ok',
  detail: '',
  lastSyncAt: 0,
};

function setup(options: {
  local: Rule[];
  base?: Rule[] | null;
  file?: FakeFile | null;
  linked?: boolean;
}): {
  deps: FileSyncDeps;
  store: ReturnType<typeof createMemoryStore>;
  file: FakeFile | null;
} {
  const store = createMemoryStore({
    [RULES_KEY]: options.local,
    ...(options.linked !== false && { [FILE_SYNC_KEY]: LINKED }),
    ...(options.base !== undefined && { [FILE_SYNC_BASE_KEY]: options.base }),
  });
  let file = options.file === undefined ? createFile() : options.file;

  return {
    store,
    get file() {
      return file;
    },
    deps: {
      store,
      openFile: () => Promise.resolve(file),
      forgetFile: () => {
        file = null;

        return Promise.resolve();
      },
      now: () => 1000,
      withLock: (task) => task(),
    },
  };
}

describe('readRulesFile', () => {
  test('tells an empty file from one that is not a rules file', () => {
    expect(readRulesFile('  \n')).toEqual({ kind: 'empty' });
    expect(readRulesFile('not json')).toEqual({ kind: 'invalid' });
    expect(readRulesFile('{"rules": 3}')).toEqual({ kind: 'invalid' });
  });

  test('keeps the ids of the rules it reads', () => {
    expect(readRulesFile(serializeRules([a, b]))).toEqual({
      kind: 'rules',
      rules: [a, b],
      rejected: 0,
    });
  });

  test('refuses a file written by a newer version', () => {
    expect(readRulesFile(JSON.stringify({ version: 2, rules: [a] }))).toEqual({
      kind: 'invalid',
    });
  });
});

describe('planMerge without a base', () => {
  test('keeps the rules only one side has, file order first', () => {
    const plan = planMerge(null, [c, a], [b, a]);

    expect(plan.conflicts).toEqual([]);
    expect(applyMerge(plan)).toEqual([b, a, c]);
  });

  test('a rule both sides hold in different versions is a conflict', () => {
    const mine = edited(a, 'Mine');
    const plan = planMerge(null, [mine, b], [a]);

    expect(plan.conflicts).toEqual([{ id: 'a', local: mine, remote: a }]);
    expect(applyMerge(plan)).toEqual([mine, b]);
    expect(applyMerge(plan, new Map([['a', 'remote']]))).toEqual([a, b]);
  });

  test('a copy with another id is taken to be the same rule, under the file’s id', () => {
    const copy = { ...a, id: 'copied' };
    const plan = planMerge(null, [copy], [a]);

    expect(plan.conflicts).toEqual([]);
    expect(applyMerge(plan)).toEqual([a]);
  });

  test('two identical copies pair off one to one', () => {
    const twin = { ...a, id: 'a2' };
    const plan = planMerge(
      null,
      [
        { ...a, id: 'x' },
        { ...a, id: 'y' },
      ],
      [a, twin],
    );

    expect(applyMerge(plan)).toEqual([a, twin]);
  });
});

describe('planMerge with a base', () => {
  test('takes a whole side when only it changed, order included', () => {
    expect(applyMerge(planMerge([a, b], [b, a], [a, b]))).toEqual([b, a]);
    expect(applyMerge(planMerge([a, b], [a, b], [b]))).toEqual([b]);
  });

  test('combines changes the two sides made to different rules', () => {
    const plan = planMerge(
      [a, b, c],
      [edited(a, 'A2'), b],
      [a, edited(b, 'B2'), c],
    );

    expect(plan.conflicts).toEqual([]);
    // `c` was deleted here and left alone in the file.
    expect(applyMerge(plan)).toEqual([edited(a, 'A2'), edited(b, 'B2')]);
  });

  test('the same rule changed on both sides is a conflict', () => {
    const plan = planMerge([a], [edited(a, 'Here')], [edited(a, 'There')]);

    expect(plan.conflicts.map((conflict) => conflict.id)).toEqual(['a']);
  });

  test('a rule deleted on one side and changed on the other is a conflict', () => {
    const plan = planMerge([a, b], [b], [edited(a, 'There'), b]);

    expect(plan.conflicts).toEqual([
      { id: 'a', local: null, remote: edited(a, 'There') },
    ]);
    expect(applyMerge(plan)).toEqual([b]);
  });

  test('the same change on both sides agrees', () => {
    const plan = planMerge([a], [edited(a, 'Same')], [edited(a, 'Same')]);

    expect(plan.conflicts).toEqual([]);
    expect(applyMerge(plan)).toEqual([edited(a, 'Same')]);
  });
});

describe('syncWithFile', () => {
  test('does nothing when no file is linked', async () => {
    const { deps, file } = setup({ local: [a], linked: false });

    expect((await syncWithFile(deps)).linked).toBe(false);
    expect(file?.writes).toBe(0);
  });

  test('writes rules changed here to the file', async () => {
    const file = createFile(serializeRules([a]));
    const { deps, store } = setup({ local: [a, b], base: [a], file });

    const state = await syncWithFile(deps);

    expect(state).toMatchObject({ status: 'ok', lastSyncAt: 1000 });
    expect(fileRules(file)).toEqual([a, b]);
    expect(store.data.get(FILE_SYNC_BASE_KEY)).toEqual([a, b]);
  });

  test('brings in rules changed in the file', async () => {
    const file = createFile(serializeRules([edited(a, 'There')]));
    const { deps, store } = setup({ local: [a], base: [a], file });

    await syncWithFile(deps);

    expect(await loadRules(store)).toEqual([edited(a, 'There')]);
    expect(file.writes).toBe(0);
  });

  test('a second sync with nothing new writes nothing', async () => {
    const file = createFile(serializeRules([a]));
    const { deps, store } = setup({ local: [a, b], base: [a], file });

    await syncWithFile(deps);
    const stored = structuredClone(store.data);

    await syncWithFile(deps);

    expect(file.writes).toBe(1);
    expect(store.data).toEqual(stored);
  });

  test('stops at a conflict, and writes neither side', async () => {
    const file = createFile(serializeRules([edited(a, 'There')]));
    const { deps, store } = setup({
      local: [edited(a, 'Here')],
      base: [a],
      file,
    });

    const state = await syncWithFile(deps);

    expect(state.status).toBe('conflict');
    expect(file.writes).toBe(0);
    expect(await loadRules(store)).toEqual([edited(a, 'Here')]);
  });

  test('refills an emptied file from this profile', async () => {
    const file = createFile('');
    const { deps } = setup({ local: [a], base: [a, b], file });

    await syncWithFile(deps);

    expect(fileRules(file)).toEqual([a]);
  });

  test('never writes over a file it cannot read', async () => {
    const file = createFile('{ broken');
    const { deps } = setup({ local: [a, b], base: [a], file });

    const state = await syncWithFile(deps);

    expect(state.status).toBe('invalid');
    expect(file.text).toBe('{ broken');
  });

  test('never writes over rules in the file that this version rejects', async () => {
    const text = JSON.stringify({ version: 1, rules: [a, { id: 'odd' }] });
    const file = createFile(text);
    const { deps } = setup({ local: [a, b], base: [a], file });

    expect((await syncWithFile(deps)).status).toBe('invalid');
    expect(file.text).toBe(text);
  });

  test('waits for permission instead of failing', async () => {
    const file = createFile(serializeRules([a]));

    file.granted = 'prompt';

    const { deps, store } = setup({ local: [a, b], base: [a], file });
    const state = await syncWithFile(deps);

    expect(state.status).toBe('needs-permission');
    expect(file.writes).toBe(0);
    expect(await loadRules(store)).toEqual([a, b]);
  });

  test('reports a file that is gone', async () => {
    const file = createFile();

    file.read = () => Promise.reject(new DOMException('gone', 'NotFoundError'));

    const { deps } = setup({ local: [a], base: [a], file });

    expect((await syncWithFile(deps)).status).toBe('missing');
  });

  test('merges again when the file changes just before it is written', async () => {
    const file = createFile(serializeRules([a]));
    const { deps } = setup({ local: [a, b], base: [a], file });
    let reads = 0;

    file.beforeRead = () => {
      reads += 1;

      // The other profile adds `c` between this sync's read and its write.
      if (reads === 2) {
        file.text = serializeRules([a, c]);
      }
    };

    await syncWithFile(deps);

    expect(fileRules(file)).toEqual([a, c, b]);
  });

  test('settles back to ok once the conflict is gone', async () => {
    const file = createFile(serializeRules([edited(a, 'There')]));
    const { deps, store } = setup({
      local: [edited(a, 'Here')],
      base: [a],
      file,
    });

    await syncWithFile(deps);
    await store.set({ [RULES_KEY]: [edited(a, 'There')] });

    expect((await syncWithFile(deps)).status).toBe('ok');
  });
});

function fakeUi(
  file: FakeFile,
  answers: {
    fill?: boolean;
    mode?: LinkMode | null;
    choices?: ('local' | 'remote' | null)[];
    allowWrite?: boolean;
    /** Typed into the name dialog, one per time it opens; the suggestion once they run out. */
    names?: (string | null)[];
    /** Names already in the picked folder. */
    existing?: string[];
    taken?: TakenChoice | null;
    /** Whether the file's folder is known, so Chrome can rename it in place. */
    inPlace?: boolean;
    /** Why a name is refused in the folder, one answer per try. */
    refusals?: (string | null)[];
    /** What Chrome's save window picks. */
    savedAs?: FakeFile | 'same' | null;
  } = {},
): SyncUi & { asked: string[]; nameRequests: NameRequest[] } {
  const asked: string[] = [];
  const nameRequests: NameRequest[] = [];
  const picked = { file, remember: () => Promise.resolve() };
  const choices = [...(answers.choices ?? [])];
  const names = [...(answers.names ?? [])];
  const refusals = [...(answers.refusals ?? [])];

  file.canWrite = answers.allowWrite ?? true;

  return {
    asked,
    nameRequests,
    pickFolder: () =>
      Promise.resolve({
        name: 'Settings',
        has: (name) =>
          Promise.resolve(answers.existing?.includes(name) ?? false),
        file: (name) => {
          file.name = name;

          return Promise.resolve(picked);
        },
      }),
    pickExistingFile: () => Promise.resolve(picked),
    askFileName: (request) => {
      asked.push('name');
      nameRequests.push(request);

      const name = names.shift();

      return Promise.resolve(name === undefined ? request.initial : name);
    },
    nameTaken: () => {
      asked.push('taken');

      return Promise.resolve(
        answers.taken === undefined ? 'link' : answers.taken,
      );
    },
    canRenameInPlace: () => Promise.resolve(answers.inPlace ?? true),
    renameRefusal: () => Promise.resolve(refusals.shift() ?? null),
    pickRenamedFile: () => {
      asked.push('save-as');

      const target = answers.savedAs;

      if (target === undefined || target === null || target === 'same') {
        return Promise.resolve(target ?? null);
      }

      return Promise.resolve({
        file: target,
        remember: () => Promise.resolve(),
      });
    },
    confirmFill: () => {
      asked.push('fill');

      return Promise.resolve(answers.fill ?? true);
    },
    chooseMode: () => {
      asked.push('mode');

      return Promise.resolve(
        answers.mode === undefined ? 'merge' : answers.mode,
      );
    },
    resolveConflict: (conflict) => {
      asked.push(`conflict:${conflict.id}`);

      const choice = choices.shift();

      return Promise.resolve(choice === undefined ? 'local' : choice);
    },
  };
}

describe('file names', () => {
  test('.json is added when it is left out', () => {
    expect(normalizeFileName(' work ')).toEqual({
      ok: true,
      name: 'work.json',
    });
    expect(normalizeFileName('Work.JSON')).toEqual({
      ok: true,
      name: 'Work.JSON',
    });
  });

  test('empty names and path characters are refused', () => {
    for (const input of ['', '   ', '.json', 'a/b', 'a\\b', 'a:b']) {
      expect(normalizeFileName(input).ok).toBe(false);
    }
  });
});

describe('linking a file', () => {
  test('a new file gets the name typed, and this profile’s rules', async () => {
    const file = createFile();
    const { deps, store } = setup({ local: [a, b], linked: false, file });
    const ui = fakeUi(file, { names: ['work'] });

    const result = await linkNewFile(deps, ui);

    expect(result.kind).toBe('linked');
    expect(ui.asked).toEqual(['name']);
    expect(ui.nameRequests[0]).toMatchObject({
      kind: 'new',
      context: 'Settings',
      initial: 'chrome-commander-rules.json',
      error: '',
    });
    expect(fileRules(file)).toEqual([a, b]);
    expect(await loadFileSyncState(store)).toMatchObject({
      linked: true,
      fileName: 'work.json',
      status: 'ok',
    });
    expect(store.data.get(FILE_SYNC_BASE_KEY)).toEqual([a, b]);
  });

  test('a refused name is asked for again, with the reason', async () => {
    const file = createFile();
    const { deps } = setup({ local: [a], linked: false, file });
    const ui = fakeUi(file, { names: ['a/b', null] });

    const result = await linkNewFile(deps, ui);

    expect(result.kind).toBe('cancelled');
    expect(ui.nameRequests[1]?.initial).toBe('a/b');
    expect(ui.nameRequests[1]?.error).not.toBe('');
    expect(file.writes).toBe(0);
  });

  test('a taken name can be swapped for another', async () => {
    const file = createFile();
    const { deps } = setup({ local: [a], linked: false, file });
    const ui = fakeUi(file, {
      names: ['shared.json', 'mine.json'],
      existing: ['shared.json'],
      taken: 'rename',
    });

    await linkNewFile(deps, ui);

    expect(ui.asked).toEqual(['name', 'taken', 'name']);
    expect(file.name).toBe('mine.json');
    expect(fileRules(file)).toEqual([a]);
  });

  test('syncing with a taken name merges instead of overwriting', async () => {
    const file = createFile(serializeRules([b]));
    const { deps, store } = setup({ local: [a], linked: false, file });
    const ui = fakeUi(file, {
      names: ['shared.json'],
      existing: ['shared.json'],
      taken: 'link',
    });

    await linkNewFile(deps, ui);

    expect(ui.asked).toEqual(['name', 'taken', 'mode']);
    expect(await loadRules(store)).toEqual([b, a]);
    expect(fileRules(file)).toEqual([b, a]);
  });

  test('a file that got rules before it was created is not overwritten', async () => {
    // Another profile created it between the check and this one.
    const file = createFile(serializeRules([b]));
    const { deps } = setup({ local: [a], linked: false, file });
    const ui = fakeUi(file, { mode: null });

    const result = await linkNewFile(deps, ui);

    expect(ui.asked).toEqual(['name', 'mode']);
    expect(result.kind).toBe('cancelled');
    expect(fileRules(file)).toEqual([b]);
  });

  test('an empty existing file is filled after a yes', async () => {
    const file = createFile('');
    const { deps } = setup({ local: [a], linked: false, file });
    const ui = fakeUi(file);

    await linkExistingFile(deps, ui);

    expect(ui.asked).toEqual(['fill']);
    expect(fileRules(file)).toEqual([a]);
  });

  test('replacing takes the file’s rules and leaves the file alone', async () => {
    const file = createFile(serializeRules([b]));
    const { deps, store } = setup({ local: [a], linked: false, file });

    await linkExistingFile(deps, fakeUi(file, { mode: 'replace' }));

    expect(await loadRules(store)).toEqual([b]);
    expect(file.writes).toBe(0);
  });

  test('merging asks about each conflict and writes the result to both sides', async () => {
    const file = createFile(serializeRules([a, b, c]));
    const { deps, store } = setup({
      local: [edited(a, 'Mine'), edited(b, 'Mine too')],
      linked: false,
      file,
    });
    const ui = fakeUi(file, { mode: 'merge', choices: ['local', 'remote'] });

    await linkExistingFile(deps, ui);

    const expected = [edited(a, 'Mine'), b, c];

    expect(ui.asked).toEqual(['mode', 'conflict:a', 'conflict:b']);
    expect(await loadRules(store)).toEqual(expected);
    expect(fileRules(file)).toEqual(expected);
  });

  test('cancelling a conflict links nothing and writes nothing', async () => {
    const file = createFile(serializeRules([a]));
    const { deps, store } = setup({
      local: [edited(a, 'Mine')],
      linked: false,
      file,
    });

    const result = await linkExistingFile(
      deps,
      fakeUi(file, { mode: 'merge', choices: [null] }),
    );

    expect(result.kind).toBe('cancelled');
    expect(file.writes).toBe(0);
    expect((await loadFileSyncState(store)).linked).toBe(false);
  });

  test('a refused write permission links nothing', async () => {
    const file = createFile(serializeRules([b]));
    const { deps, store } = setup({ local: [a], linked: false, file });

    const result = await linkExistingFile(
      deps,
      fakeUi(file, { allowWrite: false }),
    );

    expect(result.kind).toBe('failed');
    expect((await loadFileSyncState(store)).linked).toBe(false);
  });

  test('rules changed while the user decided call for a new decision', async () => {
    const file = createFile(serializeRules([b]));
    const { deps, store } = setup({ local: [a], linked: false, file });
    const ui = fakeUi(file, { mode: 'merge' });
    const ask = ui.chooseMode;

    ui.chooseMode = async (...args) => {
      // The popup switches a rule off while the dialog is open.
      await store.set({ [RULES_KEY]: [{ ...a, enabled: false }] });

      return ask(...args);
    };

    const result = await linkExistingFile(deps, ui);

    expect(result.kind).toBe('failed');
    expect(file.writes).toBe(0);
  });

  test('stopping forgets the file and leaves it as it is', async () => {
    const file = createFile(serializeRules([a]));
    const { deps, store } = setup({ local: [a], base: [a], file });

    await unlinkFile(deps);

    expect((await loadFileSyncState(store)).linked).toBe(false);
    expect(fileRules(file)).toEqual([a]);
  });
});

describe('renaming the file', () => {
  test('renames it and keeps syncing under the new name', async () => {
    const file = createFile(serializeRules([a]));
    const { deps, store } = setup({ local: [a], base: [a], file });
    const ui = fakeUi(file, { names: ['work'] });

    const result = await renameLinkedFile(deps, ui);

    expect(result.kind).toBe('linked');
    expect(ui.nameRequests[0]).toMatchObject({
      kind: 'rename',
      context: 'rules.json',
      initial: 'rules.json',
    });
    expect(file.name).toBe('work.json');
    expect((await loadFileSyncState(store)).fileName).toBe('work.json');
  });

  test('the same name changes nothing', async () => {
    const file = createFile(serializeRules([a]));
    const { deps, store } = setup({ local: [a], base: [a], file });

    const result = await renameLinkedFile(deps, fakeUi(file));

    expect(result.kind).toBe('cancelled');
    expect(await loadFileSyncState(store)).toEqual(LINKED);
  });

  test('a failed rename is explained and the name asked for again', async () => {
    const file = createFile(serializeRules([a]));
    const { deps, store } = setup({ local: [a], base: [a], file });
    const ui = fakeUi(file, { names: ['taken.json', null] });

    file.renameError = new DOMException('exists', 'InvalidModificationError');

    const result = await renameLinkedFile(deps, ui);

    expect(result.kind).toBe('cancelled');
    expect(ui.nameRequests[1]?.error).toContain('already exist');
    expect((await loadFileSyncState(store)).fileName).toBe('rules.json');
  });

  test('without Chrome’s permission nothing is renamed', async () => {
    const file = createFile(serializeRules([a]));
    const { deps } = setup({ local: [a], base: [a], file });
    const ui = fakeUi(file, {
      names: ['taken', null],
      refusals: ['Taken.'],
    });

    const result = await renameLinkedFile(deps, ui);

    expect(result.kind).toBe('cancelled');
    expect(ui.nameRequests[1]?.error).toBe('Taken.');
    expect(file.name).toBe('rules.json');
  });

  test('a file linked on its own moves to the file Chrome’s save window picks', async () => {
    const file = createFile(serializeRules([a]));
    const target = createFile();
    let removed = false;

    target.name = 'work.json';
    file.remove = () => {
      removed = true;

      return Promise.resolve();
    };

    const { deps, store } = setup({ local: [a], base: [a], file });
    const ui = fakeUi(file, { inPlace: false, savedAs: target });

    const result = await renameLinkedFile(deps, ui);

    expect(result.kind).toBe('linked');
    expect(ui.asked).toEqual(['save-as']);
    expect(fileRules(target)).toEqual([a]);
    expect(removed).toBe(true);
    expect((await loadFileSyncState(store)).fileName).toBe('work.json');
  });

  test('an old file Chrome cannot delete is left, and said so', async () => {
    const file = createFile(serializeRules([a]));
    const target = createFile();

    file.remove = () =>
      Promise.reject(new DOMException('no', 'NotAllowedError'));

    const { deps } = setup({ local: [a], base: [a], file });

    const result = await renameLinkedFile(
      deps,
      fakeUi(file, { inPlace: false, savedAs: target }),
    );

    expect(result).toMatchObject({ kind: 'linked' });
    expect(result.kind === 'linked' && result.message).toContain(
      'delete it yourself',
    );
  });

  test('picking the linked file itself in the save window puts it back', async () => {
    const original = serializeRules([a]);
    const file = createFile(original);
    const { deps } = setup({ local: [a], base: [a], file });
    const ui = fakeUi(file, { inPlace: false, savedAs: 'same' });
    const pick = ui.pickRenamedFile;

    ui.pickRenamedFile = async (name) => {
      // Chrome empties the file it saves over.
      file.text = '';

      return pick(name);
    };

    const result = await renameLinkedFile(deps, ui);

    expect(result.kind).toBe('cancelled');
    expect(file.text).toBe(original);
  });
});
