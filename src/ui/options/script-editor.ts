import { button, h } from '../dom';

function lineRange(source: string, start: number, end: number) {
  const from = start === 0 ? 0 : source.lastIndexOf('\n', start - 1) + 1;
  // A selection ending at column one leaves that line untouched.
  const newline = source.indexOf('\n', end > start ? end - 1 : end);

  return { from, to: newline < 0 ? source.length : newline };
}

export function deleteLines(source: string, start: number, end: number) {
  const { from, to } = lineRange(source, start, end);
  const last = to === source.length;
  const deleteFrom = last ? Math.max(0, from - 1) : from;
  const deleteTo = last ? to : to + 1;
  const newline = source.indexOf('\n', deleteTo);
  const nextLength = (newline < 0 ? source.length : newline) - deleteTo;
  const caret = deleteFrom + Math.min(start - from, nextLength);

  return {
    from: deleteFrom,
    to: deleteTo,
    text: '',
    selectionStart: caret,
    selectionEnd: caret,
  };
}

export function toggleLineComments(source: string, start: number, end: number) {
  const { from, to } = lineRange(source, start, end);
  const lines = source.slice(from, to).split('\n');
  let commonIndent = Infinity;
  let uncomment = true;

  for (const line of lines) {
    const code = line.trimStart();

    if (code || lines.length === 1) {
      commonIndent = Math.min(commonIndent, line.length - code.length);
      uncomment &&= code.startsWith('//');
    }
  }

  let offset = from;
  let selectionStart = start;
  let selectionEnd = end;

  const text = lines
    .map((line) => {
      const code = line.trimStart();
      const indent = uncomment ? line.length - code.length : commonIndent;
      const at = offset + indent;

      offset += line.length + 1;

      if (!code && lines.length > 1) {
        return line;
      }

      const remove = uncomment ? (/^\/\/ ?/.exec(code)?.[0].length ?? 0) : 0;
      const prefix = uncomment ? '' : '// ';
      const shift = (pos: number) =>
        pos < at ? 0 : prefix.length - Math.min(remove, pos - at);

      if (start === end || start !== at) {
        selectionStart += shift(start);
      }
      selectionEnd += shift(end);

      return `${line.slice(0, indent)}${prefix}${line.slice(indent + remove)}`;
    })
    .join('\n');

  return { from, to, text, selectionStart, selectionEnd };
}

interface EditorOptions {
  name: string;
  preview: HTMLPreElement;
  mode: 'file' | 'draft' | 'example';
  onInput: (source: string, dirty: boolean) => void;
  onSave: (source: string) => Promise<void>;
  onFinish: (saved: boolean) => void;
}

export function scriptEditor(options: EditorOptions) {
  const { name, preview, mode } = options;
  const input = h('textarea', {
    class: 'mono',
    attrs: {
      'aria-label': `Edit ${name}`,
      spellcheck: 'false',
      autocapitalize: 'off',
      autocomplete: 'off',
      autocorrect: 'off',
      wrap: 'off',
    },
  });
  const hint = 'Save enables this script. Only run code you trust.';
  const message = h('span', {
    class: 'muted',
    text:
      mode === 'draft'
        ? 'New draft · Save creates and enables this script.'
        : hint,
    attrs: { role: 'status' },
  });

  input.value = preview.textContent;
  const initial = input.value;
  const save = button('Save', () => void commit(), {
    class: 'button button-primary',
  });
  const discard = button('Discard', () => {
    input.value = initial;
    changed();
    options.onFinish(false);
  });

  function syncScroll(): void {
    preview.scrollTop = input.scrollTop;
    preview.scrollLeft = input.scrollLeft;
  }

  function changed(): void {
    const dirty = mode === 'draft' || input.value !== initial;

    save.disabled = mode === 'file' && !dirty;
    discard.disabled = !dirty;
    message.className = 'muted';
    message.textContent = dirty
      ? 'Unsaved changes · Save enables this script.'
      : hint;
    options.onInput(input.value, dirty);
    syncScroll();
  }

  async function commit(): Promise<void> {
    if (save.disabled) {
      return;
    }

    input.readOnly = true;
    discard.disabled = true;
    save.disabled = true;
    message.textContent = 'Saving…';

    try {
      await options.onSave(input.value);
      options.onFinish(true);
    } catch (error) {
      input.readOnly = false;
      changed();

      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        message.className = 'script-error';
        message.textContent =
          error instanceof Error ? error.message : String(error);
      }
    }
  }

  save.disabled = mode === 'file';
  discard.disabled = mode !== 'draft';
  input.addEventListener('input', changed);
  input.addEventListener('scroll', syncScroll);
  input.addEventListener('keydown', (event) => {
    const deleting =
      event.shiftKey &&
      (event.key.toLowerCase() === 'k' || event.code === 'KeyK');
    const commenting =
      !event.shiftKey && (event.key === '/' || event.code === 'Slash');

    if (
      !(event.metaKey || event.ctrlKey) ||
      !(commenting || deleting) ||
      event.altKey ||
      event.isComposing ||
      input.readOnly
    ) {
      return;
    }
    event.preventDefault();
    const {
      value,
      selectionStart,
      selectionEnd,
      selectionDirection,
      scrollTop,
      scrollLeft,
    } = input;
    const operation = deleting ? deleteLines : toggleLineComments;
    const edit = operation(value, selectionStart, selectionEnd);

    if (edit.text === value.slice(edit.from, edit.to)) {
      return;
    }

    input.setSelectionRange(edit.from, edit.to);
    const command = deleting ? 'delete' : 'insertText';

    // oxlint-disable-next-line typescript/no-deprecated -- Native editing preserves undo and fires input in Chrome.
    if (!document.execCommand?.(command, false, edit.text)) {
      input.setRangeText(edit.text, edit.from, edit.to);
      changed();
    }
    input.setSelectionRange(
      edit.selectionStart,
      edit.selectionEnd,
      selectionDirection,
    );
    input.scrollTop = scrollTop;
    input.scrollLeft = scrollLeft;
    syncScroll();
  });
  const element = h('div', { class: 'script-editor' }, [
    h('div', { class: 'script-code' }, [preview, input]),
    h('div', { class: 'script-head' }, [
      message,
      h('span', { class: 'mono muted', text: '⌘S / Ctrl+S' }),
      discard,
      save,
    ]),
  ]);

  return {
    element,
    input,
    syncScroll,
    commit,
    setLinked(linked: boolean) {
      save.textContent = linked ? 'Save' : 'Save to folder…';
    },
  };
}
