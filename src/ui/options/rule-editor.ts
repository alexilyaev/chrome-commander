import { createAction, createCondition } from '../../shared/defaults';
import {
  type Action,
  type Condition,
  conditionGroups,
  type ConditionJoin,
  DEFAULT_CLOSE_COUNTDOWN_SECONDS,
  MAX_CLOSE_COUNTDOWN_SECONDS,
  MAX_DELAY_MS,
  MAX_RUNS_PER_PAGE,
  MAX_WAIT_MS,
  MIN_CLOSE_COUNTDOWN_SECONDS,
  type LoadMoment,
  type Rule,
  type Trigger,
} from '../../shared/rule-schema';
import {
  button,
  checkbox,
  type Child,
  h,
  numberInput,
  select,
  textArea,
  textInput,
  toggle,
} from '../dom';
import { dropIndex, moveCondition } from './reorder';

export interface RuleEditorCallbacks {
  /** A field changed in place; the form keeps its focus. */
  onChange: () => void;
  /** Rows were added, removed, or changed kind; the form must be rebuilt. */
  onRestructure: () => void;
  onSave: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onDiscard: () => void;
}

export interface RuleEditorState {
  rule: Rule;
  isNew: boolean;
  dirty: boolean;
  problems: string[];
}

const DIRTY_STATUS_ID = 'dirty-status';
const SAVE_BUTTON_ID = 'save-rule';

/** A saved rule with nothing changed has nothing to save. */
function canSave(state: RuleEditorState): boolean {
  return state.isNew || state.dirty;
}

function saveHint(state: RuleEditorState): string {
  return canSave(state) ? '' : 'No changes to save';
}

/**
 * Bring the Save button and the status beside it up to date after a field
 * changed in place, without rebuilding the form and losing the caret.
 */
export function syncSaveState(state: RuleEditorState): void {
  const save = document.getElementById(SAVE_BUTTON_ID);
  const status = document.getElementById(DIRTY_STATUS_ID);

  if (save instanceof HTMLButtonElement) {
    save.disabled = !canSave(state);
    save.title = saveHint(state);
  }

  if (status) {
    status.textContent = state.dirty ? 'Unsaved changes' : '';
  }
}

const CONDITION_KINDS: readonly (readonly [Condition['kind'], string])[] = [
  ['text', 'Text contains'],
  ['selector', 'Element exists'],
  ['html', 'HTML matches regex'],
];

const CONDITION_JOIN_CHOICES: readonly (readonly [ConditionJoin, string])[] = [
  ['and', 'AND'],
  ['or', 'OR'],
];

const ACTION_KINDS: readonly (readonly [Action['kind'], string])[] = [
  ['close-tab', 'Close the tab'],
  ['click', 'Click element'],
  ['fill', 'Fill input'],
  ['remove', 'Remove element'],
  ['wait', 'Wait'],
  ['navigate', 'Go to URL'],
  ['reload', 'Reload the page'],
];

const CLOSE_TAB_COUNTDOWN_CHOICES: readonly (readonly [
  'show' | 'hide',
  string,
])[] = [
  ['show', 'Show countdown'],
  ['hide', 'No countdown'],
];

const TRIGGER_CHOICES: readonly (readonly [Trigger, string])[] = [
  ['load', 'On page load'],
  ['match', 'On rule match'],
];

const LOAD_MOMENT_CHOICES: readonly (readonly [LoadMoment, string])[] = [
  ['start', 'As soon as the page starts loading'],
  ['dom-ready', 'When the HTML is ready'],
  ['loaded', 'When the page has fully loaded'],
];

const CHECK_INTERVALS_MS = [100, 250, 500, 1000, 2000, 5000, 10_000, 30_000];

