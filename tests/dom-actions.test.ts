import { beforeEach, describe, expect, test } from 'bun:test';
import { describeElement, runDomAction } from '../src/content/dom-actions';
import { registerDom, setBody } from './lib/dom';

registerDom();

const noSleep = async (): Promise<void> => {};

beforeEach(() => {
  setBody(`
    <button id="accept">Accept</button>
    <input name="q" />
    <div class="ad">one</div><div class="ad">two</div>
  `);
});

describe('click', () => {
  test('clicks the first matching element', async () => {
    let clicks = 0;

    document.querySelector('#accept')?.addEventListener('click', () => {
      clicks += 1;
    });

    expect(
      await runDomAction(
        { kind: 'click', selector: '#accept' },
        document,
        noSleep,
      ),
    ).toEqual({ ok: true, error: '', note: '<button#accept> "Accept"' });
    expect(clicks).toBe(1);
  });

  test('fails when nothing matches', async () => {
    const result = await runDomAction(
      { kind: 'click', selector: '#nope' },
      document,
      noSleep,
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain('#nope');
  });
});

describe('remove', () => {
  test('removes every match', async () => {
    expect(
      (
        await runDomAction(
          { kind: 'remove', selector: '.ad' },
          document,
          noSleep,
        )
      ).ok,
    ).toBe(true);
    expect(document.querySelectorAll('.ad')).toHaveLength(0);
  });
});

describe('fill', () => {
  test('sets the value and announces it', async () => {
    const input = document.querySelector('input');
    const events: string[] = [];

    input?.addEventListener('input', () => events.push('input'));
    input?.addEventListener('change', () => events.push('change'));

    expect(
      (
        await runDomAction(
          { kind: 'fill', selector: 'input[name=q]', value: 'hello' },
          document,
          noSleep,
        )
      ).ok,
    ).toBe(true);
    expect(input?.value).toBe('hello');
    expect(events).toEqual(['input', 'change']);
  });

  test('fails on an element that takes no value', async () => {
    expect(
      (
        await runDomAction(
          { kind: 'fill', selector: '#accept', value: 'x' },
          document,
          noSleep,
        )
      ).ok,
    ).toBe(false);
  });
});

describe('wait', () => {
  test('sleeps for the given time', async () => {
    const slept: number[] = [];

    await runDomAction({ kind: 'wait', ms: 750 }, document, async (ms) => {
      slept.push(ms);
    });

    expect(slept).toEqual([750]);
  });
});

describe('describeElement', () => {
  test('names the tag, the id and a short version of the text', () => {
    setBody(`<a id="go">  Continue
      to   the next step of the sign-in process, please </a><input name="q">`);

    const [link, input] = [...document.body.children];

    expect(link && describeElement(link)).toBe(
      '<a#go> "Continue to the next step of the sign-in…"',
    );
    expect(input && describeElement(input)).toBe('<input>');
  });
});
