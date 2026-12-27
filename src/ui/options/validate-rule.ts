import { safeParse } from 'valibot';
import { describeAction } from '../../shared/describe';
import {
  type Action,
  type Condition,
  isTabAction,
  MAX_CLOSE_COUNTDOWN_SECONDS,
  MIN_CLOSE_COUNTDOWN_SECONDS,
  RULE_SCHEMA,
  type Rule,
} from '../../shared/rule-schema';
import {
  compileRegExp,
  invalidUrlPatterns,
  splitUrlPatterns,
} from '../../shared/url-pattern';

export function isValidSelector(selector: string, doc: Document): boolean {
  try {
    doc.createDocumentFragment().querySelector(selector);

    return true;
  } catch {
    return false;
  }
}

function selectorProblem(
  label: string,
  selector: string,
  doc: Document,
  required: boolean,
): string | null {
  if (selector.trim() === '') {
    return required ? `${label}: enter a CSS selector.` : null;
  }

  return isValidSelector(selector, doc)
    ? null
    : `${label}: "${selector}" is not a valid CSS selector.`;
}

function conditionProblems(
  condition: Condition,
  label: string,
  doc: Document,
): (string | null)[] {
  switch (condition.kind) {
    case 'selector':
      return [selectorProblem(label, condition.selector, doc, true)];
    case 'text':
      return [
        condition.text.trim() === ''
          ? `${label}: enter the text to find.`
          : null,
        selectorProblem(label, condition.selector, doc, false),
      ];
    case 'html': {
      const empty = condition.pattern === '';
      const invalid =
        !empty && compileRegExp(condition.pattern, condition.flags) === null;

      return [
        empty ? `${label}: enter a regular expression.` : null,
        invalid ? `${label}: the regular expression is not valid.` : null,
        selectorProblem(label, condition.selector, doc, false),
      ];
    }
  }
}

function actionProblems(
  action: Action,
  label: string,
  doc: Document,
): (string | null)[] {
  switch (action.kind) {
    case 'click':
    case 'remove':
    case 'fill':
      return [selectorProblem(label, action.selector, doc, true)];
    case 'navigate':
      return [
        /^https?:\/\//i.test(action.url) && URL.canParse(action.url)
          ? null
          : `${label}: enter a full http(s) URL.`,
      ];
    case 'close-tab':
      return action.showCountdown &&
        (!Number.isInteger(action.countdownSeconds) ||
          action.countdownSeconds < MIN_CLOSE_COUNTDOWN_SECONDS ||
          action.countdownSeconds > MAX_CLOSE_COUNTDOWN_SECONDS)
        ? [
            `${label}: enter a countdown between ${MIN_CLOSE_COUNTDOWN_SECONDS} and ${MAX_CLOSE_COUNTDOWN_SECONDS} seconds.`,
          ]
        : [];
    case 'wait':
    case 'reload':
      return [];
  }
}

/** Problems that stop a rule from being saved, in the order the form shows its fields. */
export function validateRule(rule: Rule, doc: Document): string[] {
  const problems: (string | null)[] = [];

  if (splitUrlPatterns(rule.urlPattern).length === 0) {
    problems.push('Enter a URL pattern.');
  }

  for (const pattern of invalidUrlPatterns(rule.urlPattern)) {
    problems.push(
      `URL pattern "${pattern}" is not a valid regular expression.`,
    );
  }

  for (const [index, condition] of rule.conditions.entries()) {
    problems.push(
      ...conditionProblems(condition, `Condition ${index + 1}`, doc),
    );
  }

  if (rule.actions.length === 0) {
    problems.push('Add at least one action.');
  }

  for (const [index, action] of rule.actions.entries()) {
    problems.push(...actionProblems(action, `Action ${index + 1}`, doc));

    if (isTabAction(action) && index < rule.actions.length - 1) {
      problems.push(
        `Action ${index + 1}: "${describeAction(action)}" leaves the page, so it must be the last action.`,
      );
    }
  }

  const found = problems.filter((problem) => problem !== null);

  if (found.length > 0) {
    return found;
  }

  // Anything the checks above missed still may not reach storage.
  const parsed = safeParse(RULE_SCHEMA, rule);

  return parsed.success ? [] : parsed.issues.map((issue) => issue.message);
}
