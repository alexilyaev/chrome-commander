import type { FileSyncState } from '../../shared/file-sync';
import { button, type Child, h } from '../dom';
import { formatRelativeTime } from '../format';

/** Keep manual sync feedback visible even when the file or folder is unchanged. */
export const MIN_SYNCING_MS = 400;

export interface SyncPanelHandlers {
  onNewFile: () => void;
  onExistingFile: () => void;
  onAllow: () => void;
  onResolve: () => void;
  onRename: () => void;
  onSyncNow: () => void;
  onStop: () => void;
  onImport: () => void;
  onExport: () => void;
}

interface Action {
  label: string;
  title: string;
  run: () => void;
}

const TITLE_ID = 'sync-panel-title';
const MENU_ID = 'sync-panel-menu';

const PERMISSION_HINT =
  'In Chrome’s prompt, choose “Allow on every visit” and it stops asking.';

/** A sync the user asked for with Sync now. */
export interface ManualSync {
  busy: boolean;
  /** When the last one started, or 0. */
  checkedAt: number;
}

const IDLE: ManualSync = { busy: false, checkedAt: 0 };

function statusLine(
  state: FileSyncState,
  now: number,
  manual: ManualSync,
): string {
  if (state.status !== 'ok') {
    return state.detail;
  }

  const lastChange =
    state.lastSyncAt === 0
      ? ''
      : ` Last change synced ${formatRelativeTime(state.lastSyncAt, now)}.`;
  // A check that synced something already shows as the last change.
  const checked =
    manual.checkedAt > state.lastSyncAt
      ? ` Checked the file ${formatRelativeTime(manual.checkedAt, now)}.`
      : '';

  return `Up to date.${checked}${lastChange}`;
}

function syncNow(
  handlers: SyncPanelHandlers,
  title: string,
  manual: ManualSync,
): Action {
  return {
    label: manual.busy ? 'Syncing…' : 'Sync now',
    title,
    run: handlers.onSyncNow,
  };
}

/**
 * The one button a state shows. It is the primary one when the sync is stuck
 * and pressing it is how it gets going again.
 */
function mainAction(
  state: FileSyncState,
  handlers: SyncPanelHandlers,
  manual: ManualSync,
): Action & { primary: boolean } {
  switch (state.status) {
    case 'needs-permission':
      return {
        label: 'Allow access',
        title: 'Let Chrome Commander use the file again',
        run: handlers.onAllow,
        primary: true,
      };
    case 'conflict':
      return {
        label: 'Resolve…',
        title: 'Pick the version to keep of each rule changed on both sides',
        run: handlers.onResolve,
        primary: true,
      };
    case 'missing':
      return {
        label: 'Choose file…',
        title: 'Point to the file where it is now, or to another one',
        run: handlers.onExistingFile,
        primary: true,
      };
    case 'invalid':
    case 'error':
      return {
        ...syncNow(handlers, 'Try the sync again', manual),
        primary: true,
      };
    case 'ok':
      return {
        ...syncNow(
          handlers,
          'Rules sync on their own; this checks the file right away',
          manual,
        ),
        primary: false,
      };
  }
}

/** What is needed less often than the main action, kept under More. */
function moreActions(
  state: FileSyncState,
  handlers: SyncPanelHandlers,
  manual: ManualSync,
): Action[] {
  // Where another button is the main one and a sync by hand can still help:
  // the file may have been put back, or edited to agree.
  const retry = state.status === 'conflict' || state.status === 'missing';

  return [
    ...(retry ? [syncNow(handlers, 'Check the file again', manual)] : []),
    ...(state.status === 'missing'
      ? []
      : [
          {
            label: 'Rename…',
            title: 'Give the file a new name',
            run: handlers.onRename,
          },
        ]),
    {
      label: 'Stop syncing',
      title: 'Stop syncing; the file is left as it is',
      run: handlers.onStop,
    },
  ];
}

function moreMenu(actions: Action[]): Child[] {
  return [
    h('button', {
      class: 'button button-quiet sync-panel-more',
      text: 'More',
      attrs: {
        type: 'button',
        popovertarget: MENU_ID,
        'aria-label': 'More file sync actions',
      },
    }),
    h(
      'div',
      { class: 'menu', attrs: { id: MENU_ID, popover: 'auto' } },
      actions.map((action) =>
        button(action.label, action.run, {
          class: 'button button-quiet menu-item',
          title: action.title,
          attrs: { popovertarget: MENU_ID, popovertargetaction: 'hide' },
        }),
      ),
    ),
  ];
}

function linkedBody(
  state: FileSyncState,
  handlers: SyncPanelHandlers,
  now: number,
  manual: ManualSync,
): Child[] {
  const main = mainAction(state, handlers, manual);

  return [
    h('div', { class: 'sync-panel-file' }, [
      h('span', { class: 'sync-panel-dot', attrs: { 'aria-hidden': 'true' } }),
      h('span', {
        class: 'muted',
        text: state.status === 'ok' ? 'Synced with ' : 'Not syncing with ',
      }),
      h('strong', {
        class: 'truncate',
        text: state.fileName,
        title: state.fileName,
      }),
    ]),
    h('div', { class: 'sync-panel-status', attrs: { role: 'status' } }, [
      h('p', { text: statusLine(state, now, manual) }),
      state.status === 'needs-permission'
        ? h('p', { class: 'sync-panel-hint', text: PERMISSION_HINT })
        : null,
    ]),
    h('div', { class: 'sync-panel-actions' }, [
      button(main.label, main.run, {
        class: `button${main.primary ? ' button-primary' : ''}`,
        title: main.title,
        // Not `disabled`, which would drop the focus while it syncs.
        attrs: manual.busy ? { 'aria-disabled': 'true' } : {},
      }),
      ...moreMenu(moreActions(state, handlers, manual)),
    ]),
  ];
}

function unlinkedBody(handlers: SyncPanelHandlers): Child[] {
  return [
    h('p', {
      class: 'muted',
      text: 'Keep the rules in a file that stays in sync both ways. Chrome profiles linked to the same file share their rules.',
    }),
    h('div', { class: 'sync-panel-actions' }, [
      button('New file…', handlers.onNewFile, {
        title: 'Choose a folder, then a name for a new rules file',
      }),
      button('Existing file…', handlers.onExistingFile, {
        title: 'Sync with a rules file you already have',
      }),
    ]),
  ];
}

/**
 * Everything under the rule list that moves rules to or from a file: the
 * synced file with its state, and the one-time copies.
 */
export function renderSyncPanel(
  state: FileSyncState,
  handlers: SyncPanelHandlers,
  now: number,
  manual: ManualSync = IDLE,
): HTMLElement {
  return h(
    'section',
    {
      class: `sync-panel ${state.linked ? `is-${state.status}` : 'is-unlinked'}`,
      attrs: { 'aria-labelledby': TITLE_ID },
    },
    [
      h('h3', {
        class: 'sync-panel-title',
        text: 'Rules file',
        attrs: { id: TITLE_ID },
      }),
      ...(state.linked
        ? linkedBody(state, handlers, now, manual)
        : unlinkedBody(handlers)),
      h('div', { class: 'sync-panel-copy' }, [
        h('p', {
          class: 'muted',
          text: 'Or copy rules once, without syncing:',
        }),
        h('div', { class: 'sync-panel-copy-actions' }, [
          button('Import from file…', handlers.onImport, {
            title: 'Add the rules in a JSON file to these',
          }),
          button('Export', handlers.onExport, {
            title: 'Save all rules to a JSON file in Downloads',
          }),
        ]),
      ]),
    ],
  );
}
