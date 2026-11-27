/**
 * URL patterns come in two forms:
 * - a glob, where `*` matches any run of characters and the whole URL must
 *   match, ignoring case (`https://*.example.com/login*`);
 * - a regular expression literal (`/^https:\/\/example\.com\/\d+$/i`).
 *
 * A rule's URL field holds one pattern per line and targets a page that
 * matches any of them.
 */

const REGEX_LITERAL = /^\/(.+)\/([a-z]*)$/s;
const REGEX_SPECIAL_CHARACTERS = /[.*+?^${}()|[\]\\]/g;
// `g` and `y` make `RegExp.prototype.test` stateful through `lastIndex`.
const STATEFUL_FLAGS = /[gy]/g;

const compiled = new Map<string, RegExp | null>();

export function escapeRegExp(text: string): string {
  return text.replace(REGEX_SPECIAL_CHARACTERS, '\\$&');
}

export function compileRegExp(source: string, flags: string): RegExp | null {
  try {
    return new RegExp(source, flags.replace(STATEFUL_FLAGS, ''));
  } catch {
    return null;
  }
}

function compile(pattern: string): RegExp | null {
  const trimmed = pattern.trim();

  if (trimmed === '') {
    return null;
  }

  const literal = REGEX_LITERAL.exec(trimmed);

  if (literal) {
    return compileRegExp(literal[1] ?? '', literal[2] ?? '');
  }

  const source = trimmed.split('*').map(escapeRegExp).join('.*');

  return compileRegExp(`^${source}$`, 'i');
}

export function compileUrlPattern(pattern: string): RegExp | null {
  const cached = compiled.get(pattern);

  if (cached !== undefined) {
    return cached;
  }

  const result = compile(pattern);

  compiled.set(pattern, result);

  return result;
}

/** The patterns in a rule's URL field: one per line, blank lines ignored. */
export function splitUrlPatterns(patterns: string): string[] {
  return patterns
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** The lines of a rule's URL field that are not usable patterns. */
export function invalidUrlPatterns(patterns: string): string[] {
  return splitUrlPatterns(patterns).filter(
    (pattern) => compileUrlPattern(pattern) === null,
  );
}

/** At least one pattern, and every one of them usable. */
export function isValidUrlPattern(patterns: string): boolean {
  return (
    splitUrlPatterns(patterns).length > 0 &&
    invalidUrlPatterns(patterns).length === 0
  );
}

export function matchesUrl(patterns: string, url: string): boolean {
  return splitUrlPatterns(patterns).some(
    (pattern) => compileUrlPattern(pattern)?.test(url) ?? false,
  );
}
