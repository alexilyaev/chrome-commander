import { parse } from 'valibot';
import { HIGHLIGHT_REQUEST } from './highlight-protocol';
import { highlightTokens } from './highlight-tokens';

self.addEventListener('message', (event: MessageEvent<unknown>) => {
  const { id, revision, source } = parse(HIGHLIGHT_REQUEST, event.data);

  self.postMessage({
    id,
    revision,
    tokens: highlightTokens(source),
  });
});
