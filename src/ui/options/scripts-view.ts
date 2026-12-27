import { sameValue } from '../../shared/same-value';
import {
  fileNameKey,
  isScriptName,
  scriptFileName,
} from '../../shared/file-name';
import {
  ALLOW_SCRIPTS,
  EXAMPLE_NAME,
  type Library,
  loadLibrary,
  readScript,
  type Script,
  ScriptNameTaken,
  SCRIPTS_KEY,
  syncScripts,
} from '../../shared/scripts';
import type { KeyValueStore } from '../../shared/storage';
import { loadScriptsFolder } from '../../shared/sync-handle';
import { button, h } from '../dom';
import { createScriptPreviews } from './script-preview';
import { scriptEditor } from './script-editor';
import { createScriptList, type ScriptItem } from './script-list';
import { formatRoute, type Route } from './route';
import { askScriptsFolder, askScriptTitle } from './sync-dialogs';
import { MIN_SYNCING_MS } from './sync-panel';

const STARTER_MATCH = 'https://example.com/*';
const FOLDER_PROMPT_KEY = 'scriptsFolderPrompted';

function newScript(fileName: string, title: string): ScriptItem {
  const source = `export const metadata = {
  name: ${JSON.stringify(title)},
  description: "",
  matches: ["${STARTER_MATCH}"],
  runAt: "document-end",
};

// Write your script here.
`;

  return { ...readScript(fileName, source), unsaved: true };
}

const EXAMPLE = `export const metadata = {
  name: 'YouTube distractions',
  description: 'Hide the sidebar',
  matches: ['https://www.youtube.com/watch*'],
  runAt: 'document-start',
};

cc.addStyle('#secondary #related { display: none !important; }');`;

interface Editor extends ReturnType<typeof scriptEditor> {
  original: ScriptItem | null;
  previewId: string;
  top: number;
  left: number;
}

