import { describeRule, ruleTitle } from '../../shared/describe';
import type { Rule } from '../../shared/rule-schema';
import {
  type ActivityEntry,
  DEFAULT_SETTINGS,
  loadActivity,
  loadRules,
  loadSettings,
  saveRules,
  saveSettings,
  type Settings,
} from '../../shared/storage';
import { matchesUrl } from '../../shared/url-pattern';
import { button, byId, h, toggle } from '../dom';
import { formatRelativeTime, OUTCOME_LABELS, shortUrl } from '../format';

const RECENT_ACTIVITY_COUNT = 5;

const store = chrome.storage.local;
const app = byId('app', HTMLElement);
const master = byId('master', HTMLElement);

let rules: Rule[] = [];
let settings: Settings = DEFAULT_SETTINGS;
let activity: ActivityEntry[] = [];
/** URL of the tab the popup was opened on; empty on pages Chrome keeps private. */
let tabUrl = '';

async function activeTabUrl(): Promise<string> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  return tab?.url ?? '';
}

function isWebPage(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

async function openOptions(hash = ''): Promise<void> {
  await chrome.tabs.create({
    url: chrome.runtime.getURL(`options.html${hash}`),
  });
  window.close();
}

async function setRuleEnabled(id: string, enabled: boolean): Promise<void> {
  rules = rules.map((rule) => (rule.id === id ? { ...rule, enabled } : rule));
  await saveRules(store, rules);
  render();
}

function ruleItem(rule: Rule): HTMLElement {
  return h('li', { class: 'popup-rule' }, [
    h('div', { class: 'popup-rule-text' }, [
      h('div', { class: 'popup-rule-name truncate', text: ruleTitle(rule) }),
      h('div', {
        class: 'popup-rule-summary muted truncate',
        text: describeRule(rule),
        title: describeRule(rule),
      }),
    ]),
    toggle(
      rule.enabled,
      (enabled) => void setRuleEnabled(rule.id, enabled),
      `Enable ${ruleTitle(rule)}`,
    ),
  ]);
}

function pageSection(): HTMLElement {
  const matching = rules.filter((rule) => matchesUrl(rule.urlPattern, tabUrl));
  const heading = isWebPage(tabUrl)
    ? `Rules for ${new URL(tabUrl).host}`
    : 'Rules for this page';
  let body: HTMLElement;

  if (!isWebPage(tabUrl)) {
    body = h('p', {
      class: 'popup-empty',
      text: 'Rules only run on http and https pages.',
    });
  } else if (matching.length === 0) {
    body = h('p', {
      class: 'popup-empty',
      text: 'No rules target this page.',
    });
  } else {
    body = h('ul', { class: 'popup-list' }, matching.map(ruleItem));
  }

  return h('section', { class: 'popup-section' }, [
    h('h2', { class: 'truncate', text: heading }),
    body,
  ]);
}

function activityItem(entry: ActivityEntry, now: number): HTMLElement {
  return h('li', { class: 'popup-entry' }, [
    h('span', {
      class: `badge badge-${entry.outcome}`,
      text: OUTCOME_LABELS[entry.outcome],
    }),
    h('span', {
      class: 'truncate',
      text: `${entry.ruleName} · ${shortUrl(entry.url)}`,
      title: entry.detail === '' ? entry.url : `${entry.url}\n${entry.detail}`,
    }),
    h('span', { class: 'muted', text: formatRelativeTime(entry.at, now) }),
  ]);
}

function activitySection(): HTMLElement {
  const recent = activity.slice(0, RECENT_ACTIVITY_COUNT);
  const now = Date.now();

  return h('section', { class: 'popup-section' }, [
    h('h2', { text: 'Recent activity' }),
    recent.length === 0
      ? h('p', { class: 'popup-empty', text: 'No rule has run yet.' })
      : h(
          'ul',
          { class: 'popup-list' },
          recent.map((entry) => activityItem(entry, now)),
        ),
  ]);
}

function render(): void {
  master.replaceChildren(
    toggle(
      settings.enabled,
      (enabled) => {
        settings = { ...settings, enabled };
        void saveSettings(store, settings);
        render();
      },
      'Turn all rules on or off',
    ),
  );
  app.className = settings.enabled ? '' : 'is-off';
  app.replaceChildren(
    pageSection(),
    activitySection(),
    h('footer', { class: 'popup-foot' }, [
      isWebPage(tabUrl)
        ? button(
            '+ Rule for this site',
            () =>
              void openOptions(
                `#new=${encodeURIComponent(`${new URL(tabUrl).origin}/*`)}`,
              ),
            { class: 'button button-primary' },
          )
        : null,
      button('All rules', () => void openOptions()),
    ]),
  );
}

[rules, settings, activity, tabUrl] = await Promise.all([
  loadRules(store),
  loadSettings(store),
  loadActivity(store),
  activeTabUrl(),
]);
render();
