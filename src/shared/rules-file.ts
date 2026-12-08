import { parseRules, type Rule } from './rule-schema';

const RULES_FILE_VERSION = 1;

/** The export file and the sync file share this format. */
export function serializeRules(rules: Rule[]): string {
  return `${JSON.stringify({ version: RULES_FILE_VERSION, rules }, null, 2)}\n`;
}

export type RulesFile =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'rules'; rules: Rule[]; rejected: number };

/**
 * Read a rules file, or a bare array of rules, keeping each rule's id. A file
 * with nothing in it but white space is empty; one that is not JSON, or holds
 * no list of rules, is invalid.
 */
export function readRulesFile(text: string): RulesFile {
  if (text.trim() === '') {
    return { kind: 'empty' };
  }

  let raw: unknown;

  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: 'invalid' };
  }

  let list = raw;

  if (typeof raw === 'object' && raw !== null && 'rules' in raw) {
    // A newer version may have written rules this one would only half read.
    if (
      'version' in raw &&
      (typeof raw.version !== 'number' || raw.version > RULES_FILE_VERSION)
    ) {
      return { kind: 'invalid' };
    }

    list = raw.rules;
  }

  if (!Array.isArray(list)) {
    return { kind: 'invalid' };
  }

  return { kind: 'rules', ...parseRules(list) };
}
