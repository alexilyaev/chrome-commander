import { type Condition, conditionGroups } from '../shared/rule-schema';
import { compileRegExp } from '../shared/url-pattern';

const WHITESPACE_RUN = /\s+/g;

/** An invalid selector matches nothing instead of throwing. */
export function queryAll(doc: Document, selector: string): Element[] {
  try {
    return [...doc.querySelectorAll(selector)];
  } catch {
    return [];
  }
}

/** `fallback` is null while the document is still being parsed. */
function scopeOf(
  doc: Document,
  selector: string,
  fallback: Element | null,
): Element[] {
  if (selector.trim() === '') {
    return fallback ? [fallback] : [];
  }

  return queryAll(doc, selector);
}

function visibleText(element: Element): string {
  // `innerText` skips scripts, styles, and hidden content.
  const text =
    element instanceof HTMLElement ? element.innerText : element.textContent;

  return (text ?? '').replace(WHITESPACE_RUN, ' ').toLowerCase();
}

function test(condition: Condition, doc: Document): boolean {
  switch (condition.kind) {
    case 'selector':
      return queryAll(doc, condition.selector).length > 0;
    case 'text': {
      const needle = condition.text.replace(WHITESPACE_RUN, ' ').toLowerCase();
      const scope = scopeOf(doc, condition.selector, doc.body);

      return scope.some((element) => visibleText(element).includes(needle));
    }
    case 'html': {
      const pattern = compileRegExp(condition.pattern, condition.flags);
      const scope = scopeOf(doc, condition.selector, doc.documentElement);

      return (
        pattern !== null &&
        scope.some((element) => pattern.test(element.outerHTML))
      );
    }
  }
}

export function evaluateCondition(
  condition: Condition,
  doc: Document,
): boolean {
  return test(condition, doc) !== condition.negate;
}

export function evaluateConditions(
  conditions: Condition[],
  doc: Document,
): boolean {
  return conditionGroups(conditions).some((group) =>
    group.every((condition) => evaluateCondition(condition, doc)),
  );
}
