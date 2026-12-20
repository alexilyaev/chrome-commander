import { safeParse } from 'valibot';
import { h } from '../dom';
import { HIGHLIGHT_RESULT, type Token } from './highlight-protocol';

const MAX_SOURCE_LENGTH = 128 * 1024;

interface Preview {
  pre: HTMLPreElement;
  visible: boolean;
  requested: boolean;
  revision: number;
  timer: number | undefined;
  ranges: [Highlight, StaticRange][];
}

// Keep one text node so highlighting cannot change what the user reviews or copies.
function makeRanges(node: Node, tokens: Token[]): Preview['ranges'] {
  return tokens.map(([startOffset, endOffset, color]) => {
    const name = `script-${color}`;
    let highlight = CSS.highlights.get(name);

    if (!highlight) {
      highlight = new Highlight();
      CSS.highlights.set(name, highlight);
    }

    return [
      highlight,
      new StaticRange({
        startContainer: node,
        endContainer: node,
        startOffset,
        endOffset,
      }),
    ];
  });
}

function setVisible(preview: Preview, visible: boolean): void {
  preview.visible = visible;

  for (const [highlight, range] of preview.ranges) {
    if (visible) {
      highlight.add(range);
    } else {
      highlight.delete(range);
    }
  }
}

function replaceRanges(preview: Preview, ranges: Preview['ranges']): void {
  if (!preview.visible) {
    preview.ranges = ranges;

    return;
  }

  setVisible(preview, false);
  preview.ranges = ranges;
  setVisible(preview, true);
}

// Keep the unedited text colored until the worker returns. Static ranges
// survive moving the preview between rows, but their offsets don't follow edits.
function editText(preview: Preview, source: string): void {
  const node = preview.pre.firstChild;

  if (!(node instanceof Text) || !source || source.length > MAX_SOURCE_LENGTH) {
    replaceRanges(preview, []);
    preview.pre.textContent = source;

    return;
  }

  const old = node.data;
  const delta = source.length - old.length;
  let start = 0;
  let end = old.length;

  while (start < old.length && old[start] === source[start]) {
    start++;
  }
  while (
    end > start &&
    end + delta > start &&
    old[end - 1] === source[end + delta - 1]
  ) {
    end--;
  }

  node.replaceData(start, end - start, source.slice(start, end + delta));
  for (let i = preview.ranges.length - 1; i >= 0; i--) {
    const entry = preview.ranges[i];

    if (!entry || entry[1].endOffset <= start) {
      break;
    }

    const [highlight, range] = entry;
    const from = range.startOffset;
    const to = range.endOffset;

    if (from >= end && !delta) {
      continue;
    }

    highlight.delete(range);

    if (from >= start && to <= end) {
      preview.ranges.splice(i, 1);
      continue;
    }

    entry[1] = new StaticRange({
      startContainer: node,
      endContainer: node,
      startOffset: from < start ? from : Math.max(start, from + delta),
      endOffset: to > end ? to + delta : start,
    });

    if (preview.visible) {
      highlight.add(entry[1]);
    }
  }
}

export function createScriptPreviews() {
  const previews = new Map<string, Preview>();
  let worker: Worker | undefined;
  let revision = 0;

  function startWorker(): Worker {
    const instance = new Worker('script-highlight-worker.js', {
      type: 'module',
    });

    instance.addEventListener('message', (event: MessageEvent<unknown>) => {
      const result = safeParse(HIGHLIGHT_RESULT, event.data);

      if (!result.success) {
        return;
      }

      const preview = previews.get(result.output.id);

      if (
        preview?.pre.firstChild &&
        preview.revision === result.output.revision
      ) {
        replaceRanges(
          preview,
          makeRanges(preview.pre.firstChild, result.output.tokens),
        );
      }
    });

    return instance;
  }

  function request(preview: Preview): void {
    const source = preview.pre.textContent;

    if (
      !preview.visible ||
      preview.requested ||
      !source ||
      source.length > MAX_SOURCE_LENGTH
    ) {
      return;
    }

    preview.requested = true;
    worker ??= startWorker();
    worker.postMessage({
      id: preview.pre.id,
      revision: preview.revision,
      source,
    });
  }

  function update(pre: HTMLPreElement, source: string): void {
    const preview = previews.get(pre.id);

    if (!preview || pre.textContent === source) {
      return;
    }

    editText(preview, source);
    preview.requested = false;
    preview.revision = ++revision;
    clearTimeout(preview.timer);
    preview.timer = window.setTimeout(() => {
      request(preview);
    }, 100);
  }

  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const preview = previews.get(target.id);

      if (
        !preview ||
        preview.pre !== target ||
        preview.visible === isIntersecting
      ) {
        continue;
      }

      setVisible(preview, isIntersecting);

      request(preview);
    }
  });

  function get(id: string, source: string): HTMLPreElement {
    const previous = previews.get(id);

    if (previous) {
      update(previous.pre, source);

      return previous.pre;
    }

    const pre = h('pre', {
      class: 'mono',
      text: source,
      attrs: { id, 'aria-hidden': 'true' },
    });

    previews.set(id, {
      pre,
      visible: false,
      requested: false,
      revision: ++revision,
      timer: undefined,
      ranges: [],
    });

    observer.observe(pre);

    return pre;
  }

  function retain(ids: Set<string>): void {
    for (const [id, preview] of previews) {
      if (!ids.has(id)) {
        observer.unobserve(preview.pre);
        clearTimeout(preview.timer);
        setVisible(preview, false);
        previews.delete(id);
      }
    }
  }

  return { get, retain, update };
}
