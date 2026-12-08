export const DEFAULT_SYNC_FILE_NAME = 'chrome-commander-rules.json';

const MAX_LENGTH = 255;
const FORBIDDEN = /[/\\:]/u;

/** Characters 0 to 31: not allowed in file names on Windows, odd everywhere. */
function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) < 32) {
      return true;
    }
  }

  return false;
}

export type FileNameCheck =
  { ok: true; name: string } | { ok: false; error: string };

/** A file name the user typed, with `.json` added when it has no extension of that kind. */
export function normalizeFileName(input: string): FileNameCheck {
  const trimmed = input.trim();

  if (trimmed === '') {
    return { ok: false, error: 'Enter a name for the file.' };
  }

  if (FORBIDDEN.test(trimmed) || hasControlCharacter(trimmed)) {
    return { ok: false, error: 'A file name can’t contain /, \\ or :.' };
  }

  const name = trimmed.toLowerCase().endsWith('.json')
    ? trimmed
    : `${trimmed}.json`;

  if (name === '.json') {
    return { ok: false, error: 'Enter a name for the file.' };
  }

  if (name.length > MAX_LENGTH) {
    return { ok: false, error: 'That name is too long.' };
  }

  return { ok: true, name };
}
