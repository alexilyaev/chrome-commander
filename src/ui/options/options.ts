import { createRule, duplicateRule } from '../../shared/defaults';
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
  saveRules,
  saveSettings,
  type Settings,
  SETTINGS_KEY,
} from '../../shared/storage';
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
import { validateRule } from './validate-rule';

type View = 'rules' | 'activity';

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
  ['activity', 'Activity'],
];

const store = chrome.storage.local;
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
let view: View = 'rules';
let draft: Draft | null = null;
let notice = '';
/** What is typed into the rule list's filter box. */
let filter = '';
/** Activity entries whose steps are showing. */
const expanded = new Set<string>();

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

  notice = '';
  draft = editing(rule, false);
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

async function persistRules(next: Rule[]): Promise<void> {
  rules = next;
  await saveRules(store, next);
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
  const exists = rules.some((rule) => rule.id === saved.id);

  draft = editing(saved, false);
  notice = `Saved “${ruleTitle(saved)}”.`;
  await persistRules(
    exists
      ? rules.map((rule) => (rule.id === saved.id ? saved : rule))
      : [...rules, saved],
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
  await persistRules(rules.filter((rule) => rule.id !== id));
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
  await persistRules(rules.toSpliced(index + 1, 0, copy));
  render();
}

async function setRuleEnabled(id: string, enabled: boolean): Promise<void> {
  if (draft?.rule.id === id) {
    // Saved at once, so the switch is not one of the draft's unsaved edits.
    draft.rule.enabled = enabled;
    draft.opened.enabled = enabled;
  }

  notice = '';

  await persistRules(
    rules.map((rule) => (rule.id === id ? { ...rule, enabled } : rule)),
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
  await persistRules([...rules, ...imported.rules]);
  render();
}

function exportRules(): void {
  downloadText('chrome-commander-rules.json', serializeRules(rules));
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
    h('div', { class: 'sidebar-foot' }, [
      button('Import', () => void importRules(), {
        class: 'button button-quiet',
        title: 'Add rules from a JSON file',
      }),
      button('Export', exportRules, {
        class: 'button button-quiet',
        title: 'Save all rules to a JSON file',
      }),
    ]),
  ]);
}

function rulesView(): Child[] {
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
          render();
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

  // A filter that has nothing left to narrow would only hide rules.
  if (rules.length < FILTER_FROM_RULES) {
    filter = '';
  }

  return [
    sidebar(),
    h('div', { class: 'content' }, [
      notice === ''
        ? null
        : h('div', {
            class: 'notice',
            text: notice,
            attrs: { role: 'status' },
          }),
      editor,
    ]),
  ];
}

function renderChrome(): void {
  tabs.replaceChildren(
    ...VIEWS.map(([id, label]) => {
      const tab = button(
        label,
        () => {
          view = id;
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
      'Turn all rules on or off',
    ),
  );
}

function currentRoute(): Route {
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
  syncHash();
  renderChrome();
  app.className = `app app-${view}`;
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
}

async function load(): Promise<void> {
  [rules, settings, activity] = await Promise.all([
    loadRules(store),
    loadSettings(store),
    loadActivity(store),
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
    case 'activity':
      view = 'activity';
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
    RULES_KEY in changes || SETTINGS_KEY in changes || ACTIVITY_KEY in changes;

  if (area === 'local' && relevant) {
    void load().then(() => {
      // Rebuilding the form mid-edit would drop the caret, so wait for a save.
      if (!draft?.dirty || view !== 'rules') {
        render();
      }
    });
  }
});

window.addEventListener('hashchange', openFromHash);
window.addEventListener('beforeunload', (event) => {
  if (draft?.dirty) {
    event.preventDefault();
  }
});

await load();
openFromHash();
