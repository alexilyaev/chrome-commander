/** Small typed helpers for building the popup and options pages without a framework. */

export type Child = Node | string | null | undefined | false;

export interface ElementOptions {
  class?: string;
  text?: string;
  title?: string;
  attrs?: Record<string, string>;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: ElementOptions = {},
  children: Child[] = [],
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);

  if (options.class !== undefined) {
    element.className = options.class;
  }

  if (options.text !== undefined) {
    element.textContent = options.text;
  }

  if (options.title !== undefined) {
    element.title = options.title;
  }

  for (const [name, value] of Object.entries(options.attrs ?? {})) {
    element.setAttribute(name, value);
  }

  element.append(
    ...children.filter(
      (child) => child !== null && child !== undefined && child !== false,
    ),
  );

  return element;
}

/** Look up an element the page's own HTML is known to contain. */
export function byId<T extends HTMLElement>(id: string, type: new () => T): T {
  const element = document.getElementById(id);

  if (!(element instanceof type)) {
    throw new Error(`Missing #${id}`);
  }

  return element;
}

export function button(
  label: string,
  onClick: () => void,
  options: ElementOptions = {},
): HTMLButtonElement {
  const element = h('button', { class: 'button', ...options, text: label });

  element.type = 'button';
  element.addEventListener('click', onClick);

  return element;
}

export interface TextInputOptions {
  placeholder?: string;
  label?: string;
  class?: string;
}

export function textInput(
  value: string,
  onInput: (value: string) => void,
  options: TextInputOptions = {},
): HTMLInputElement {
  const element = h('input', { class: options.class ?? 'input' });

  element.type = 'text';
  element.value = value;
  element.spellcheck = false;
  element.placeholder = options.placeholder ?? '';

  if (options.label !== undefined) {
    element.setAttribute('aria-label', options.label);
  }

  element.addEventListener('input', () => {
    onInput(element.value);
  });

  return element;
}

/** A text area that grows with its content. */
export function textArea(
  value: string,
  onInput: (value: string) => void,
  options: TextInputOptions = {},
): HTMLTextAreaElement {
  const element = h('textarea', { class: options.class ?? 'input' });

  element.value = value;
  element.rows = 2;
  element.spellcheck = false;
  element.placeholder = options.placeholder ?? '';

  if (options.label !== undefined) {
    element.setAttribute('aria-label', options.label);
  }

  element.addEventListener('input', () => {
    onInput(element.value);
  });

  return element;
}

export function numberInput(
  value: number,
  onInput: (value: number) => void,
  options: { min: number; max: number; step?: number; label?: string },
): HTMLInputElement {
  const element = h('input', { class: 'input input-number' });

  element.type = 'number';
  element.min = String(options.min);
  element.max = String(options.max);
  element.step = String(options.step ?? 100);
  element.value = String(value);

  if (options.label !== undefined) {
    element.setAttribute('aria-label', options.label);
  }

  element.addEventListener('input', () => {
    const parsed = Math.round(element.valueAsNumber);

    onInput(Number.isFinite(parsed) ? parsed : 0);
  });

  return element;
}

export function select<T extends string>(
  choices: readonly (readonly [T, string])[],
  value: T,
  onChange: (value: T) => void,
  label: string,
): HTMLSelectElement {
  const element = h('select', { class: 'input select' });

  element.setAttribute('aria-label', label);

  for (const [choice, text] of choices) {
    const option = h('option', { text });

    option.value = choice;
    option.selected = choice === value;
    element.append(option);
  }

  element.addEventListener('change', () => {
    const chosen = choices.find(([choice]) => choice === element.value);

    if (chosen) {
      onChange(chosen[0]);
    }
  });

  return element;
}

/** A checkbox styled as a switch. */
export function toggle(
  checked: boolean,
  onChange: (checked: boolean) => void,
  label: string,
): HTMLLabelElement {
  const input = h('input');

  input.type = 'checkbox';
  input.checked = checked;
  input.setAttribute('aria-label', label);
  input.addEventListener('change', () => {
    onChange(input.checked);
  });

  const wrapper = h('label', { class: 'switch', title: label }, [
    input,
    h('span', { class: 'switch-track' }),
  ]);

  // A switch inside a clickable row must not also trigger the row.
  wrapper.addEventListener('click', (event) => {
    event.stopPropagation();
  });

  return wrapper;
}

export function checkbox(
  checked: boolean,
  onChange: (checked: boolean) => void,
  label: string,
): HTMLLabelElement {
  const input = h('input');

  input.type = 'checkbox';
  input.checked = checked;
  input.addEventListener('change', () => {
    onChange(input.checked);
  });

  return h('label', { class: 'checkbox' }, [input, label]);
}
