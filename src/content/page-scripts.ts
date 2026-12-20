import { safeParse } from 'valibot';
import { PAGE_SCRIPT_UPDATE, type PageScript } from '../shared/page-scripts';

// The content script lives exactly as long as the document, even when
// another tab has the same URL or the page changes its URL in place.
export function createPageScripts() {
  const scripts = new Map<string, PageScript>();
  const viewers = new Set<chrome.runtime.Port>();

  function update(message: unknown): void {
    const parsed = safeParse(PAGE_SCRIPT_UPDATE, message);

    if (!parsed.success) {
      return;
    }

    const event = parsed.output;

    if (event.phase === 'started') {
      scripts.set(event.id, event);
    } else {
      const script = scripts.get(event.id);

      if (!script) {
        return;
      }
      script.phase = event.phase;
    }
    for (const viewer of viewers) {
      viewer.postMessage([...scripts.values()]);
    }
  }

  function subscribe(port: chrome.runtime.Port): void {
    viewers.add(port);
    port.onDisconnect.addListener(() => {
      viewers.delete(port);
    });
    port.postMessage([...scripts.values()]);
  }

  return { update, subscribe };
}
