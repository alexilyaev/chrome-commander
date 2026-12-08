import { createRuleId } from '../../shared/defaults';
import type { ParsedRules } from '../../shared/rule-schema';
import { readRulesFile } from '../../shared/rules-file';

export { serializeRules } from '../../shared/rules-file';

/**
 * Read an export file, or a bare array of rules. Imported rules get fresh
 * ids, so importing adds to the existing rules and never replaces one.
 */
export function deserializeRules(text: string): ParsedRules {
  const file = readRulesFile(text);

  if (file.kind !== 'rules') {
    return { rules: [], rejected: 0 };
  }

  return {
    rules: file.rules.map((rule) => ({ ...rule, id: createRuleId() })),
    rejected: file.rejected,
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
