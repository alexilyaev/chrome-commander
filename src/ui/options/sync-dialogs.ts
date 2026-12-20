import { describeThen, describeWhen, ruleTitle } from '../../shared/describe';
import { scriptFileName } from '../../shared/file-name';
import type { ConflictChoice, RuleConflict } from '../../shared/rule-merge';
import type { Rule } from '../../shared/rule-schema';
import { splitUrlPatterns } from '../../shared/url-pattern';
import { button, type Child, h } from '../dom';
import type { LinkMode, NameRequest, TakenChoice } from './sync-flow';

interface Choice<T> {
  label: string;
  value: T;
  primary?: boolean;
}

/**
 * Show a modal dialog and resolve with the choice the user clicks, or null
 * when they cancel it (the Cancel button or Escape).
 */
function ask<T>(
  title: string,
  body: Child[],
  choices: Choice<T>[],
  wide = false,
): Promise<T | null> {
  return new Promise((resolve) => {
    const dialog = h('dialog', {
      class: `dialog${wide ? ' dialog-wide' : ''}`,
    });
    const settle = (value: T | null): void => {
      dialog.close();
      dialog.remove();
      resolve(value);
    };

    dialog.append(
      h('h2', { class: 'dialog-title', text: title }),
      h('div', { class: 'dialog-body' }, body),
      h('div', { class: 'dialog-actions' }, [
        button(
          'Cancel',
          () => {
            settle(null);
          },
          { class: 'button button-quiet' },
        ),
        h('span', { class: 'spacer' }),
        ...choices.map((choice) =>
          button(
            choice.label,
            () => {
              settle(choice.value);
            },
            {
              class: `button${choice.primary === true ? ' button-primary' : ''}`,
            },
          ),
        ),
      ]),
    );
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      settle(null);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

export async function confirmFill(
  fileName: string,
  ruleCount: number,
): Promise<boolean> {
  const answer = await ask(
    `Sync with ${fileName}`,
    [
      h('p', {
        text: `${fileName} has no rules yet. This profile’s ${ruleCount} rule(s) will be written to it, and kept in sync from now on.`,
      }),
    ],
    [{ label: 'Start syncing', value: true, primary: true }],
  );

  return answer === true;
}

export function chooseMode(
  fileName: string,
  fileRuleCount: number,
  localRuleCount: number,
): Promise<LinkMode | null> {
  return ask<LinkMode>(
    `${fileName} already has rules`,
    [
      h('p', {
        text: `The file holds ${fileRuleCount} rule(s), and this profile has ${localRuleCount}.`,
      }),
      h('ul', { class: 'dialog-list' }, [
        h('li', {}, [
          h('strong', { text: 'Merge' }),
          ' keeps the rules from both. Where the same rule differs, you pick the version to keep.',
        ]),
        h('li', {}, [
          h('strong', { text: 'Replace mine' }),
          ' drops this profile’s rules and uses the file’s.',
        ]),
      ]),
    ],
    [
      { label: 'Replace mine', value: 'replace' },
      { label: 'Merge', value: 'merge', primary: true },
    ],
  );
}

function nameInput(initial: string, title = false): HTMLInputElement {
  const input = h('input', {
    class: title ? 'input' : 'input mono',
    attrs: { 'aria-label': title ? 'Title' : 'File name', autofocus: '' },
  });
  const stem =
    !title && initial.toLowerCase().endsWith('.json')
      ? initial.length - '.json'.length
      : initial.length;

  input.type = 'text';
  input.value = initial;
  input.spellcheck = false;
  input.addEventListener(
    'focus',
    () => {
      // Ready to type over the name, keeping the extension.
      input.setSelectionRange(0, stem);
    },
    { once: true },
  );
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      input
        .closest('dialog')
        ?.querySelector<HTMLButtonElement>('.button-primary')
        ?.click();
    }
  });

  return input;
}

export function askScriptsFolder() {
  return ask(
    'Choose a scripts folder',
    [
      h('p', {
        text: 'Choose a dedicated folder for your .ts scripts. Use a synced folder to share them across devices.',
      }),
      h('p', {
        text: 'Chrome Commander adds tsconfig.json and chrome-commander.d.ts if missing. An empty folder also gets a YouTube example.',
      }),
    ],
    [{ label: 'Choose folder…', value: true, primary: true }],
  );
}

