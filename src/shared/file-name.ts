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

export function fileNameKey(name: string): string {
  return name.normalize().toLowerCase();
}

export function slugify(title: string): string {
  const words = title
    .normalize('NFKD')
    .toLowerCase()
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize()
    .replace(/['’]/g, '')
    .match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu);
  const slug = words?.join('-') || 'script';

  // Device names are reserved on Windows even with an extension.
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(slug)
    ? `${slug}-script`
    : slug;
}

export function scriptFileName(
  title: string,
  taken: ReadonlySet<string>,
): string {
  // Leave room for the extension and numeric suffix without splitting UTF-8.
  const bytes = new TextEncoder().encode(slugify(title));
  const stem = new TextDecoder()
    .decode(bytes.subarray(0, MAX_LENGTH - 15))
    .replace(/[-\uFFFD]+$/u, '');
  let name = `${stem}.ts`;

  for (let i = 2; taken.has(fileNameKey(name)); i++) {
    name = `${stem}-${i}.ts`;
  }

  return name;
}

export function isScriptName(name: string): boolean {
  return /^.+\.ts$/.test(name) && !/\.d\.ts$/i.test(name);
}

export function normalizeScriptName(input: string): FileNameCheck {
  const trimmed = input.trim();
  const name = trimmed.includes('.')
    ? trimmed.replace(/\.ts$/i, (ext) => ext.toLowerCase())
    : `${trimmed}.ts`;

  if (FORBIDDEN.test(name) || hasControlCharacter(name)) {
    return { ok: false, error: 'Enter a file name without a folder path.' };
  }
  if (!isScriptName(name)) {
    return { ok: false, error: 'Enter a script name ending in .ts.' };
  }
  if (new TextEncoder().encode(name).length > MAX_LENGTH) {
    return { ok: false, error: 'That name is too long.' };
  }

  return { ok: true, name };
}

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
