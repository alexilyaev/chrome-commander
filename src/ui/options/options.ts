import { createRule, duplicateRule } from '../../shared/defaults';
import {
  FILE_SYNC_KEY,
  type FileSyncState,
  loadFileSyncState,
  syncWithFile,
  UNLINKED_STATE,
  unlinkFile,
} from '../../shared/file-sync';
import {
  describeThen,
  describeUrlPatterns,
  describeWhen,
  ruleTitle,
} from '../../shared/describe';
import type { Rule } from '../../shared/rule-schema';
import {
  ACTIVITY_KEY,
  type ActivityEntry,
  clearActivity,
  DEFAULT_SETTINGS,
  loadActivity,
  loadRules,
  loadSettings,
  RULES_KEY,
  saveSettings,
  type Settings,
  SETTINGS_KEY,
  updateRules,
} from '../../shared/storage';
import {
  chromeFileSyncDeps,
  clearFolder,
  fileFromHandle,
  loadFolder,
  loadHandle,
  saveFolder,
  saveHandle,
} from '../../shared/sync-handle';
import { button, byId, type Child, h, textInput, toggle } from '../dom';
import { renderActivity } from './activity-view';
import { renderRuleEditor, syncSaveState } from './rule-editor';
import {
  deserializeRules,
  downloadText,
  pickTextFile,
  serializeRules,
} from './rule-transfer';
import { sameValue } from '../../shared/same-value';
import { splitUrlPatterns } from '../../shared/url-pattern';
import { FILTER_FROM_RULES, matchesFilter } from './rule-filter';
import { formatRoute, parseRoute, type Route } from './route';
import { reloadIfRebuilt } from './reload-on-rebuild';
import {
  readSidebarScroll,
  RULES_SIDEBAR_SCROLL_KEY,
  writeSidebarScroll,
} from './sidebar-scroll';
import { validateRule } from './validate-rule';
import {
  askFileName,
  chooseMode,
  confirmFill,
  nameTaken,
  resolveConflict,
} from './sync-dialogs';
import {
  type FlowResult,
  linkExistingFile,
  linkNewFile,
  type PickedFile,
  type PickedFolder,
  renameLinkedFile,
  resolveSyncConflicts,
  type SyncUi,
} from './sync-flow';
import { type ManualSync, MIN_SYNCING_MS, renderSyncPanel } from './sync-panel';
import { createScriptsView } from './scripts-view';

type View = 'rules' | 'scripts' | 'activity';

interface Draft {
  rule: Rule;
  /** The rule as the editor opened it: what `dirty` is measured against. */
  opened: Rule;
  isNew: boolean;
  dirty: boolean;
  problems: string[];
}

const VIEWS: readonly (readonly [View, string])[] = [
  ['rules', 'Rules'],
  ['scripts', 'Scripts'],
  ['activity', 'Activity'],
];

const store = chrome.storage.local;
const scriptsView = createScriptsView(store, syncHash);
const app = byId('app', HTMLElement);
const tabs = byId('tabs', HTMLElement);
const master = byId('master', HTMLElement);

const manifest = chrome.runtime.getManifest();

byId('version', HTMLElement).textContent =
  `v${manifest.version_name ?? manifest.version}`;

void reloadIfRebuilt({
  loaded: manifest,
  readBuilt: async () =>
    (
      await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })
    ).json(),
  reload: () => {
    chrome.runtime.reload();
  },
}).catch(() => false);

let rules: Rule[] = [];
let settings: Settings = DEFAULT_SETTINGS;
let activity: ActivityEntry[] = [];
let fileSync: FileSyncState = UNLINKED_STATE;
const fileSyncDeps = chromeFileSyncDeps(store);
/**
 * Kept across renders and redrawn on its own, so a sync that needs the user
 * shows even while a rule has unsaved edits.
 */
const syncSlot = h('div', { class: 'sync-slot' });
let view: View = 'rules';
let draft: Draft | null = null;
let notice = '';
/** What is typed into the rule list's filter box. */
let filter = '';
let ruleListScrollTop = readSidebarScroll(RULES_SIDEBAR_SCROLL_KEY) ?? 0;
/** Activity entries whose steps are showing. */
const expanded = new Set<string>();

