import type { ActivityEntry, RunStep } from '../../shared/storage';
import { button, h } from '../dom';
import {
  formatClockTime,
  formatDateTime,
  formatElapsed,
  OUTCOME_LABELS,
} from '../format';

const COLUMNS = ['When', 'Result', 'Rule', 'Page', 'Detail'];
const STEP_MARKS: Record<RunStep['status'], string> = {
  ok: '✓',
  failed: '✕',
  info: '•',
};

export interface ActivityCallbacks {
  onClear: () => void;
  /** Open or close one entry's steps. */
  onToggle: (key: string) => void;
}

/** Names an entry across re-renders. Entries from before runs had ids lack one. */
export function entryKey(entry: ActivityEntry): string {
  return entry.runId === '' ? `${entry.at}:${entry.ruleId}` : entry.runId;
}

function summary(entry: ActivityEntry): string {
  if (entry.detail !== '') {
    return entry.detail;
  }

  return entry.outcome === 'unfinished' ? 'No ending was recorded' : '';
}

/** Every run this version logs has an id, so one without is from older code. */
function missingSteps(entry: ActivityEntry): string {
  return entry.runId === ''
    ? 'No steps: this run was logged by an older version of the extension, from before runs were traced. If the run is recent, the extension is still running old code. Reload it on chrome://extensions, then reload the page.'
    : 'No steps were recorded for this run.';
}

function stepItem(step: RunStep, startedAt: number): HTMLElement {
  return h('li', { class: `step step-${step.status}` }, [
    h('span', {
      class: 'step-time mono muted',
      text: formatElapsed(step.at - startedAt),
      title: formatClockTime(step.at),
    }),
    h('span', {
      class: 'step-mark',
      text: STEP_MARKS[step.status],
      attrs: { 'aria-hidden': 'true' },
    }),
    h('span', { class: 'step-text', text: step.text }),
  ]);
}

function steps(entry: ActivityEntry): HTMLElement {
  const startedAt = entry.steps[0]?.at ?? entry.at;

  return h('div', { class: 'run' }, [
    h('div', { class: 'run-page mono', text: entry.url }),
    entry.steps.length === 0
      ? h('p', { class: 'muted', text: missingSteps(entry) })
      : h(
          'ol',
          { class: 'steps' },
          entry.steps.map((step) => stepItem(step, startedAt)),
        ),
    entry.outcome === 'unfinished'
      ? h('p', {
          class: 'run-note',
          text: 'The run has no ending. A rule stops when its page goes away, so an action that submits a form, follows a link or reloads the page ends the run unless only waits and a tab action come after it.',
        })
      : null,
  ]);
}

function rows(
  entry: ActivityEntry,
  open: boolean,
  onToggle: (key: string) => void,
): HTMLElement[] {
  const key = entryKey(entry);
  const row = h(
    'tr',
    {
      class: `activity-row${open ? ' is-open' : ''}`,
      attrs: {
        tabindex: '0',
        role: 'button',
        'aria-expanded': String(open),
        'data-run': key,
      },
    },
    [
      h('td', { class: 'muted nowrap' }, [
        h('span', {
          class: 'chevron',
          text: open ? '▾' : '▸',
          attrs: { 'aria-hidden': 'true' },
        }),
        formatDateTime(entry.at),
      ]),
      h('td', {}, [
        h('span', {
          class: `badge badge-${entry.outcome}`,
          text: OUTCOME_LABELS[entry.outcome],
        }),
      ]),
      h('td', { text: entry.ruleName }),
      h('td', { class: 'mono url', text: entry.url, title: entry.url }),
      h('td', { class: 'muted', text: summary(entry) }),
    ],
  );

  row.addEventListener('click', () => {
    onToggle(key);
  });
  row.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onToggle(key);
    }
  });

  return open
    ? [
        row,
        h('tr', { class: 'activity-steps' }, [
          h('td', { attrs: { colspan: String(COLUMNS.length) } }, [
            steps(entry),
          ]),
        ]),
      ]
    : [row];
}

export function renderActivity(
  entries: ActivityEntry[],
  expanded: ReadonlySet<string>,
  callbacks: ActivityCallbacks,
): HTMLElement {
  if (entries.length === 0) {
    return h('div', { class: 'panel empty' }, [
      'Nothing yet. Every time a rule runs, it is recorded here.',
    ]);
  }

  return h('div', { class: 'panel' }, [
    h('div', { class: 'panel-head' }, [
      h('span', {
        class: 'muted',
        text: `${entries.length} most recent, newest first. Select a run to see its steps.`,
      }),
      h('span', { class: 'spacer' }),
      button('Clear', callbacks.onClear),
    ]),
    h('table', { class: 'activity' }, [
      h('thead', {}, [
        h(
          'tr',
          {},
          COLUMNS.map((text) => h('th', { text })),
        ),
      ]),
      h(
        'tbody',
        {},
        entries.flatMap((entry) =>
          rows(entry, expanded.has(entryKey(entry)), callbacks.onToggle),
        ),
      ),
    ]),
  ]);
}
