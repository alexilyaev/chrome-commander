import type { DomAction } from '../shared/rule-schema';
import { queryAll } from './conditions';

/** `note` says what the action touched, for the run log. */
export interface DomActionResult {
  ok: boolean;
  error: string;
  note: string;
}

type Fillable = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const MAX_LABEL_LENGTH = 40;

function isFillable(element: Element): element is Fillable {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement
  );
}

function done(note = ''): DomActionResult {
  return { ok: true, error: '', note };
}

function failed(error: string): DomActionResult {
  return { ok: false, error, note: '' };
}

function noMatch(selector: string): DomActionResult {
  return failed(`No element matches ${selector}`);
}

/** Enough to tell which element a selector picked: `<button#save> "Save"`. */
export function describeElement(element: Element): string {
  const tag = `<${element.localName}${element.id === '' ? '' : `#${element.id}`}>`;
  const text = (element.textContent ?? '').replace(/\s+/g, ' ').trim();
  const label =
    text.length > MAX_LABEL_LENGTH
      ? `${text.slice(0, MAX_LABEL_LENGTH)}…`
      : text;

  return label === '' ? tag : `${tag} "${label}"`;
}

function click(doc: Document, selector: string): DomActionResult {
  const target = queryAll(doc, selector).find(
    (element) => element instanceof HTMLElement,
  );

  if (!(target instanceof HTMLElement)) {
    return noMatch(selector);
  }

  // Described first: the click may remove the element or change its text.
  const note = describeElement(target);

  target.click();

  return done(note);
}

function remove(doc: Document, selector: string): DomActionResult {
  const targets = queryAll(doc, selector);

  if (targets.length === 0) {
    return noMatch(selector);
  }

  for (const target of targets) {
    target.remove();
  }

  return done(
    targets.length === 1 ? '1 element' : `${targets.length} elements`,
  );
}

function fill(doc: Document, selector: string, value: string): DomActionResult {
  const target = queryAll(doc, selector).find(isFillable);

  if (!target) {
    return failed(`No input, textarea, or select matches ${selector}`);
  }

  target.focus();
  target.value = value;
  // Frameworks listen for these events, not for the property write.
  target.dispatchEvent(new Event('input', { bubbles: true }));
  target.dispatchEvent(new Event('change', { bubbles: true }));

  return done(
    `<${target.localName}${target.id === '' ? '' : `#${target.id}`}>`,
  );
}

export async function runDomAction(
  action: DomAction,
  doc: Document,
  sleep: (ms: number) => Promise<void>,
): Promise<DomActionResult> {
  switch (action.kind) {
    case 'click':
      return click(doc, action.selector);
    case 'remove':
      return remove(doc, action.selector);
    case 'fill':
      return fill(doc, action.selector, action.value);
    case 'wait':
      await sleep(action.ms);

      return done();
  }
}