export async function askScriptTitle(taken: ReadonlySet<string>) {
  const input = nameInput('', true);

  input.placeholder = 'Hide YouTube distractions';
  const preview = h('output', {
    class: 'mono muted truncate script-name-preview',
    attrs: { 'aria-label': 'File name' },
  });

  function update(): void {
    const title = input.value.trim();

    preview.value = title ? scriptFileName(title, taken) : '';
    preview.title = preview.value;
    const create = input
      .closest('dialog')
      ?.querySelector<HTMLButtonElement>('.button-primary');

    if (create) {
      create.disabled = !title;
    }
  }

  input.addEventListener('input', update);
  const result = ask(
    'New script',
    [
      h('label', { class: 'dialog-field script-name-field' }, ['Title', input]),
      preview,
    ],
    [{ label: 'Create draft', value: true, primary: true }],
  );

  update();

  if (!(await result)) {
    return null;
  }

  return input.value.trim();
}

/** The name for a new sync file, or a new name for the linked one. */
export async function askFileName(
  request: NameRequest,
): Promise<string | null> {
  const input = nameInput(request.initial);
  const creating = request.kind === 'new';
  const answer = await ask(
    creating ? 'Name the sync file' : `Rename ${request.context}`,
    [
      h('p', {
        text: creating
          ? `The file is created in “${request.context}”. Give each profile’s file its own name, unless the profiles should share their rules.`
          : 'Other Chrome profiles synced with this file lose track of it, and ask you to choose it again.',
      }),
      h('label', { class: 'dialog-field' }, [input]),
      request.error === ''
        ? h('p', {
            class: 'dialog-hint muted',
            text: '.json is added if you leave it out.',
          })
        : h('p', {
            class: 'dialog-error',
            text: request.error,
            attrs: { role: 'alert' },
          }),
    ],
    [
      {
        label: creating ? 'Create and sync' : 'Rename',
        value: true,
        primary: true,
      },
    ],
  );

  return answer === true ? input.value : null;
}

export function nameTaken(
  fileName: string,
  folderName: string,
): Promise<TakenChoice | null> {
  return ask<TakenChoice>(
    `${fileName} already exists`,
    [
      h('p', {
        text: `“${folderName}” already has a file of that name, perhaps one another profile syncs with. Sync with it too, or choose another name.`,
      }),
    ],
    [
      { label: 'Choose another name', value: 'rename' },
      { label: 'Sync with it', value: 'link', primary: true },
    ],
  );
}

interface Row {
  label: string;
  show: (rule: Rule) => string;
}

const ROWS: Row[] = [
  { label: 'Name', show: ruleTitle },
  { label: 'Switched on', show: (rule) => (rule.enabled ? 'Yes' : 'No') },
  {
    label: 'Pages',
    show: (rule) => splitUrlPatterns(rule.urlPattern).join('\n'),
  },
  { label: 'When', show: describeWhen },
  { label: 'Then', show: describeThen },
];

const DELETED = 'Deleted';

function cell(rule: Rule | null, row: Row): string {
  return rule === null ? DELETED : row.show(rule);
}

function ruleJson(rule: Rule | null): HTMLElement | null {
  return rule === null
    ? null
    : h('details', { class: 'dialog-json' }, [
        h('summary', { text: 'Full rule' }),
        h('pre', { class: 'mono', text: JSON.stringify(rule, null, 2) }),
      ]);
}

function comparison(conflict: RuleConflict): HTMLElement {
  const { local, remote } = conflict;

  return h('table', { class: 'conflict-table' }, [
    h('thead', {}, [
      h('tr', {}, [
        h('th'),
        h('th', { text: 'This profile' }),
        h('th', { text: 'The file' }),
      ]),
    ]),
    h(
      'tbody',
      {},
      ROWS.map((row) => {
        const mine = cell(local, row);
        const theirs = cell(remote, row);

        return h('tr', { class: mine === theirs ? '' : 'is-different' }, [
          h('th', { text: row.label }),
          h('td', { text: mine }),
          h('td', { text: theirs }),
        ]);
      }),
    ),
    h('tfoot', {}, [
      h('tr', {}, [
        h('th'),
        h('td', {}, [ruleJson(local)]),
        h('td', {}, [ruleJson(remote)]),
      ]),
    ]),
  ]);
}

export function resolveConflict(
  conflict: RuleConflict,
  position: number,
  total: number,
): Promise<ConflictChoice | null> {
  const rule = conflict.local ?? conflict.remote;
  const name = rule ? ruleTitle(rule) : conflict.id;
  const keep = (side: Rule | null, owner: string): string =>
    side === null ? `Delete it, like ${owner}` : `Keep ${owner}’s version`;

  return ask<ConflictChoice>(
    total > 1
      ? `Conflict ${position} of ${total}: “${name}”`
      : `Conflict: “${name}”`,
    [
      h('p', {
        text: 'This rule is different here and in the file. Pick the version to keep; the other is replaced.',
      }),
      comparison(conflict),
    ],
    [
      { label: keep(conflict.remote, 'the file'), value: 'remote' },
      {
        label: keep(conflict.local, 'this profile'),
        value: 'local',
        primary: true,
      },
    ],
    true,
  );
}
