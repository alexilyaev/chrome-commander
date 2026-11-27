/**
 * What the options page shows, as the URL hash says it. Reloading the page, or
 * opening a link to it, lands on the same place.
 */
export type Route =
  | { kind: 'rules' }
  | { kind: 'rule'; id: string }
  /** The popup links here to start a rule for the site it is on. */
  | { kind: 'new'; urlPattern: string }
  | { kind: 'activity' };

const RULE_PREFIX = '#rule=';
const NEW_PREFIX = '#new=';
const ACTIVITY_HASH = '#activity';

function decode(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

export function parseRoute(hash: string): Route {
  if (hash === ACTIVITY_HASH) {
    return { kind: 'activity' };
  }

  if (hash.startsWith(RULE_PREFIX)) {
    const id = decode(hash.slice(RULE_PREFIX.length));

    return id === null || id === '' ? { kind: 'rules' } : { kind: 'rule', id };
  }

  if (hash.startsWith(NEW_PREFIX)) {
    return {
      kind: 'new',
      urlPattern: decode(hash.slice(NEW_PREFIX.length)) ?? '',
    };
  }

  return { kind: 'rules' };
}

/** The hash for a route, or an empty string for the plain rules list. */
export function formatRoute(route: Route): string {
  switch (route.kind) {
    case 'rule':
      return `${RULE_PREFIX}${encodeURIComponent(route.id)}`;
    case 'new':
      return `${NEW_PREFIX}${encodeURIComponent(route.urlPattern)}`;
    case 'activity':
      return ACTIVITY_HASH;
    case 'rules':
      return '';
  }
}
