import type { Script } from '../../shared/scripts';
import { button, h, textInput } from '../dom';
import { formatRoute } from './route';
import {
  readSidebarScroll,
  SCRIPTS_SIDEBAR_SCROLL_KEY,
  writeSidebarScroll,
} from './sidebar-scroll';

export interface ScriptItem extends Script {
  unsaved?: boolean;
}

function scriptState(script: ScriptItem, paused: boolean): string {
  if (script.unsaved) {
    return 'New';
  }
  if (script.error) {
    return 'Error';
  }
  if (!script.enabled) {
    return 'Off';
  }

  return paused ? 'Paused' : 'On';
}

function scriptLink(script: ScriptItem, paused: boolean): HTMLAnchorElement {
  const { fileName, metadata } = script;
  const state = scriptState(script, paused);
  const name = metadata?.name ?? fileName;

  return h(
    'a',
    {
      class: 'script-link',
      title: [name, fileName, ...(metadata?.matches ?? [])].join('\n'),
      attrs: { href: formatRoute({ kind: 'scripts', fileName }) },
    },
    [
      h('span', { class: 'script-name', text: name }),
      h('span', {
        class: 'script-state',
        text: state,
        attrs: { 'data-state': state },
      }),
      h('span', { class: 'script-file mono truncate', text: fileName }),
      h('span', { class: 'script-dirty', text: 'Edited' }),
    ],
  );
}

export function createScriptList(onNew: () => void, bulkActions: HTMLElement) {
  const count = h('span', { class: 'muted' });
  const list = h('nav', {
    class: 'script-list',
    attrs: { 'aria-label': 'Scripts' },
  });
  const search = textInput('', filter, {
    label: 'Filter scripts',
    placeholder: 'Filter by name, file or URL',
  });

  search.type = 'search';
  const empty = h('p', {
    class: 'rule-list-empty muted',
    text: 'No matching scripts',
  });
  const element = h('div', { class: 'script-library' }, [
    h('div', { class: 'sidebar-head' }, [
      h('h2', { text: 'Scripts' }),
      count,
      h('span', { class: 'spacer' }),
      button('+ New script', onNew, {
        class: 'button button-primary',
        attrs: { 'aria-label': 'New script' },
      }),
    ]),
    bulkActions,
    h('div', { class: 'sidebar-filter' }, [search]),
    list,
  ]);
  const links = new Map<string, { link: HTMLAnchorElement; text: string }>();
  let selected: HTMLAnchorElement | undefined;
  let enabled = 0;
  let pendingRestore = readSidebarScroll(SCRIPTS_SIDEBAR_SCROLL_KEY);
  let restoredScroll = false;

  function saveScroll(): void {
    if (!list.isConnected || search.value.trim() !== '') {
      return;
    }

    writeSidebarScroll(SCRIPTS_SIDEBAR_SCROLL_KEY, list.scrollTop);
  }

  list.addEventListener('scroll', saveScroll, { passive: true });
  list.addEventListener('click', saveScroll);
  window.addEventListener('pagehide', saveScroll);

  function filter(): void {
    const query = search.value.trim().toLowerCase();
    let matches = 0;

    for (const { link, text } of links.values()) {
      link.hidden = !text.includes(query);

      if (!link.hidden) {
        matches++;
      }
    }
    empty.hidden = matches > 0;
    count.textContent = query
      ? `${matches} of ${links.size}`
      : `${enabled} of ${links.size} enabled`;
    empty.textContent = links.size ? 'No matching scripts' : 'No scripts yet';
    search.disabled = links.size === 0;
    list.scrollTop = 0;

    if (!query) {
      selected?.scrollIntoView({ block: 'nearest' });
    }
  }

  function select(name: string, reveal: boolean): void {
    selected?.removeAttribute('aria-current');
    selected = links.get(name)?.link;

    if (!selected) {
      return;
    }
    selected.setAttribute('aria-current', 'page');

    if (!reveal) {
      return;
    }

    if (selected.hidden) {
      search.value = '';
      filter();
    }
    selected.scrollIntoView({ block: 'nearest' });
  }

  function update(
    scripts: ScriptItem[],
    drafts: ReadonlySet<string>,
    paused: boolean,
  ): void {
    const focus = document.activeElement;
    const restored =
      pendingRestore !== null &&
      scripts.length > 0 &&
      search.value.trim() === ''
        ? pendingRestore
        : null;
    const scroll = restored ?? list.scrollTop;

    links.clear();
    enabled = scripts.filter((script) => script.enabled).length;
    const nodes = scripts.map((script) => {
      const link = scriptLink(script, paused);
      const text = [
        script.fileName,
        script.metadata?.name,
        ...(script.metadata?.matches ?? []),
      ]
        .join('\n')
        .toLowerCase();

      link.classList.toggle(
        'is-dirty',
        !script.unsaved && drafts.has(script.fileName),
      );
      links.set(script.fileName, { link, text });

      return link;
    });

    list.replaceChildren(...nodes, empty);
    filter();
    list.scrollTop = scroll;

    if (restored !== null) {
      pendingRestore = null;
      restoredScroll = true;
    }

    if (focus instanceof HTMLAnchorElement) {
      nodes
        .find((link) => link.href === focus.href)
        ?.focus({ preventScroll: true });
    }
  }

  element.addEventListener('keydown', (event) => {
    if (
      event.target instanceof HTMLButtonElement ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) {
      return;
    }
    const inSearch = event.target === search;

    if (inSearch && event.key !== 'ArrowDown' && event.key !== 'Enter') {
      return;
    }
    const items = [
      ...list.querySelectorAll<HTMLAnchorElement>('a:not([hidden])'),
    ];
    const index = items.findIndex((item) => item === event.target);
    let next;

    switch (event.key) {
      case 'Enter':
        if (inSearch) {
          items[0]?.click();
        }

        return;
      case 'ArrowDown':
        next = items[index + 1];
        break;
      case 'ArrowUp':
        next = items[index - 1] ?? search;
        break;
      case 'Home':
        next = items[0];
        break;
      case 'End':
        next = items.at(-1);
        break;
      default:
        return;
    }
    event.preventDefault();
    next?.focus();
  });

  return {
    element,
    update,
    select,
    consumeRestoredScroll() {
      const restored = restoredScroll;

      restoredScroll = false;

      return restored;
    },
    markEdited(name: string, dirty: boolean) {
      links.get(name)?.link.classList.toggle('is-dirty', dirty);
    },
  };
}
