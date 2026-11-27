import type { ActivityOutcome } from '../shared/storage';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const DATE_TIME = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'medium',
});

export function formatDateTime(at: number): string {
  return DATE_TIME.format(at);
}

export function formatRelativeTime(at: number, now: number): string {
  const elapsed = Math.max(now - at, 0);

  if (elapsed < MINUTE_MS) {
    return 'just now';
  }

  if (elapsed < HOUR_MS) {
    return `${Math.floor(elapsed / MINUTE_MS)} min ago`;
  }

  if (elapsed < DAY_MS) {
    return `${Math.floor(elapsed / HOUR_MS)} h ago`;
  }

  return `${Math.floor(elapsed / DAY_MS)} d ago`;
}

export const OUTCOME_LABELS: Record<ActivityOutcome, string> = {
  fired: 'Ran',
  failed: 'Failed',
  blocked: 'Blocked',
  unfinished: 'Unfinished',
};

const CLOCK_TIME = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
});

/** Time of day to the millisecond, for telling a run's steps apart. */
export function formatClockTime(at: number): string {
  return CLOCK_TIME.format(at);
}

/** How long after the run began a step happened: `+512 ms`, `+1.5 s`. */
export function formatElapsed(ms: number): string {
  const elapsed = Math.max(Math.round(ms), 0);

  return elapsed < 1000
    ? `+${elapsed} ms`
    : `+${(elapsed / 1000).toFixed(elapsed < 10_000 ? 2 : 1)} s`;
}

/** Host and path, without the scheme or a query string, for tight spaces. */
export function shortUrl(url: string): string {
  if (!URL.canParse(url)) {
    return url;
  }

  const { host, pathname } = new URL(url);

  return `${host}${pathname === '/' ? '' : pathname}`;
}
