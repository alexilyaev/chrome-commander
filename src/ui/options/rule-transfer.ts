import { createRuleId } from '../../shared/defaults';
import {
  type ParsedRules,
  parseRules,
  type Rule,
} from '../../shared/rule-schema';

const EXPORT_FORMAT_VERSION = 1;

export function serializeRules(rules: Rule[]): string {
  return `${JSON.stringify({ version: EXPORT_FORMAT_VERSION, rules }, null, 2)}\n`;
}

/**
 * Read an export file, or a bare array of rules. Imported rules get fresh
 * ids, so importing adds to the existing rules and never replaces one.
 */
export function deserializeRules(text: string): ParsedRules {
  let raw: unknown;

  try {
    raw = JSON.parse(text);
  } catch {
    return { rules: [], rejected: 0 };
  }

  const list =
    typeof raw === 'object' && raw !== null && 'rules' in raw ? raw.rules : raw;
  const parsed = parseRules(list);

  return {
    rules: parsed.rules.map((rule) => ({ ...rule, id: createRuleId() })),
    rejected: parsed.rejected,
  };
}

export function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(
    new Blob([text], { type: 'application/json' }),
  );
  const link = document.createElement('a');

  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/** Ask for a file and resolve with its text, or null if none was chosen. */
export function pickTextFile(accept: string): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');

    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', () => {
      const file = input.files?.[0];

      resolve(file ? file.text() : null);
    });
    input.addEventListener('cancel', () => {
      resolve(null);
    });
    input.click();
  });
}
