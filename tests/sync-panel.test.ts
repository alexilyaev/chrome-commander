import { describe, expect, test } from 'bun:test';
import type { FileSyncState } from '../src/shared/file-sync';
import {
  type ManualSync,
  renderSyncPanel,
  type SyncPanelHandlers,
} from '../src/ui/options/sync-panel';
import { registerDom } from './lib/dom';

registerDom();

const HANDLER_NAMES = [
  'onNewFile',
  'onExistingFile',
  'onAllow',
  'onResolve',
  'onRename',
  'onSyncNow',
  'onStop',
  'onImport',
  'onExport',
] as const;

function panel(
  state: Partial<FileSyncState>,
  manual?: ManualSync,
): {
  root: HTMLElement;
  calls: string[];
} {
  const calls: string[] = [];
  const handler = (name: string) => () => {
    calls.push(name);
  };
  const handlers: SyncPanelHandlers = {
    onNewFile: handler('onNewFile'),
    onExistingFile: handler('onExistingFile'),
    onAllow: handler('onAllow'),
    onResolve: handler('onResolve'),
    onRename: handler('onRename'),
    onSyncNow: handler('onSyncNow'),
    onStop: handler('onStop'),
    onImport: handler('onImport'),
    onExport: handler('onExport'),
  };
  const root = renderSyncPanel(
    {
      linked: true,
      fileName: 'rules.json',
      status: 'ok',
      detail: '',
      lastSyncAt: 0,
      ...state,
    },
    handlers,
    10 * 60_000,
    manual,
  );

  return { root, calls };
}

function labels(root: HTMLElement, selector: string): string[] {
  return [...root.querySelectorAll(selector)].map(
    (element) => element.textContent,
  );
}

/** The buttons in view, then the ones under More. */
function actions(root: HTMLElement): { shown: string[]; more: string[] } {
  return {
    shown: labels(root, '.sync-panel-actions > button'),
    more: labels(root, '.menu button'),
  };
}

function click(root: HTMLElement, label: string): void {
  const target = [...root.querySelectorAll('button')].find(
    (button) => button.textContent === label,
  );

  if (!target) {
    throw new Error(`No “${label}” button`);
  }

  target.click();
}

