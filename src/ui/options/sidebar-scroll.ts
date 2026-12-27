export const RULES_SIDEBAR_SCROLL_KEY = 'chrome-commander:rules-sidebar-scroll';
export const SCRIPTS_SIDEBAR_SCROLL_KEY =
  'chrome-commander:scripts-sidebar-scroll';

function defaultStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function readSidebarScroll(
  key: string,
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): number | null {
  if (!storage) {
    return null;
  }

  try {
    const raw = storage.getItem(key);

    if (raw === null || raw.trim() === '') {
      return null;
    }

    const value = Number(raw);

    return Number.isFinite(value) && value >= 0 ? value : null;
  } catch {
    return null;
  }
}

export function writeSidebarScroll(
  key: string,
  scrollTop: number,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  if (!storage || !Number.isFinite(scrollTop) || scrollTop < 0) {
    return;
  }

  try {
    storage.setItem(key, String(scrollTop));
  } catch {
    // Storage may be unavailable; scroll persistence is best-effort.
  }
}