function saveRuleListScroll(
  list: Element | null = app.querySelector('.rule-list'),
): void {
  if (!list || filter !== '') {
    return;
  }

  ruleListScrollTop = list.scrollTop;
  writeSidebarScroll(RULES_SIDEBAR_SCROLL_KEY, ruleListScrollTop);
}

function editing(rule: Rule, isNew: boolean): Draft {
  return {
    rule: structuredClone(rule),
    opened: structuredClone(rule),
    isNew,
    dirty: false,
    problems: [],
  };
}

/** Edits that are undone by hand leave the draft clean again. */
function refreshDirty(): void {
  if (draft) {
    draft.dirty = !sameValue(draft.rule, draft.opened);
  }
}

/** Leaving a draft with edits needs a yes from the user. */
function mayLeaveDraft(): boolean {
  return !draft?.dirty || confirm('Discard the unsaved changes to this rule?');
}

function selectRule(rule: Rule): void {
  if (draft?.rule.id === rule.id || !mayLeaveDraft()) {
    return;
  }

  saveRuleListScroll();
  notice = '';
  draft = editing(rule, false);

  if (view === 'rules' && updateRulesContent()) {
    syncHash();
    syncSelectedRuleItem();

    return;
  }

  render();
}

function startNewRule(urlPattern = ''): void {
  if (!mayLeaveDraft()) {
    return;
  }

  view = 'rules';
  notice = '';
  draft = editing(createRule(urlPattern), true);
  render();
}

/** Change the stored rules, not this page's copy, which may be behind. */
async function persistRules(change: (stored: Rule[]) => Rule[]): Promise<void> {
  rules = await updateRules(store, change);
}

async function saveDraft(): Promise<void> {
  if (!draft || !(draft.isNew || draft.dirty)) {
    return;
  }

  const problems = validateRule(draft.rule, document);

  if (problems.length > 0) {
    draft.problems = problems;
    render();

    return;
  }

  const saved = structuredClone(draft.rule);
  const stored = rules.find((rule) => rule.id === saved.id);

  // The sync file, or another tab, may have changed it since it was opened.
  if (
    !draft.isNew &&
    !sameValue(stored ?? null, draft.opened) &&
    !confirm(
      stored
        ? `“${ruleTitle(stored)}” was changed elsewhere, for example in the sync file, since you opened it. Save your version over it?`
        : 'This rule was deleted elsewhere, for example in the sync file, since you opened it. Save it again?',
    )
  ) {
    return;
  }

  draft = editing(saved, false);
  notice = `Saved “${ruleTitle(saved)}”.`;
  await persistRules((current) =>
    current.some((rule) => rule.id === saved.id)
      ? current.map((rule) => (rule.id === saved.id ? saved : rule))
      : [...current, saved],
  );
  render();
}

async function deleteDraft(): Promise<void> {
  if (!draft) {
    return;
  }

  const { id } = draft.rule;

  if (!confirm(`Delete “${ruleTitle(draft.rule)}”?`)) {
    return;
  }

  draft = null;
  notice = 'Rule deleted.';
  await persistRules((current) => current.filter((rule) => rule.id !== id));
  render();
}

async function duplicateDraft(): Promise<void> {
  const index = rules.findIndex((rule) => rule.id === draft?.rule.id);
  const original = rules[index];

  // The copy is of the saved rule, so edits not yet saved are left behind.
  if (!original || !mayLeaveDraft()) {
    return;
  }

  const copy = duplicateRule(original);

  draft = editing(copy, false);
  notice = `Duplicated as “${copy.name}”. The copy is switched off.`;
  await persistRules((current) => {
    const at = current.findIndex((rule) => rule.id === original.id);

    return at === -1 ? [...current, copy] : current.toSpliced(at + 1, 0, copy);
  });
  render();
}

async function setRuleEnabled(id: string, enabled: boolean): Promise<void> {
  if (draft?.rule.id === id) {
    // Saved at once, so the switch is not one of the draft's unsaved edits.
    draft.rule.enabled = enabled;
    draft.opened.enabled = enabled;
  }

  notice = '';

  await persistRules((current) =>
    current.map((rule) => (rule.id === id ? { ...rule, enabled } : rule)),
  );
  render();
}

