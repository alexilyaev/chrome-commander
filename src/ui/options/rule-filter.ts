import { describeRule, ruleTitle } from '../../shared/describe';
import type { Rule } from '../../shared/rule-schema';

/** The list gets a filter box once it is long enough to need one. */
export const FILTER_FROM_RULES = 6;

/**
 * Whether a rule matches what was typed into the filter box: every word must
 * appear in its name, its URL patterns or its one-line description.
 */
export function matchesFilter(rule: Rule, query: string): boolean {
  const haystack =
    `${ruleTitle(rule)}\n${rule.urlPattern}\n${describeRule(rule)}`.toLowerCase();

  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}
