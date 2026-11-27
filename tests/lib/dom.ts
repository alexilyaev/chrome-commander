import { GlobalRegistrator } from '@happy-dom/global-registrator';

/** Give a test file `document`, `HTMLElement`, and the rest of the DOM. */
export function registerDom(): void {
  if (!GlobalRegistrator.isRegistered) {
    GlobalRegistrator.register({ url: 'https://example.com/' });
  }
}

export function setBody(html: string): void {
  document.body.innerHTML = html;
}
