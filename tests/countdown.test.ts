import { afterEach, describe, expect, test } from 'bun:test';
import { evaluateConditions } from '../src/content/conditions';
import {
  COUNTDOWN_TAG,
  createCloseCountdown,
  formatCountdown,
} from '../src/content/countdown';
import { registerDom, setBody } from './lib/dom';
import { createFakeClock } from './lib/fakes';

registerDom();

function countdownHost(): HTMLElement | null {
  return document.querySelector(COUNTDOWN_TAG);
}

function countdownText(): string | null {
  return (
    countdownHost()?.shadowRoot?.querySelector('.label')?.textContent ?? null
  );
}

afterEach(() => {
  countdownHost()?.remove();
});

describe('formatCountdown', () => {
  test('rounds remaining time up to whole seconds', () => {
    expect(formatCountdown(5000)).toBe('Closing tab in 5s');
    expect(formatCountdown(1500)).toBe('Closing tab in 2s');
    expect(formatCountdown(1001)).toBe('Closing tab in 2s');
    expect(formatCountdown(1000)).toBe('Closing tab in 1s');
    expect(formatCountdown(1)).toBe('Closing tab in 1s');
    expect(formatCountdown(0)).toBe('Closing tab…');
    expect(formatCountdown(-50)).toBe('Closing tab…');
  });
});

describe('createCloseCountdown', () => {
  test('mounts in a shadow root and ticks down on exact second boundaries', async () => {
    setBody('<p>Sign-in finished</p>');
    const clock = createFakeClock();
    const countdown = createCloseCountdown({
      doc: document,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    countdown.start('rule-1', 2500, 'rule-1');
    expect(countdownText()).toBe('Closing tab in 3s');

    await clock.advance(499);
    expect(countdownText()).toBe('Closing tab in 3s');

    await clock.advance(1);
    expect(countdownText()).toBe('Closing tab in 2s');

    await clock.advance(1000);
    expect(countdownText()).toBe('Closing tab in 1s');

    await clock.advance(1000);
    expect(countdownText()).toBe('Closing tab…');

    countdown.stop('rule-1');
    expect(countdownHost()).toBeNull();
  });

  test('does not pollute page text or match page conditions', () => {
    setBody('<p>Hello world</p>');
    const clock = createFakeClock();
    const countdown = createCloseCountdown({
      doc: document,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    countdown.start('rule-1', 5000, 'rule-1');

    expect(document.body.innerText).not.toContain('Closing tab');
    expect(
      evaluateConditions(
        [
          {
            kind: 'text',
            text: 'closing tab',
            selector: '',
            negate: false,
            join: 'and',
          },
        ],
        document,
      ),
    ).toBe(false);

    countdown.clear();
  });

  test('shows the soonest countdown and falls back when it stops', () => {
    const clock = createFakeClock();
    const countdown = createCloseCountdown({
      doc: document,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    countdown.start('slow', 5000, 'rule-slow');
    expect(countdownText()).toBe('Closing tab in 5s');

    countdown.start('fast', 2000, 'rule-fast');
    expect(countdownText()).toBe('Closing tab in 2s');

    countdown.stop('fast');
    expect(countdownText()).toBe('Closing tab in 5s');

    countdown.prune(new Set(['other-rule']));
    expect(countdownHost()).toBeNull();
  });

  test('ignores a new countdown whose deadline has already passed', () => {
    const clock = createFakeClock();
    const countdown = createCloseCountdown({
      doc: document,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    countdown.start('expired', 0, 'rule-1');
    expect(countdownHost()).toBeNull();
  });
});