async function importRules(): Promise<void> {
  const text = await pickTextFile('application/json,.json');

  if (text === null) {
    return;
  }

  const imported = deserializeRules(text);
  const skipped =
    imported.rejected > 0 ? ` Skipped ${imported.rejected} invalid.` : '';

  notice =
    imported.rules.length === 0 && imported.rejected === 0
      ? 'That file does not contain any rules.'
      : `Imported ${imported.rules.length} rule(s).${skipped}`;
  await persistRules((current) => [...current, ...imported.rules]);
  render();
}

function exportRules(): void {
  downloadText('chrome-commander-rules.json', serializeRules(rules));
}

const RULES_FILE_TYPES = [
  {
    description: 'Chrome Commander rules',
    accept: { 'application/json': ['.json'] },
  },
];
/** Chrome reopens the pickers in the folder last used with this id. */
const PICKER_ID = 'chrome-commander-sync';

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function picked(
  handle: FileSystemFileHandle,
  folder: FileSystemDirectoryHandle | null,
): PickedFile {
  return {
    file: fileFromHandle(handle),
    remember: async () => {
      await saveHandle(handle);
      await (folder ? saveFolder(folder) : clearFolder());
    },
  };
}

async function findFile(
  folder: FileSystemDirectoryHandle,
  fileName: string,
): Promise<FileSystemFileHandle | null> {
  try {
    return await folder.getFileHandle(fileName);
  } catch (error) {
    // A folder of that name is no file to sync with; creating one then fails,
    // and the name is asked for again.
    if (
      error instanceof DOMException &&
      (error.name === 'NotFoundError' || error.name === 'TypeMismatchError')
    ) {
      return null;
    }

    throw error;
  }
}

function pickedFolder(folder: FileSystemDirectoryHandle): PickedFolder {
  return {
    name: folder.name,
    has: async (fileName) => (await findFile(folder, fileName)) !== null,
    file: async (fileName) =>
      picked(await folder.getFileHandle(fileName, { create: true }), folder),
  };
}

async function holds(
  folder: FileSystemDirectoryHandle,
  handle: FileSystemFileHandle,
): Promise<boolean> {
  const path = await folder.resolve(handle).catch(() => null);

  return path?.length === 1;
}

/**
 * Chrome renames a file in place only with write access to its folder, which
 * a file made with New file… comes with. Asks again for an access that lapsed.
 */
async function canRenameInPlace(): Promise<boolean> {
  const handle = await loadHandle();
  const folder = await loadFolder();

  if (!handle || !folder || !(await holds(folder, handle))) {
    return false;
  }

  return (
    (await handle.requestPermission({ mode: 'readwrite' })) === 'granted' &&
    (await folder.requestPermission({ mode: 'readwrite' })) === 'granted'
  );
}

async function renameRefusal(name: string): Promise<string | null> {
  const handle = await loadHandle();
  const folder = await loadFolder();

  if (!handle || !folder) {
    return 'The file is no longer linked.';
  }

  const existing = await findFile(folder, name);

  // On a case-insensitive disk, a change of case finds the file itself.
  return existing && !(await existing.isSameEntry(handle))
    ? `“${folder.name}” already has a file named ${name}.`
    : null;
}

async function pickRenamedFile(
  currentName: string,
): Promise<PickedFile | 'same' | null> {
  const handle = await loadHandle();

  if (!handle) {
    return null;
  }

  try {
    const next = await window.showSaveFilePicker({
      id: PICKER_ID,
      suggestedName: currentName,
      startIn: handle,
      types: RULES_FILE_TYPES,
    });

    return (await next.isSameEntry(handle)) ? 'same' : picked(next, null);
  } catch (error) {
    if (isAbort(error)) {
      return null;
    }

    throw error;
  }
}

const syncUi: SyncUi = {
  pickFolder: async () => {
    try {
      return pickedFolder(
        await window.showDirectoryPicker({ id: PICKER_ID, mode: 'readwrite' }),
      );
    } catch (error) {
      if (isAbort(error)) {
        return null;
      }

      throw error;
    }
  },
  pickExistingFile: async () => {
    try {
      const [handle] = await window.showOpenFilePicker({
        id: PICKER_ID,
        types: RULES_FILE_TYPES,
      });

      return handle ? picked(handle, null) : null;
    } catch (error) {
      if (isAbort(error)) {
        return null;
      }

      throw error;
    }
  },
  askFileName,
  nameTaken,
  canRenameInPlace,
  renameRefusal,
  pickRenamedFile,
  confirmFill,
  chooseMode,
  resolveConflict,
};