function formatInterval(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${ms / 1000} s`;
}

/** The usual intervals, plus the rule's own if an import brought another. */
function checkIntervalChoices(current: number): (readonly [string, string])[] {
  return [...new Set([...CHECK_INTERVALS_MS, current])]
    .sort((first, second) => first - second)
    .map((ms) => [String(ms), formatInterval(ms)] as const);
}

function mono(
  value: string,
  onInput: (value: string) => void,
  placeholder: string,
  label: string,
): HTMLInputElement {
  return textInput(value, onInput, {
    placeholder,
    label,
    class: 'input input-mono grow',
  });
}

function scopeInput(
  condition: Extract<Condition, { selector: string }>,
  onChange: () => void,
): HTMLInputElement {
  return mono(
    condition.selector,
    (value) => {
      condition.selector = value;
      onChange();
    },
    'inside selector (optional)',
    'Limit to elements matching this CSS selector',
  );
}

function conditionFields(condition: Condition, onChange: () => void): Child[] {
  switch (condition.kind) {
    case 'selector':
      return [
        mono(
          condition.selector,
          (value) => {
            condition.selector = value;
            onChange();
          },
          'CSS selector, e.g. .modal.is-open',
          'CSS selector',
        ),
      ];
    case 'text':
      return [
        textInput(
          condition.text,
          (value) => {
            condition.text = value;
            onChange();
          },
          {
            placeholder: 'Text on the page, any case',
            label: 'Text to find',
            class: 'input grow',
          },
        ),
        scopeInput(condition, onChange),
      ];
    case 'html':
      return [
        mono(
          condition.pattern,
          (value) => {
            condition.pattern = value;
            onChange();
          },
          'Regex, e.g. <meta name="status" content="done">',
          'Regular expression',
        ),
        textInput(
          condition.flags,
          (value) => {
            condition.flags = value;
            onChange();
          },
          {
            placeholder: 'flags',
            label: 'Regex flags',
            class: 'input input-mono flags',
          },
        ),
        scopeInput(condition, onChange),
      ];
  }
}

function actionFields(action: Action, callbacks: RuleEditorCallbacks): Child[] {
  switch (action.kind) {
    case 'click':
    case 'remove':
      return [
        mono(
          action.selector,
          (value) => {
            action.selector = value;
            callbacks.onChange();
          },
          'CSS selector, e.g. button.accept',
          'CSS selector',
        ),
      ];
    case 'fill':
      return [
        mono(
          action.selector,
          (value) => {
            action.selector = value;
            callbacks.onChange();
          },
          'CSS selector, e.g. input[name=q]',
          'CSS selector',
        ),
        textInput(
          action.value,
          (value) => {
            action.value = value;
            callbacks.onChange();
          },
          {
            placeholder: 'Value',
            label: 'Value to enter',
            class: 'input grow',
          },
        ),
      ];
    case 'navigate':
      return [
        mono(
          action.url,
          (value) => {
            action.url = value;
            callbacks.onChange();
          },
          'https://example.com/',
          'URL to open',
        ),
      ];
    case 'wait':
      return [
        numberInput(
          action.ms,
          (value) => {
            action.ms = value;
            callbacks.onChange();
          },
          { min: 0, max: MAX_WAIT_MS, label: 'Milliseconds to wait' },
        ),
        h('span', { class: 'muted', text: 'ms' }),
      ];
    case 'close-tab':
      return [
        select(
          CLOSE_TAB_COUNTDOWN_CHOICES,
          action.showCountdown ? 'show' : 'hide',
          (value) => {
            action.showCountdown = value === 'show';

            if (
              !action.showCountdown &&
              (!Number.isInteger(action.countdownSeconds) ||
                action.countdownSeconds < MIN_CLOSE_COUNTDOWN_SECONDS ||
                action.countdownSeconds > MAX_CLOSE_COUNTDOWN_SECONDS)
            ) {
              action.countdownSeconds = DEFAULT_CLOSE_COUNTDOWN_SECONDS;
            }

            callbacks.onRestructure();
          },
          'Close tab countdown',
        ),
        ...(action.showCountdown
          ? [
              numberInput(
                action.countdownSeconds,
                (value) => {
                  action.countdownSeconds = value;
                  callbacks.onChange();
                },
                {
                  min: MIN_CLOSE_COUNTDOWN_SECONDS,
                  max: MAX_CLOSE_COUNTDOWN_SECONDS,
                  step: 1,
                  label: 'Seconds to count down',
                },
              ),
              h('span', { class: 'muted', text: 's' }),
            ]
          : []),
        h('span', { class: 'grow' }),
      ];
    case 'reload':
      return [h('span', { class: 'grow' })];
  }
}

function iconButton(
  symbol: string,
  label: string,
  onClick: () => void,
  disabled = false,
): HTMLButtonElement {
  const element = button(symbol, onClick, {
    class: 'button button-quiet button-icon',
    title: label,
    attrs: { 'aria-label': label },
  });

  element.disabled = disabled;

  return element;
}

function swap<T>(items: T[], from: number, to: number): void {
  const moved = items[from];
  const displaced = items[to];

  if (moved !== undefined && displaced !== undefined) {
    items[from] = displaced;
    items[to] = moved;
  }
}

function joinSelect(
  condition: Condition,
  callbacks: RuleEditorCallbacks,
): HTMLSelectElement {
  const element = select(
    CONDITION_JOIN_CHOICES,
    condition.join,
    (join) => {
      condition.join = join;
      callbacks.onRestructure();
    },
    'Combine with the conditions above',
  );

  element.classList.add('join');

  return element;
}

/** The condition row being dragged. Only one editor is on the page at a time. */
let draggedCondition: number | null = null;

function reorderCondition(
  rule: Rule,
  from: number,
  to: number,
  callbacks: RuleEditorCallbacks,
): void {
  if (from === to || to < 0 || to >= rule.conditions.length) {
    return;
  }

  moveCondition(rule.conditions, from, to);
  callbacks.onRestructure();

  // The form was rebuilt, so the handle that had the focus is gone.
  const handle = document.querySelectorAll('.editor .drag-handle')[to];

  if (handle instanceof HTMLElement) {
    handle.focus();
  }
}

/**
 * The grip that reorders a condition. The row is draggable only while the
 * grip is held, so text in the row's fields can still be selected.
 */
function dragHandle(
  row: HTMLElement,
  rule: Rule,
  index: number,
  callbacks: RuleEditorCallbacks,
): HTMLButtonElement {
  const handle = button('', () => undefined, {
    class: 'drag-handle',
    title: 'Drag to reorder',
    attrs: {
      'aria-label': `Reorder condition ${index + 1}: drag, or press the Up or Down arrow key`,
    },
  });

  handle.addEventListener('pointerdown', () => {
    row.draggable = true;
  });
  handle.addEventListener('pointerup', () => {
    row.draggable = false;
  });
  handle.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      reorderCondition(
        rule,
        index,
        event.key === 'ArrowUp' ? index - 1 : index + 1,
        callbacks,
      );
    }
  });

  return handle;
}

function isBelowMiddle(row: HTMLElement, event: DragEvent): boolean {
  const { top, height } = row.getBoundingClientRect();

  return event.clientY > top + height / 2;
}

function makeDropTarget(
  row: HTMLElement,
  rule: Rule,
  index: number,
  callbacks: RuleEditorCallbacks,
): void {
  const clearMark = (): void => {
    row.classList.remove('drop-before', 'drop-after');
  };

  row.addEventListener('dragstart', (event) => {
    if (!row.draggable) {
      return;
    }

    draggedCondition = index;
    row.classList.add('is-dragging');

    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      // Without data, some browsers do not start the drag.
      event.dataTransfer.setData('text/plain', String(index));
    }
  });
  row.addEventListener('dragend', () => {
    draggedCondition = null;
    row.draggable = false;
    row.classList.remove('is-dragging');
  });
  row.addEventListener('dragover', (event) => {
    if (draggedCondition === null) {
      return;
    }

    // Accepting the drag is what lets `drop` fire.
    event.preventDefault();
    clearMark();

    if (draggedCondition !== index) {
      row.classList.add(
        isBelowMiddle(row, event) ? 'drop-after' : 'drop-before',
      );
    }
  });
  row.addEventListener('dragleave', clearMark);
  row.addEventListener('drop', (event) => {
    const from = draggedCondition;

    if (from === null) {
      return;
    }

    event.preventDefault();
    draggedCondition = null;
    clearMark();
    reorderCondition(
      rule,
      from,
      dropIndex(from, index, isBelowMiddle(row, event)),
      callbacks,
    );
  });
}

function conditionRow(
  rule: Rule,
  index: number,
  condition: Condition,
  callbacks: RuleEditorCallbacks,
): HTMLElement {
  const startsGroup = index > 0 && condition.join === 'or';
  const row = h('div', { class: `row${startsGroup ? ' row-or' : ''}` }, [
    index === 0
      ? h('span', { class: 'join muted', text: 'If' })
      : joinSelect(condition, callbacks),
    select(
      CONDITION_KINDS,
      condition.kind,
      (kind) => {
        rule.conditions[index] = createCondition(kind, condition.join);
        callbacks.onRestructure();
      },
      'Condition type',
    ),
    ...conditionFields(condition, callbacks.onChange),
    checkbox(
      condition.negate,
      (checked) => {
        condition.negate = checked;
        callbacks.onChange();
      },
      'Not',
    ),
    iconButton('✕', 'Remove condition', () => {
      rule.conditions.splice(index, 1);

      // Whichever condition is first now has nothing before it to join.
      const [first] = rule.conditions;

      if (first) {
        first.join = 'and';
      }

      callbacks.onRestructure();
    }),
  ]);

  makeDropTarget(row, rule, index, callbacks);
  row.prepend(dragHandle(row, rule, index, callbacks));

  return row;
}

function actionRow(
  rule: Rule,
  index: number,
  action: Action,
  callbacks: RuleEditorCallbacks,
): HTMLElement {
  const last = rule.actions.length - 1;

  return h('div', { class: 'row' }, [
    h('span', { class: 'step muted', text: `${index + 1}.` }),
    select(
      ACTION_KINDS,
      action.kind,
      (kind) => {
        rule.actions[index] = createAction(kind);
        callbacks.onRestructure();
      },
      'Action type',
    ),
    ...actionFields(action, callbacks),
    iconButton(
      '↑',
      'Move up',
      () => {
        swap(rule.actions, index, index - 1);
        callbacks.onRestructure();
      },
      index === 0,
    ),
    iconButton(
      '↓',
      'Move down',
      () => {
        swap(rule.actions, index, index + 1);
        callbacks.onRestructure();
      },
      index === last,
    ),
    iconButton('✕', 'Remove action', () => {
      rule.actions.splice(index, 1);
      callbacks.onRestructure();
    }),
  ]);
}

function conditionsHint(conditions: Condition[]): string {
  if (conditions.length === 0) {
    return 'No conditions: the rule runs as soon as the URL matches.';
  }

  return conditionGroups(conditions).length === 1
    ? 'All of these must be true.'
    : 'AND is applied before OR: rows joined by AND form a group, and one true group is enough.';
}

function section(title: string, hint: string, children: Child[]): HTMLElement {
  return h('section', { class: 'editor-section' }, [
    h('div', { class: 'section-head' }, [
      h('h3', { text: title }),
      h('span', { class: 'muted', text: hint }),
    ]),
    ...children,
  ]);
}

function hintLine(term: string, explanation: string): HTMLElement {
  return h('span', { class: 'hint-line' }, [
    h('strong', { text: term }),
    ` — ${explanation}`,
  ]);
}

function loadFields(rule: Rule, callbacks: RuleEditorCallbacks): Child[] {
  return [
    labelled(
      'Check',
      select(
        LOAD_MOMENT_CHOICES,
        rule.loadAt,
        (value) => {
          rule.loadAt = value;
          callbacks.onChange();
        },
        'Check when',
      ),
      ['In a single-page app, each change of address counts as a page load.'],
    ),
  ];
}

function watchFields(rule: Rule, callbacks: RuleEditorCallbacks): Child[] {
  return [
    labelled(
      'Check every',
      select(
        checkIntervalChoices(rule.checkEveryMs),
        String(rule.checkEveryMs),
        (value) => {
          rule.checkEveryMs = Number(value);
          callbacks.onChange();
        },
        'Check every',
      ),
      [
        'The page is checked when it changes, at most this often. A longer gap is lighter on a busy page.',
      ],
    ),
    h('div', { class: 'field' }, [
      checkbox(
        rule.runMode === 'every-match',
        (checked) => {
          rule.runMode = checked ? 'every-match' : 'once';
          callbacks.onChange();
        },
        'Run again every time the conditions become true again',
      ),
      h('span', {
        class: 'field-hint muted',
        text: `Otherwise the rule runs once per page. Repeats suit a dialog that keeps coming back, and are limited to one a second and ${MAX_RUNS_PER_PAGE} per page.`,
      }),
    ]),
  ];
}

function labelled(
  label: string,
  control: Child,
  hint: Child[] = [],
): HTMLElement {
  return h('label', { class: 'field' }, [
    h('span', { class: 'field-label', text: label }),
    control,
    hint.length === 0 ? null : h('span', { class: 'field-hint muted' }, hint),
  ]);
}

export function renderRuleEditor(
  state: RuleEditorState,
  callbacks: RuleEditorCallbacks,
): HTMLElement {
  const { rule } = state;
  // A submit button, so Enter in any text field saves the rule.
  const save = h('button', {
    class: 'button button-primary',
    text: 'Save rule',
  });

  save.type = 'submit';
  save.id = SAVE_BUTTON_ID;
  save.disabled = !canSave(state);
  save.title = saveHint(state);

  const form = h('form', { class: 'editor', attrs: { novalidate: '' } }, [
    h('div', { class: 'editor-head' }, [
      textInput(
        rule.name,
        (value) => {
          rule.name = value;
          callbacks.onChange();
        },
        { placeholder: 'Rule name', label: 'Rule name', class: 'input name' },
      ),
      toggle(
        rule.enabled,
        (checked) => {
          rule.enabled = checked;
          callbacks.onChange();
        },
        'Rule enabled',
      ),
    ]),

    state.problems.length === 0
      ? null
      : h(
          'ul',
          { class: 'problems', attrs: { role: 'alert' } },
          state.problems.map((problem) => h('li', { text: problem })),
        ),

    section('On pages matching', '', [
      labelled(
        'URL patterns',
        textArea(
          rule.urlPattern,
          (value) => {
            rule.urlPattern = value;
            callbacks.onChange();
          },
          {
            placeholder: 'https://*.example.com/*',
            label: 'URL patterns',
            class: 'input input-mono',
          },
        ),
        [
          'One per line; the rule runs on a page that matches any of them. Use ',
          h('code', { class: 'mono', text: '*' }),
          ' for any characters, or write a regular expression between slashes: ',
          h('code', {
            class: 'mono',
            text: '/^https:\\/\\/example\\.com\\/\\d+$/',
          }),
        ],
      ),
    ]),

    section('When', conditionsHint(rule.conditions), [
      ...rule.conditions.map((condition, index) =>
        conditionRow(rule, index, condition, callbacks),
      ),
      button('+ Add condition', () => {
        rule.conditions.push(createCondition('text'));
        callbacks.onRestructure();
      }),
    ]),

    section('Then', 'Actions run in order and stop at the first failure.', [
      ...rule.actions.map((action, index) =>
        actionRow(rule, index, action, callbacks),
      ),
      button('+ Add action', () => {
        rule.actions.push(createAction('click'));
        callbacks.onRestructure();
      }),
    ]),

    section('Run', '', [
      labelled(
        'Run',
        select(
          TRIGGER_CHOICES,
          rule.trigger,
          (value) => {
            rule.trigger = value;
            callbacks.onRestructure();
          },
          'Run',
        ),
        [
          hintLine(
            'On page load',
            'checks the conditions once, at the moment chosen below. Content that appears later is not seen.',
          ),
          hintLine(
            'On rule match',
            'keeps watching the page and runs when the conditions become true, however late that is.',
          ),
        ],
      ),
      ...(rule.trigger === 'load'
        ? loadFields(rule, callbacks)
        : watchFields(rule, callbacks)),
      labelled(
        'Delay before running (ms)',
        numberInput(
          rule.delayMs,
          (value) => {
            rule.delayMs = value;
            callbacks.onChange();
          },
          { min: 0, max: MAX_DELAY_MS },
        ),
        ['The conditions must still hold when the delay ends.'],
      ),
    ]),

    h('div', { class: 'editor-foot' }, [
      save,
      state.isNew
        ? button('Cancel', callbacks.onDiscard)
        : button('Duplicate', callbacks.onDuplicate),
      state.isNew
        ? null
        : button('Delete', callbacks.onDelete, {
            class: 'button button-danger',
          }),
      h('span', {
        class: 'muted',
        text: state.dirty ? 'Unsaved changes' : '',
        attrs: { id: DIRTY_STATUS_ID, 'aria-live': 'polite' },
      }),
    ]),
  ]);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    callbacks.onSave();
  });

  return form;
}
