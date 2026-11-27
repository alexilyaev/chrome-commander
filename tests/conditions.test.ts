import { beforeEach, describe, expect, test } from 'bun:test';
import { parse } from 'valibot';
import {
  evaluateCondition,
  evaluateConditions,
} from '../src/content/conditions';
import { CONDITION_SCHEMA, type Condition } from '../src/shared/rule-schema';
import { registerDom, setBody } from './lib/dom';

registerDom();

function condition(input: unknown): Condition {
  return parse(CONDITION_SCHEMA, input);
}

beforeEach(() => {
  setBody(`
    <main>
      <h1>Sign-in   complete</h1>
      <p class="hint">You can CLOSE this tab now.</p>
      <div id="banner" data-state="open">Cookies</div>
    </main>
  `);
});

describe('selector', () => {
  test('is true when an element matches', () => {
    expect(
      evaluateCondition(
        condition({ kind: 'selector', selector: '#banner[data-state=open]' }),
        document,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        condition({ kind: 'selector', selector: '.missing' }),
        document,
      ),
    ).toBe(false);
  });

  test('an invalid selector is false, not an error', () => {
    expect(
      evaluateCondition(
        condition({ kind: 'selector', selector: 'div[' }),
        document,
      ),
    ).toBe(false);
  });
});

describe('text', () => {
  test('ignores case and runs of whitespace', () => {
    expect(
      evaluateCondition(
        condition({ kind: 'text', text: 'you can close this tab' }),
        document,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        condition({ kind: 'text', text: 'sign-in complete' }),
        document,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        condition({ kind: 'text', text: 'not here' }),
        document,
      ),
    ).toBe(false);
  });

  test('can be limited to a selector', () => {
    expect(
      evaluateCondition(
        condition({ kind: 'text', text: 'close', selector: '.hint' }),
        document,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        condition({ kind: 'text', text: 'close', selector: 'h1' }),
        document,
      ),
    ).toBe(false);
    expect(
      evaluateCondition(
        condition({ kind: 'text', text: 'close', selector: '.missing' }),
        document,
      ),
    ).toBe(false);
  });
});

describe('html', () => {
  test('tests a regular expression against the markup', () => {
    expect(
      evaluateCondition(
        condition({ kind: 'html', pattern: 'data-state="(open|shown)"' }),
        document,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        condition({ kind: 'html', pattern: 'data-state="closed"' }),
        document,
      ),
    ).toBe(false);
  });

  test('honours flags and scope', () => {
    expect(
      evaluateCondition(
        condition({ kind: 'html', pattern: 'COOKIES', flags: '' }),
        document,
      ),
    ).toBe(false);
    expect(
      evaluateCondition(
        condition({ kind: 'html', pattern: 'COOKIES', flags: 'i' }),
        document,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        condition({ kind: 'html', pattern: 'Cookies', selector: 'h1' }),
        document,
      ),
    ).toBe(false);
  });
});

describe('combining', () => {
  test('negate inverts a condition', () => {
    expect(
      evaluateCondition(
        condition({ kind: 'selector', selector: '.missing', negate: true }),
        document,
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        condition({ kind: 'text', text: 'cookies', negate: true }),
        document,
      ),
    ).toBe(false);
  });

  test('every condition must hold, and none means true', () => {
    const present = condition({ kind: 'selector', selector: '#banner' });
    const absent = condition({ kind: 'selector', selector: '.missing' });

    expect(evaluateConditions([present, present], document)).toBe(true);
    expect(evaluateConditions([present, absent], document)).toBe(false);
    expect(evaluateConditions([], document)).toBe(true);
  });

  test('OR starts a new group, and one true group is enough', () => {
    const present = condition({ kind: 'selector', selector: '#banner' });
    const absent = condition({ kind: 'selector', selector: '.missing' });
    const or = (base: Condition): Condition => ({ ...base, join: 'or' });

    // absent OR present
    expect(evaluateConditions([absent, or(present)], document)).toBe(true);
    // absent OR absent
    expect(evaluateConditions([absent, or(absent)], document)).toBe(false);
    // (present AND absent) OR (present AND present)
    expect(
      evaluateConditions([present, absent, or(present), present], document),
    ).toBe(true);
    // (present AND absent) OR absent: AND binds first, so this is false
    expect(evaluateConditions([present, absent, or(absent)], document)).toBe(
      false,
    );
    // present OR (absent AND absent)
    expect(evaluateConditions([present, or(absent), absent], document)).toBe(
      true,
    );
  });
});