function showFlowResult(result: FlowResult): void {
  if (result.kind !== 'cancelled') {
    notice = result.message;
    render();
  }
}

/** Run one of the sync flows, and show how it went. */
function runSyncFlow(flow: () => Promise<FlowResult>): void {
  void flow()
    .catch((error: unknown): FlowResult => ({
      kind: 'failed',
      message: `File sync failed: ${String(error)}`,
    }))
    .then(showFlowResult);
}

async function allowFileAccess(): Promise<void> {
  const handle = await loadHandle();

  if (handle && (await fileFromHandle(handle).allowWrite())) {
    await syncWithFile(fileSyncDeps);
  }
}

function syncNow(): void {
  if (view === 'scripts') {
    scriptsView.refresh();
  }

  void syncWithFile(fileSyncDeps).catch((error: unknown) => {
    console.error('File sync failed', error);
  });
}

let manualSync: ManualSync = { busy: false, checkedAt: 0 };

function syncNowPressed(): void {
  if (manualSync.busy) {
    return;
  }

  const startedAt = Date.now();

  manualSync = { busy: true, checkedAt: manualSync.checkedAt };
  renderSync();
  void Promise.all([
    syncWithFile(fileSyncDeps),
    new Promise((resolve) => setTimeout(resolve, MIN_SYNCING_MS)),
  ])
    .then(([state]) => {
      fileSync = state;
    })
    .catch((error: unknown) => {
      console.error('File sync failed', error);
    })
    .finally(() => {
      manualSync = { busy: false, checkedAt: startedAt };
      renderSync();
    });
}

function stopSyncing(): void {
  if (
    confirm(
      `Stop syncing with ${fileSync.fileName}? Your rules stay here, and the file is left as it is.`,
    )
  ) {
    void unlinkFile(fileSyncDeps).then(() => {
      notice = 'Stopped syncing. The file was left as it is.';
      render();
    });
  }
}

function renderSync(): void {
  const focused = [...syncSlot.querySelectorAll('button')].findIndex(
    (element) => element === document.activeElement,
  );

  syncSlot.replaceChildren(
    renderSyncPanel(
      fileSync,
      {
        onNewFile: () => {
          runSyncFlow(() => linkNewFile(fileSyncDeps, syncUi));
        },
        onExistingFile: () => {
          runSyncFlow(() => linkExistingFile(fileSyncDeps, syncUi));
        },
        onAllow: () => void allowFileAccess(),
        onResolve: () => {
          runSyncFlow(() => resolveSyncConflicts(fileSyncDeps, syncUi));
        },
        onRename: () => {
          runSyncFlow(() => renameLinkedFile(fileSyncDeps, syncUi));
        },
        onSyncNow: syncNowPressed,
        onStop: stopSyncing,
        onImport: () => void importRules(),
        onExport: exportRules,
      },
      Date.now(),
      manualSync,
    ),
  );
  // A redraw replaces the buttons; keep the keyboard where it was.
  syncSlot.querySelectorAll('button')[focused]?.focus();
}

function flowLine(label: string, text: string): Child[] {
  return [h('dt', { text: label }), h('dd', { text, title: text })];
}

function ruleListItem(rule: Rule): HTMLElement {
  const selected = draft?.rule.id === rule.id;
  const title = ruleTitle(rule);
  const item = h(
    'li',
    {
      class: `rule-item${selected ? ' is-selected' : ''}${rule.enabled ? '' : ' is-disabled'}`,
      attrs: {
        tabindex: '0',
        role: 'button',
        'aria-current': String(selected),
        'data-rule-id': rule.id,
      },
    },
    [
      h('div', { class: 'rule-item-head' }, [
        h('div', { class: 'rule-item-name', text: title, title }),
        rule.enabled
          ? null
          : h('span', { class: 'rule-item-off', text: 'Off' }),
        toggle(
          rule.enabled,
          (enabled) => void setRuleEnabled(rule.id, enabled),
          `Enable ${title}`,
        ),
      ]),
      h('div', {
        class: 'rule-item-url mono truncate',
        text: describeUrlPatterns(rule),
        title: splitUrlPatterns(rule.urlPattern).join('\n'),
      }),
      h('dl', { class: 'rule-item-flow' }, [
        ...flowLine('When', describeWhen(rule)),
        ...flowLine('Then', describeThen(rule)),
      ]),
    ],
  );

  item.addEventListener('click', () => {
    selectRule(rule);
  });
  item.addEventListener('keydown', (event) => {
    if (event.target === item && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      selectRule(rule);
    }
  });

  return item;
}

