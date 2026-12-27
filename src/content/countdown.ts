export const COUNTDOWN_TAG = 'chrome-commander-countdown';

const COUNTDOWN_CSS = `
:host {
  all: initial;
  display: block !important;
  position: fixed !important;
  top: 16px !important;
  right: 16px !important;
  z-index: 2147483647 !important;
  pointer-events: none !important;
  color-scheme: light dark;
}

.countdown {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border: 1px solid light-dark(rgb(27 29 35 / 14%), rgb(255 255 255 / 16%));
  border-radius: 999px;
  background: light-dark(rgb(255 255 255 / 96%), rgb(30 32 38 / 96%));
  color: light-dark(#1b1d23, #e8e9ee);
  box-shadow: 0 4px 16px rgb(0 0 0 / 18%);
  font:
    600 13px/1.3 system-ui,
    -apple-system,
    'Segoe UI',
    sans-serif;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
  backdrop-filter: blur(8px);
  user-select: none;
}

.dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: light-dark(#4f46e5, #8b8cf8);
}
`;

export interface CountdownDeps {
  doc: Document;
  now: () => number;
  setTimer: (callback: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

export interface CloseCountdown {
  start: (id: string, closeAt: number, ruleId: string) => void;
  stop: (id: string) => void;
  prune: (activeRuleIds: ReadonlySet<string>) => void;
  clear: () => void;
}

export function formatCountdown(remainingMs: number): string {
  if (remainingMs <= 0) {
    return 'Closing tab…';
  }

  return `Closing tab in ${Math.ceil(remainingMs / 1000)}s`;
}

function attachStyles(doc: Document, shadow: ShadowRoot): void {
  // Constructable stylesheets bypass strict page style-src CSP policies.
  try {
    if (
      typeof CSSStyleSheet === 'function' &&
      'replaceSync' in CSSStyleSheet.prototype &&
      'adoptedStyleSheets' in shadow
    ) {
      const sheet = new CSSStyleSheet();

      sheet.replaceSync(COUNTDOWN_CSS);
      shadow.adoptedStyleSheets = [sheet];

      return;
    }
  } catch {
    // Fall back to a <style> element when constructable sheets are unavailable.
  }

  const style = doc.createElement('style');

  style.textContent = COUNTDOWN_CSS;
  shadow.append(style);
}

/**
 * Floating on-page countdown shown before a rule closes the tab. Hosted in a
 * Shadow DOM attached to `documentElement` so page styles cannot break it and
 * text/selector conditions on `document.body` never see it.
 */
export function createCloseCountdown(deps: CountdownDeps): CloseCountdown {
  const entries = new Map<string, { closeAt: number; ruleId: string }>();
  let host: HTMLElement | null = null;
  let labelEl: HTMLElement | null = null;
  let tickHandle: unknown = null;

  function clearTick(): void {
    if (tickHandle !== null) {
      deps.clearTimer(tickHandle);
      tickHandle = null;
    }
  }

  function unmount(): void {
    clearTick();

    if (host) {
      host.remove();
      host = null;
      labelEl = null;
    }
  }

  function ensureMounted(): HTMLElement | null {
    if (!host) {
      host = deps.doc.createElement(COUNTDOWN_TAG);

      const shadow = host.attachShadow({ mode: 'open' });

      attachStyles(deps.doc, shadow);

      const container = deps.doc.createElement('div');
      const dot = deps.doc.createElement('span');
      const label = deps.doc.createElement('span');

      container.className = 'countdown';
      container.setAttribute('role', 'status');
      container.setAttribute('aria-live', 'polite');
      dot.className = 'dot';
      dot.setAttribute('aria-hidden', 'true');
      label.className = 'label';
      container.append(dot, label);
      shadow.append(container);
      labelEl = label;
    }

    if (!host.isConnected) {
      (deps.doc.documentElement ?? deps.doc.body)?.append(host);
    }

    return labelEl;
  }

  function nextCloseAt(): number | null {
    let earliest: number | null = null;

    for (const entry of entries.values()) {
      if (earliest === null || entry.closeAt < earliest) {
        earliest = entry.closeAt;
      }
    }

    return earliest;
  }

  function render(): void {
    clearTick();

    const target = nextCloseAt();

    if (target === null) {
      unmount();

      return;
    }

    const label = ensureMounted();
    const remainingMs = target - deps.now();

    if (label) {
      label.textContent = formatCountdown(remainingMs);
    }

    if (remainingMs > 0) {
      const seconds = Math.ceil(remainingMs / 1000);
      const nextTickMs = Math.max(
        Math.ceil(remainingMs - (seconds - 1) * 1000),
        1,
      );

      tickHandle = deps.setTimer(() => {
        tickHandle = null;
        render();
      }, nextTickMs);
    }
  }

  function start(id: string, closeAt: number, ruleId: string): void {
    if (closeAt <= deps.now() && !entries.has(id)) {
      return;
    }

    entries.set(id, { closeAt, ruleId });
    render();
  }

  function stop(id: string): void {
    if (entries.delete(id)) {
      render();
    }
  }

  function prune(activeRuleIds: ReadonlySet<string>): void {
    let changed = false;

    for (const [id, entry] of entries) {
      if (!activeRuleIds.has(entry.ruleId)) {
        entries.delete(id);
        changed = true;
      }
    }

    if (changed) {
      render();
    }
  }

  function clear(): void {
    entries.clear();
    unmount();
  }

  return { start, stop, prune, clear };
}