export function createScriptsView(store: KeyValueStore, syncHash: () => void) {
  const previews = createScriptPreviews();
  const enableAll = button(
    'Enable all',
    () => void toggleAll(true).catch(report),
    {
      title:
        'Enable all saved scripts in this profile, including filtered-out scripts. Skips edits and errors.',
    },
  );
  const disableAll = button(
    'Disable all',
    () => void toggleAll(false).catch(report),
    {
      title:
        'Disable every script in this profile, including filtered-out scripts.',
    },
  );
  const bulkActions = h('div', { class: 'script-bulk' }, [
    enableAll,
    disableAll,
  ]);

  bulkActions.hidden = true;
  const list = createScriptList(() => {
    void startScript().catch(report);
  }, bulkActions);
  const status = h('p', { class: 'muted', attrs: { role: 'status' } });
  const syncButton = button('Sync now', () => void syncNow().catch(report));
  const folderPanel = h('div', { class: 'script-folder' });
  const header = h('header', { class: 'script-header' });
  const pane = h('section', { class: 'script-row' }, [header]);
  const element = h('div', { class: 'script-workspace' }, [
    h('aside', { class: 'script-sidebar' }, [list.element, folderPanel]),
    pane,
  ]);
  const drafts = new Map<string, Editor>();
  let library: Library | undefined;
  let selected: string | undefined;
  let active: Editor | undefined;
  let files = new Map<string, ScriptItem>();
  let problem = '';
  let automation = true;
  let toggling = false;

  function report(error: unknown): void {
    status.textContent =
      error instanceof DOMException && error.name === 'AbortError'
        ? ''
        : String(error);
  }

  function run(task: () => Promise<void>): void {
    status.textContent = 'Checking scripts…';
    void task()
      .then(() => draw(true))
      .catch(report);
  }

  function pickFolder(): Promise<FileSystemDirectoryHandle> {
    return window.showDirectoryPicker({
      id: 'chrome-commander-scripts',
      mode: 'readwrite',
    });
  }

  async function link(): Promise<void> {
    await syncScripts(store, { folder: await pickFolder(), starter: EXAMPLE });
  }

  async function allow(): Promise<void> {
    const folder = await loadScriptsFolder();

    await folder?.requestPermission({ mode: 'readwrite' });
    await syncScripts(store, { setup: true });
  }

  async function open(): Promise<void> {
    await syncScripts(store, { setup: true });
    await draw();
    const stored = await store.get([FOLDER_PROMPT_KEY]);

    if (
      stored[FOLDER_PROMPT_KEY] === true ||
      !element.isConnected ||
      document.querySelector('dialog[open]')
    ) {
      return;
    }
    if (
      !library?.folder &&
      !files.size &&
      (await askScriptsFolder()) &&
      element.isConnected
    ) {
      run(link);
    }
    await store.set({ [FOLDER_PROMPT_KEY]: true });
  }

  function refresh(): void {
    void syncScripts(store)
      .then(() => draw())
      .catch(report);
  }

  async function syncNow(): Promise<void> {
    if (syncButton.ariaDisabled === 'true') {
      return;
    }

    syncButton.ariaDisabled = 'true';
    syncButton.textContent = 'Syncing…';
    const minimum = new Promise<void>((resolve) =>
      setTimeout(resolve, MIN_SYNCING_MS),
    );

    try {
      await syncScripts(store, { setup: true });
      await draw(true);
    } finally {
      await minimum;
      syncButton.textContent = 'Sync now';
      syncButton.ariaDisabled = null;
    }
  }

  function takenNames(): Set<string> {
    return new Set([...files.keys(), ...drafts.keys()].map(fileNameKey));
  }

  function canBulkEnable(script: Script): boolean {
    return (
      !script.enabled &&
      Boolean(script.metadata) &&
      !script.error &&
      !drafts.has(script.fileName)
    );
  }

  function updateBulkActions(): void {
    const scripts = library?.scripts ?? [];

    bulkActions.hidden = !scripts.length;
    enableAll.disabled =
      toggling || Boolean(problem) || !scripts.some(canBulkEnable);
    disableAll.disabled = toggling || !scripts.some((script) => script.enabled);
  }

  async function toggleAll(enabled: boolean): Promise<void> {
    if (!library || toggling) {
      return;
    }

    toggling = true;
    updateBulkActions();
    status.textContent = enabled ? 'Enabling scripts…' : 'Disabling scripts…';

    try {
      if (enabled) {
        const ids = new Set(
          library.scripts.filter(canBulkEnable).map((script) => script.id),
        );

        await syncScripts(store, { enabled: true, ids });
      } else {
        await syncScripts(store, { enabled: false, ids: 'all' });
      }
      await draw(true);

      if (!library.folder || problem) {
        return;
      }
      const count = library.scripts.filter((script) => script.enabled).length;
      const total = library.scripts.length;
      let summary = enabled ? 'All scripts enabled.' : 'All scripts disabled.';

      if (enabled && count < total) {
        summary = `${count} of ${total} enabled. Review edits, errors or changed files.`;
      }

      status.textContent =
        enabled && !automation
          ? `${summary} Automation is paused.`
          : `${summary} Reload matching tabs to apply.`;
    } finally {
      toggling = false;
      updateBulkActions();
    }
  }

  async function startScript(): Promise<void> {
    if (!library || pane.inert) {
      return;
    }
    const title = await askScriptTitle(takenNames());

    if (!title || !element.isConnected) {
      return;
    }

    const name = scriptFileName(title, takenNames());
    const item = newScript(name, title);
    const editor = makeEditor(item);

    drafts.set(name, editor);
    rebuildFiles();
    selected = name;
    history.pushState(
      null,
      '',
      formatRoute({ kind: 'scripts', fileName: name }),
    );
    showSelection();
    editor.input.focus();
    const offset = item.source.lastIndexOf(STARTER_MATCH);

    editor.input.setSelectionRange(offset, offset + STARTER_MATCH.length);
  }

  async function deleteScript(script: Script): Promise<void> {
    const { fileName, id } = script;
    const folder = library?.folder;

    if (!folder || active?.input.readOnly || pane.inert) {
      return;
    }

    const warning = drafts.has(fileName)
      ? ' Your unsaved edits will also be lost.'
      : '';

    if (
      !confirm(
        `Delete “${fileName}” from “${folder}”? This removes the file from the linked folder and devices that sync it.${warning}`,
      )
    ) {
      return;
    }

    const names = [...files.keys()];
    const index = names.indexOf(fileName);

    pane.inert = true;
    status.textContent = `Deleting ${fileName}…`;

    try {
      await syncScripts(store, { remove: id });
      drafts.delete(fileName);

      if (selected === fileName) {
        selected = names[index + 1] ?? names[index - 1];
      }
    } finally {
      pane.inert = false;
    }

    await draw(true);
    status.textContent = `Deleted ${fileName}. Reload open tabs to clear its effects.`;
  }

  function renderFolder({
    folder,
    needsAccess,
    projectWarning,
  }: Library): void {
    folderPanel.replaceChildren(
      h('div', {
        class: 'script-folder-name truncate',
        title: folder,
        text: folder || 'No folder linked',
      }),
      h('div', { class: 'script-head' }, [
        (needsAccess || Boolean(projectWarning)) &&
          button('Allow access', () => {
            run(allow);
          }),
        folder
          ? syncButton
          : button(
              'Link folder…',
              () => {
                if (drafts.size) {
                  void active?.commit();

                  return;
                }
                run(link);
              },
              { class: 'button button-primary' },
            ),
        folder &&
          button(
            'Disconnect',
            () => {
              if (drafts.size) {
                status.textContent =
                  'Save or discard your edits before disconnecting.';

                return;
              }
              run(() => syncScripts(store, { folder: null }));
            },
            { class: 'button button-quiet' },
          ),
      ]),
      projectWarning
        ? h('p', { class: 'script-error', text: projectWarning })
        : '',
      status,
    );
  }

  function makeEditor(original: ScriptItem | null): Editor {
    const name = original?.fileName ?? EXAMPLE_NAME;
    let savedName = name;
    const previewId = original
      ? `source-${encodeURIComponent(name)}`
      : 'example';
    const preview = previews.get(
      previewId,
      (original?.source ?? EXAMPLE).replace(/\r\n?/g, '\n'),
    );
    const mode = original?.unsaved ? 'draft' : 'file';
    const editor: Editor = {
      original,
      previewId,
      top: 0,
      left: 0,
      ...scriptEditor({
        name,
        preview,
        mode: original ? mode : 'example',
        onInput: (source, dirty) => {
          previews.update(preview, source);

          if (dirty === drafts.has(name)) {
            return;
          }
          if (dirty) {
            drafts.set(name, editor);
          } else {
            drafts.delete(name);

            if (
              original?.id !==
              library?.scripts.find((item) => item.fileName === name)?.id
            ) {
              void draw(true);

              return;
            }
          }
          list.markEdited(name, dirty);
          updateBulkActions();

          if (active === editor) {
            renderHeader(original, dirty);
          }
        },
        onSave: async (source) => {
          const folder = library?.folder ? {} : { folder: await pickFolder() };
          const save = (fileName: string) =>
            syncScripts(store, {
              save: {
                fileName,
                original: original?.unsaved ? null : original,
                source,
              },
              ...folder,
            });

          try {
            await save(name);
            savedName = name;
          } catch (error) {
            // A newly picked folder or a sync may reveal a name taken after drafting.
            if (
              !(error instanceof ScriptNameTaken) ||
              !original?.unsaved ||
              !original.metadata
            ) {
              throw error;
            }
            const taken = new Set([...error.names, ...takenNames()]);

            savedName = scriptFileName(original.metadata.name, taken);
            await save(savedName);
          }
        },
        onFinish: (saved) => {
          drafts.delete(name);

          if (saved && selected === name) {
            selected = savedName;
          }

          if (
            !saved &&
            original?.unsaved &&
            selected === name &&
            !library?.scripts.some((script) => script.fileName === name)
          ) {
            selected = undefined;
          }
          const { input } = editor;
          const focused = input === document.activeElement;
          const top = input.scrollTop;
          const left = input.scrollLeft;

          if (active === editor) {
            active = undefined;
          }
          const refreshFolder = saved ? Promise.resolve() : syncScripts(store);

          void refreshFolder
            .then(() => draw(true))
            .then(() => {
              if (saved) {
                if (
                  selected === savedName &&
                  active &&
                  active.input.value === input.value
                ) {
                  if (focused) {
                    active.input.focus({ preventScroll: true });
                  }
                  active.input.setSelectionRange(
                    input.selectionStart,
                    input.selectionEnd,
                    input.selectionDirection,
                  );
                  active.input.scrollTop = top;
                  active.input.scrollLeft = left;
                  active.syncScroll();
                }
                status.textContent =
                  files.get(savedName)?.enabled && !problem && automation
                    ? `Saved ${savedName}. Reload matching tabs to run your changes.`
                    : `Saved ${savedName}. Check the script and folder status before reloading.`;
              }
            })
            .catch(report);
        },
      }),
    };

    return editor;
  }

  function renderHeader(original: ScriptItem | null, dirty: boolean): void {
    const name = original?.fileName ?? EXAMPLE_NAME;
    const current = library?.scripts.find((item) => item.fileName === name);
    const changed =
      dirty &&
      (original?.unsaved ? Boolean(current) : original?.id !== current?.id);
    const script = changed || original?.unsaved ? original : current;
    const metadata = script?.metadata;
    const enabled = script?.enabled;
    const enabledLabel = problem || !automation ? 'Paused' : 'Enabled';
    const emptyHint = library?.folder
      ? 'This folder has no scripts. Save the example or add .ts files to the folder.'
      : 'Link a folder of .ts files. Linking an empty folder saves YouTube.ts there.';
    const instructions = original?.unsaved
      ? 'Set the URL in matches, then add your code below the metadata.'
      : emptyHint;
    const action = enabled ? 'Disable' : 'Enable';
    const toggle = button(
      action,
      () => {
        if (script) {
          run(() => syncScripts(store, { id: script.id, enabled: !enabled }));
        }
      },
      { attrs: { 'aria-label': `${action} ${name}` } },
    );

    toggle.disabled = changed || (!enabled && (dirty || Boolean(problem)));

    header.replaceChildren(
      h('div', { class: 'script-head' }, [
        h('h3', { text: metadata?.name ?? (script ? name : 'New script') }),
        h('span', { class: 'spacer' }),
        metadata &&
          !original?.unsaved &&
          h('span', {
            class:
              enabled && !problem && automation ? 'script-enabled' : 'muted',
            text: enabled ? enabledLabel : 'Disabled',
          }),
        metadata && !original?.unsaved && toggle,
        current &&
          !changed &&
          library?.folder &&
          button(
            'Delete',
            () => {
              void deleteScript(current).catch(report);
            },
            {
              class: 'button button-danger',
              attrs: { 'aria-label': `Delete ${name}` },
            },
          ),
      ]),
      h('p', {
        class: 'muted',
        text:
          script && !original?.unsaved
            ? (metadata?.description ?? '')
            : instructions,
      }),
      h(
        'p',
        { class: 'script-matches mono' },
        original?.unsaved
          ? []
          : metadata?.matches.map((text) => h('span', { text })),
      ),
      h('p', { class: 'script-error', text: problem }),
      h('p', {
        class: 'script-error',
        text: changed
          ? 'The folder changed. Copy your edits before discarding to load the latest version.'
          : (script?.error ?? ''),
      }),
      h('div', { class: 'script-head script-filename' }, [
        h('span', { class: 'mono truncate', text: name, title: name }),
        h('span', { class: 'spacer' }),
        h('span', {
          class: 'muted',
          text: 'TypeScript',
        }),
        metadata && h('span', { class: 'mono muted', text: metadata.runAt }),
      ]),
    );
  }

  function showSelection(reveal = true): void {
    if (!library) {
      return;
    }
    const script =
      files.get(selected ?? '') ?? files.values().next().value ?? null;

    if (library.folder && selected && selected !== script?.fileName) {
      status.textContent = `${selected} is no longer in the folder.`;
    }
    const moved = selected !== script?.fileName;

    selected = script?.fileName;

    if (element.isConnected) {
      syncHash();
    }
    const name = selected ?? EXAMPLE_NAME;

    list.select(name, reveal || moved);
    const draft = drafts.get(name);
    const next =
      draft ??
      (active && active.original?.id === script?.id
        ? active
        : makeEditor(script));

    next.setLinked(Boolean(library.folder));
    renderHeader(next.original, Boolean(draft));

    if (next !== active) {
      if (active) {
        active.top = active.input.scrollTop;
        active.left = active.input.scrollLeft;
      }
      active = next;
      pane.replaceChildren(header, next.element);
      next.input.scrollTop = next.top;
      next.input.scrollLeft = next.left;
      next.syncScroll();
    }
    previews.retain(
      new Set([
        next.previewId,
        ...Array.from(drafts.values(), (draft) => draft.previewId),
      ]),
    );
  }

  async function draw(force = false): Promise<void> {
    const stored = await loadLibrary(store);
    const latest = {
      ...stored,
      scripts: stored.scripts.filter((script) => isScriptName(script.fileName)),
    };

    // Wait until the deleted draft and its selection have been cleared.
    if (pane.inert) {
      return;
    }

    if (
      !force &&
      sameValue(library, latest) &&
      selected === active?.original?.fileName
    ) {
      return;
    }
    const initial = !library;
    const reveal = initial || selected !== active?.original?.fileName;

    status.textContent =
      latest.folder && !latest.error ? 'Checked just now' : '';
    library = latest;
    problem = latest.needsAccess
      ? 'Scripts paused. Allow read access to this folder.'
      : latest.error || (chrome.userScripts ? '' : ALLOW_SCRIPTS);
    rebuildFiles();
    renderFolder(latest);
    showSelection(reveal && !(initial && list.consumeRestoredScroll()));
  }

  function rebuildFiles(): void {
    files = new Map(
      library?.scripts.map((script) => [script.fileName, script]),
    );
    // Keep a removed file reachable until the user can recover their draft.
    for (const [name, draft] of drafts) {
      if (files.has(name)) {
        continue;
      }
      if (!draft.original) {
        files.set(name, { ...readScript(name, EXAMPLE), unsaved: true });
      } else if (draft.original.unsaved) {
        files.set(name, draft.original);
      } else {
        files.set(name, {
          ...draft.original,
          enabled: false,
          error: 'File removed from the folder.',
        });
      }
    }
    updateList();
  }

  function updateList(): void {
    updateBulkActions();
    list.update(
      [...files.values()],
      new Set(drafts.keys()),
      Boolean(problem) || !automation,
    );
  }

  window.addEventListener(
    'keydown',
    (event) => {
      if (
        element.isConnected &&
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 's' &&
        !event.shiftKey &&
        !event.altKey
      ) {
        event.preventDefault();

        if (!pane.inert && !document.querySelector('dialog[open]')) {
          void active?.commit();
        }
      }
    },
    { capture: true },
  );

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && SCRIPTS_KEY in changes && element.isConnected) {
      void draw();
    }
  });

  return {
    element,
    open: () => void open().catch(report),
    refresh,
    setAutomation(enabled: boolean) {
      if (automation === enabled) {
        return;
      }
      automation = enabled;

      if (library) {
        updateList();
        showSelection(false);
      }
    },
    dirty: () => drafts.size > 0,
    route: (): Route =>
      selected ? { kind: 'scripts', fileName: selected } : { kind: 'scripts' },
    select(fileName?: string) {
      selected = fileName;

      if (element.isConnected) {
        showSelection();
      }
    },
  };
}