function ruleListItems(): HTMLElement[] {
  if (rules.length === 0) {
    return [
      h('li', {
        class: 'rule-list-empty muted',
        text: 'No rules yet. Create one to start automating.',
      }),
    ];
  }

  const shown = rules.filter((rule) => matchesFilter(rule, filter));

  return shown.length === 0
    ? [
        h('li', {
          class: 'rule-list-empty muted',
          text: `No rule matches “${filter}”.`,
        }),
      ]
    : shown.map(ruleListItem);
}

function sidebar(): HTMLElement {
  const list = h('ul', { class: 'rule-list' }, ruleListItems());
  const enabled = rules.filter((rule) => rule.enabled).length;

  list.addEventListener(
    'scroll',
    () => {
      saveRuleListScroll(list);
    },
    { passive: true },
  );

  return h('aside', { class: 'sidebar' }, [
    h('div', { class: 'sidebar-head' }, [
      h('h2', { text: 'Rules' }),
      h('span', {
        class: 'muted',
        text:
          rules.length === 0 ? '' : `${enabled} of ${rules.length} switched on`,
      }),
      h('span', { class: 'spacer' }),
      button(
        '+ New rule',
        () => {
          startNewRule();
        },
        { class: 'button button-primary' },
      ),
    ]),
    rules.length < FILTER_FROM_RULES
      ? null
      : h('div', { class: 'sidebar-filter' }, [
          textInput(
            filter,
            (value) => {
              filter = value.trim();
              // Only the list is rebuilt, so the box keeps its focus.
              list.replaceChildren(...ruleListItems());
            },
            {
              placeholder: 'Filter by name, URL or what it does',
              label: 'Filter rules',
            },
          ),
        ]),
    list,
    syncSlot,
  ]);
}

function rulesContentChildren(): Child[] {
  const editor = draft
    ? renderRuleEditor(draft, {
        onChange: () => {
          refreshDirty();

          if (draft) {
            syncSaveState(draft);
          }
        },
        onRestructure: () => {
          refreshDirty();

          if (!updateRulesContent()) {
            render();
          }
        },
        onSave: () => void saveDraft(),
        onDelete: () => void deleteDraft(),
        onDuplicate: () => void duplicateDraft(),
        onDiscard: () => {
          draft = null;
          notice = '';
          render();
        },
      })
    : h('div', { class: 'panel empty' }, [
        rules.length === 0
          ? 'No rules yet. Create one to start automating.'
          : 'Select a rule to edit it, or create a new one.',
      ]);

  return [
    notice === ''
      ? null
      : h('div', {
          class: 'notice',
          text: notice,
          attrs: { role: 'status' },
        }),
    editor,
  ];
}

function updateRulesContent(): boolean {
  const content = app.querySelector(':scope > .content');

  if (!content) {
    return false;
  }

  content.replaceChildren(
    ...rulesContentChildren().filter(
      (child) => child !== null && child !== false && child !== undefined,
    ),
  );

  return true;
}

function syncSelectedRuleItem(): void {
  const selectedId = draft?.rule.id;

  for (const item of app.querySelectorAll('.rule-item')) {
    const selected =
      selectedId !== undefined &&
      item.getAttribute('data-rule-id') === selectedId;

    item.classList.toggle('is-selected', selected);
    item.setAttribute('aria-current', String(selected));
  }
}

function rulesView(): Child[] {
  // A filter that has nothing left to narrow would only hide rules.
  if (rules.length < FILTER_FROM_RULES) {
    filter = '';
  }

  return [sidebar(), h('div', { class: 'content' }, rulesContentChildren())];
}

function renderChrome(): void {
  tabs.replaceChildren(
    ...VIEWS.map(([id, label]) => {
      const tab = button(
        label,
        () => {
          const navigatingScripts =
            view !== id && (view === 'scripts' || id === 'scripts');

          view = id;

          if (navigatingScripts) {
            history.pushState(
              null,
              '',
              formatRoute(currentRoute()) || location.pathname,
            );
          }
          notice = '';
          render();
        },
        { class: `tab${view === id ? ' is-active' : ''}` },
      );

      tab.setAttribute('aria-pressed', String(view === id));

      return tab;
    }),
  );
  master.replaceChildren(
    h('span', {
      class: 'muted',
      text: settings.enabled ? 'Automation on' : 'Automation off',
    }),
    toggle(
      settings.enabled,
      (enabled) => {
        settings = { ...settings, enabled };
        void saveSettings(store, settings);
        render();
      },
      'Turn all rules and scripts on or off',
    ),
  );
}