describe('sync panel', () => {
  test('unlinked: offers the two ways to link, and the one-time copies', () => {
    const { root, calls } = panel({ linked: false, fileName: '' });

    expect(labels(root, 'h3')).toEqual(['Rules file']);
    expect(labels(root, 'button')).toEqual([
      'New file…',
      'Existing file…',
      'Import from file…',
      'Export',
    ]);
    expect(root.querySelector('[role="status"]')).toBeNull();

    for (const label of labels(root, 'button')) {
      click(root, label);
    }

    expect(calls).toEqual([
      'onNewFile',
      'onExistingFile',
      'onImport',
      'onExport',
    ]);
  });

  test('in sync: names the file, with Sync now as a plain button', () => {
    const { root, calls } = panel({ lastSyncAt: 8 * 60_000 });

    expect(root.querySelector('.sync-panel-file')?.textContent).toBe(
      'Synced with rules.json',
    );
    expect(root.querySelector('[role="status"]')?.textContent).toBe(
      'Up to date. Last change synced 2 min ago.',
    );
    expect(actions(root)).toEqual({
      shown: ['Sync now', 'More'],
      more: ['Rename…', 'Stop syncing'],
    });
    expect(root.querySelector('.button-primary')).toBeNull();

    click(root, 'Sync now');
    click(root, 'Rename…');
    click(root, 'Stop syncing');
    expect(calls).toEqual(['onSyncNow', 'onRename', 'onStop']);
  });

  test.each([
    {
      status: 'needs-permission',
      main: 'Allow access',
      handler: 'onAllow',
      more: ['Rename…', 'Stop syncing'],
    },
    {
      status: 'conflict',
      main: 'Resolve…',
      handler: 'onResolve',
      more: ['Sync now', 'Rename…', 'Stop syncing'],
    },
    {
      status: 'missing',
      main: 'Choose file…',
      handler: 'onExistingFile',
      more: ['Sync now', 'Stop syncing'],
    },
    {
      status: 'invalid',
      main: 'Sync now',
      handler: 'onSyncNow',
      more: ['Rename…', 'Stop syncing'],
    },
    {
      status: 'error',
      main: 'Sync now',
      handler: 'onSyncNow',
      more: ['Rename…', 'Stop syncing'],
    },
  ] as const)(
    '$status: one primary button, $main',
    ({ status, main, handler, more }) => {
      const { root, calls } = panel({ status, detail: 'What went wrong.' });

      expect(root.querySelector('.sync-panel-file')?.textContent).toBe(
        'Not syncing with rules.json',
      );
      expect(actions(root)).toEqual({ shown: [main, 'More'], more: [...more] });
      expect(labels(root, '.button-primary')).toEqual([main]);
      expect(root.querySelector('[role="status"]')?.textContent).toStartWith(
        'What went wrong.',
      );

      click(root, main);
      expect(calls).toEqual([handler]);
    },
  );

  test('only a lapsed permission explains Chrome’s prompt', () => {
    const hint = (status: FileSyncState['status']): string | undefined =>
      panel({ status }).root.querySelector('.sync-panel-hint')?.textContent;

    expect(hint('needs-permission')).toContain('Allow on every visit');
    expect(hint('conflict')).toBeUndefined();
    expect(hint('ok')).toBeUndefined();
  });

  test('More opens the menu it names, and each item closes it', () => {
    const { root } = panel({});
    const menu = root.querySelector('.menu');
    const more = root.querySelector('.sync-panel-more');
    const id = menu?.id ?? '';

    expect(id).not.toBe('');
    expect(menu?.getAttribute('popover')).toBe('auto');
    expect(more?.getAttribute('popovertarget')).toBe(id);

    for (const item of root.querySelectorAll('.menu button')) {
      expect(item.getAttribute('popovertarget')).toBe(id);
      expect(item.getAttribute('popovertargetaction')).toBe('hide');
    }
  });

  test('every handler has a button in some state', () => {
    const reached = new Set<string>();

    for (const state of [
      { linked: false },
      { status: 'ok' },
      { status: 'needs-permission' },
      { status: 'conflict' },
    ] as const) {
      const { root, calls } = panel(state);

      for (const item of root.querySelectorAll('button')) {
        item.click();
      }

      for (const call of calls) {
        reached.add(call);
      }
    }

    expect([...reached].toSorted()).toEqual([...HANDLER_NAMES].toSorted());
  });

  test('Sync now reads Syncing… while it runs, and keeps its focus', () => {
    const { root } = panel({}, { busy: true, checkedAt: 0 });
    const main = root.querySelector('.sync-panel-actions > button');

    expect(main?.textContent).toBe('Syncing…');
    expect(main?.getAttribute('aria-disabled')).toBe('true');
    expect(main?.hasAttribute('disabled')).toBe(false);
  });

  test('after Sync now, the status says when the file was checked', () => {
    const status = (state: Partial<FileSyncState>, checkedAt: number) =>
      panel(state, { busy: false, checkedAt }).root.querySelector(
        '[role="status"]',
      )?.textContent;

    expect(status({ lastSyncAt: 0 }, 10 * 60_000 - 5_000)).toBe(
      'Up to date. Checked the file just now.',
    );
    expect(status({ lastSyncAt: 60_000 }, 10 * 60_000 - 5_000)).toBe(
      'Up to date. Checked the file just now. Last change synced 9 min ago.',
    );
    // The check synced a change itself: that is the news.
    expect(
      status({ lastSyncAt: 10 * 60_000 - 4_000 }, 10 * 60_000 - 5_000),
    ).toBe('Up to date. Last change synced just now.');
  });
});
