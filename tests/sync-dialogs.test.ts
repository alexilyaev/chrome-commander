import { describe, expect, test } from 'bun:test';
import { chooseMode, resolveConflict } from '../src/ui/options/sync-dialogs';
import { registerDom } from './lib/dom';
import { makeRule } from './lib/fakes';

registerDom();

function openDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog');

  if (!(dialog instanceof HTMLDialogElement)) {
    throw new Error('No dialog is open');
  }

  return dialog;
}

function click(label: string): void {
  const target = [...openDialog().querySelectorAll('button')].find(
    (button) => button.textContent === label,
  );

  if (!target) {
    throw new Error(`No “${label}” button`);
  }

  target.click();
}

describe('sync dialogs', () => {
  test('a conflict shows both versions and marks the rows that differ', async () => {
    const local = makeRule({ id: 'a', name: 'Here' });
    const remote = makeRule({ id: 'a', name: 'There' });
    const answer = resolveConflict({ id: 'a', local, remote }, 1, 2);
    const different = [
      ...openDialog().querySelectorAll('tr.is-different th'),
    ].map((cell) => cell.textContent);

    expect(openDialog().querySelector('h2')?.textContent).toBe(
      'Conflict 1 of 2: “Here”',
    );
    expect(different).toEqual(['Name']);

    click('Keep the file’s version');

    expect(await answer).toBe('remote');
    expect(document.querySelector('dialog')).toBeNull();
  });

  test('a side that deleted the rule offers to delete it', async () => {
    const remote = makeRule({ id: 'a', name: 'There' });
    const answer = resolveConflict({ id: 'a', local: null, remote }, 1, 1);

    click('Delete it, like this profile');

    expect(await answer).toBe('local');
  });

  test('cancelling the merge question answers null', async () => {
    const answer = chooseMode('rules.json', 3, 2);

    click('Cancel');

    expect(await answer).toBeNull();
  });
});
