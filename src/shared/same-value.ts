function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Whether two JSON-like values hold the same data. The order of an object's
 * keys does not count, since two routes to the same rule can differ in it.
 */
export function sameValue(first: unknown, second: unknown): boolean {
  if (Array.isArray(first) || Array.isArray(second)) {
    return (
      Array.isArray(first) &&
      Array.isArray(second) &&
      first.length === second.length &&
      first.every((item, index) => sameValue(item, second[index]))
    );
  }

  if (isRecord(first) && isRecord(second)) {
    const keys = Object.keys(first);

    return (
      keys.length === Object.keys(second).length &&
      keys.every((key) => key in second && sameValue(first[key], second[key]))
    );
  }

  return Object.is(first, second);
}