function currentRoute(): Route {
  if (view === 'scripts') {
    return scriptsView.route();
  }

  if (view === 'activity') {
    return { kind: 'activity' };
  }

  // A new rule has no address until it is saved.
  return draft && !draft.isNew
    ? { kind: 'rule', id: draft.rule.id }
    : { kind: 'rules' };
}

/** Keep the hash on what is shown, so a reload lands on the same place. */
function syncHash(): void {
  const hash = formatRoute(currentRoute());

  if (location.hash !== hash) {
    history.replaceState(null, '', hash === '' ? location.pathname : hash);
  }
}

function render(): void {
  saveRuleListScroll();
  syncHash();
  renderChrome();
  renderSync();
  app.className = `app app-${view}`;

  if (view === 'scripts') {
    scriptsView.setAutomation(settings.enabled);

    if (!scriptsView.element.isConnected) {
      app.replaceChildren(scriptsView.element);
      scriptsView.open();
    }

    return;
  }

  app.replaceChildren(
    ...(view === 'rules'
      ? rulesView()
      : [
          renderActivity(activity, expanded, {
            onClear: () => {
              expanded.clear();
              void clearActivity(store);
            },
            onToggle: (key) => {
              // `delete` reports whether the entry was open.
              if (!expanded.delete(key)) {
                expanded.add(key);
              }

              render();
            },
          }),
        ]
    ).filter(
      (child) => child !== null && child !== false && child !== undefined,
    ),
  );

  if (view === 'rules' && filter === '' && ruleListScrollTop > 0) {
    const ruleList = app.querySelector('.rule-list');

    if (ruleList) {
      ruleList.scrollTop = ruleListScrollTop;
    }
  }
}

async function load(): Promise<void> {
  [rules, settings, activity, fileSync] = await Promise.all([
    loadRules(store),
    loadSettings(store),
    loadActivity(store),
    loadFileSyncState(store),
  ]);

  // A saved draft follows changes made elsewhere, such as the popup's toggle.
  // One with edits is left alone.
  if (draft && !draft.dirty && !draft.isNew) {
    const { id } = draft.rule;
    const current = rules.find((rule) => rule.id === id);

    draft = current ? editing(current, false) : null;
  }
}

/** Show what the hash names: on load, and when a link or the user changes it. */
function openFromHash(): void {
  const route = parseRoute(location.hash);

  switch (route.kind) {
    case 'new':
      startNewRule(route.urlPattern);
      break;
    case 'rule': {
      const rule = rules.find((candidate) => candidate.id === route.id);

      view = 'rules';

      if (rule) {
        selectRule(rule);
      }

      break;
    }
    case 'scripts':
      view = route.kind;
      scriptsView.select(route.fileName);
      break;
    case 'activity':
      view = route.kind;
      break;
    case 'rules':
      view = 'rules';
      break;
  }

  // Also puts the hash back when it named nothing that could be opened.
  render();
}

chrome.storage.onChanged.addListener((changes, area) => {
  const relevant =
    RULES_KEY in changes ||
    SETTINGS_KEY in changes ||
    ACTIVITY_KEY in changes ||
    FILE_SYNC_KEY in changes;

  if (area === 'local' && relevant) {
    void load().then(() => {
      // Rebuilding the form mid-edit would drop the caret, so wait for a save.
      if (!draft?.dirty || view !== 'rules') {
        render();
      } else {
        renderSync();
      }
    });
  }
});

// Coming back to this page may mean coming from the other profile, which
// shares the file.
window.addEventListener('focus', syncNow);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    syncNow();
  }
});

window.addEventListener('hashchange', openFromHash);
window.addEventListener('pagehide', () => {
  saveRuleListScroll();
});
window.addEventListener('beforeunload', (event) => {
  if (draft?.dirty || scriptsView.dirty()) {
    event.preventDefault();
  }
});

await load();
openFromHash();
syncNow();
