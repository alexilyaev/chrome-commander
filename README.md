# Chrome Commander

A Chrome extension that automates browser UI actions with rules. A rule watches
the pages you choose and, when the page matches, acts on it — for example,
closing a sign-in tab once it says "You can close this tab".

Written in TypeScript, built with [Bun](https://bun.sh), and transpiled to plain
JavaScript in `dist/`.

## Install

```sh
bun install && bun run build
```

Then load it into Chrome:

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select the `dist/` folder.

Tabs that were already open need a reload before rules apply to them.

## Rules

Open the extension's options page (**All rules** in the toolbar popup) to
create rules. Each rule has four parts.

### URL pattern

Which pages the rule watches. Enter one pattern per line; the rule watches a
page that matches any of them.

| Form               | Example                            | Meaning                                                 |
| ------------------ | ---------------------------------- | ------------------------------------------------------- |
| Glob               | `https://*.example.com/login*`     | `*` is any run of characters. The whole URL must match. |
| Regular expression | `/^https:\/\/example\.com\/\d+$/i` | Written between slashes, with optional flags.           |

Globs ignore case. `https://example.com` does not match `https://example.com/`;
end a pattern with `*` to cover a whole site.

### Conditions

Each condition after the first is joined to the ones above it by **AND** or
**OR**. AND is applied first: rows joined by AND form a group, and the rule
matches when every condition of any one group is true. So `A AND B OR C` means
`(A and B) or C`. A rule with no conditions runs as soon as the URL matches.

| Condition          | True when                                                             |
| ------------------ | --------------------------------------------------------------------- |
| Text contains      | The visible text contains the phrase, ignoring case and extra spaces. |
| Element exists     | Some element matches the CSS selector.                                |
| HTML matches regex | The page's HTML matches the regular expression.                       |

_Text contains_ and _HTML matches regex_ can be limited to the elements matching
a selector. **Not** inverts any condition.

Drag a condition by the grip on its left to reorder it, or focus the grip and
press the Up or Down arrow key. The AND and OR between rows stay where they
are; only the tests move.

The **Run** setting decides when the conditions are checked.

### Actions

Actions run in order and stop at the first one that fails.

| Action          | What it does                                                    |
| --------------- | --------------------------------------------------------------- |
| Close the tab   | Closes the tab.                                                 |
| Click element   | Clicks the first element matching the selector.                 |
| Fill input      | Sets the value of the first matching input, textarea or select. |
| Remove element  | Removes every element matching the selector.                    |
| Wait            | Pauses before the next action.                                  |
| Go to URL       | Sends the tab to an http(s) URL.                                |
| Reload the page | Reloads the tab.                                                |

_Close the tab_, _Go to URL_ and _Reload the page_ leave the page, so each must
be the last action of its rule.

A rule runs inside the page, so it stops if one of its actions sends the page
elsewhere, for example a click that submits a form. The exception is a _Wait_
that leads straight to one of the three actions above: _click, wait, close the
tab_ still closes the tab, however the click changed the page.

### Run

When the conditions are checked.

- **On page load** checks them once, at a moment you choose: as soon as the
  page starts loading, when its HTML is ready, or when it has fully loaded.
  Content that appears later is not seen. In a single-page app, each change of
  address counts as a page load.
- **On rule match** keeps watching the page and runs when the conditions
  become true, however late.
  - **Check every** sets how often: the page is checked when it changes, at
    most once per interval (100 ms to 30 s). A longer gap is lighter on a busy
    page.
  - **Run again every time the conditions become true again** repeats the
    rule, at most once a second, which suits a dialog that keeps coming back.
    Without it the rule runs once per page.
- **Delay before running** is how long the conditions must hold before the
  actions run. If the match goes away during the delay, nothing happens.

### Safeguards

- A rule that reloads or redirects its own tab is stopped after 10 runs in a
  minute and stays stopped until it has been quiet for a minute.
- A rule set to run again on every match stops after 100 runs on one page.
- The **Activity** tab records every run: what ran, what failed and why, and
  what was stopped. Select a run to see its steps with their timing: what
  triggered it, which element each action touched, and where it stopped. A run
  marked _Unfinished_ was cut short, usually because its page went away.
- The log keeps each page's address without the query string or fragment, so
  sign-in codes and tokens in a URL are never saved.
- The switch in the popup and the options page turns all rules off at once.

Rules can be exported to and imported from a JSON file on the options page.
**Duplicate** copies the open rule; the copy starts switched off.

The options page keeps the open rule in its address (`#rule=<id>`, or
`#activity` for the log), so a reload or a bookmark returns to the same place.

## Limits

- Rules run in the top frame of http and https pages only. Chrome does not let
  extensions run on `chrome://` pages or the Chrome Web Store.
- A content script is injected into every page (`<all_urls>`) so that any URL
  pattern can work. It watches the DOM only on pages that an enabled _On rule match_ rule targets.
- Rules and the activity log stay in `chrome.storage.local` on this machine.
  The extension makes no network requests.

## Development

| Command                   | What it does                                                  |
| ------------------------- | ------------------------------------------------------------- |
| `bun run build`           | Transpile and assemble the unpacked extension in `dist/`.     |
| `bun run dev`             | The same, rebuilding on every change.                         |
| `bun run package`         | Minified build, zipped to `release/chrome-commander-<v>.zip`. |
| `bun run typecheck`       | Type-check the whole repo, then the extension source alone.   |
| `bun run lint`            | oxlint, Prettier and rumdl.                                   |
| `bun run format`          | Apply the fixes those three can make.                         |
| `bun test`                | Unit tests. Fast and offline.                                 |
| `bun run test:e2e`        | Build, then drive the extension in a real headless Chrome.    |
| `bun run check`           | Type-check, lint and unit tests.                              |
| `bun run icons`           | Redraw the PNG icons in `public/icons/`.                      |
| `bun run chrome:reload`   | macOS: reload the extension in your Chrome, report its build. |
| `bun run chrome:activity` | macOS: print the latest activity from your Chrome.            |

After a rebuild, open or refresh the options page: when `dist/` holds a newer
build than Chrome loaded, the page reloads the extension, which closes its own
tabs, so open it again. The reload button on the extension's card in
`chrome://extensions` does the same. Every build stamps its time into the
manifest's `version_name`, shown on the card and in the options page's
lower-left corner, so you can tell whether Chrome is running the latest build.

`bun run test:e2e` needs Google Chrome. It finds the default install, or set
`CHROME_PATH` to the executable. Each run uses a throwaway profile, so it never
touches your own. Set `CC_SCREENSHOT_DIR` to a folder to keep screenshots of the
options page and the popup.

## Layout

```text
src/
  manifest.json        Manifest; version and description come from package.json
  shared/              Rule model, URL patterns, storage, messages
  content/             Content script: conditions, page actions, rule engine
  background/          Service worker: tab actions, loop guard, activity log
  ui/                  Popup and options page
public/                Files copied to dist/ as they are (icons)
scripts/               Build, package and icon generation; chrome/ drives your own Chrome
tests/                 Unit tests, plus tests/e2e for the live-Chrome suite
docs/                  Architecture, design decisions, and Chrome and tooling notes
```

The content script decides when a rule matches and performs the actions that
touch the page. Closing, reloading and redirecting a tab need the `chrome.tabs`
API, so the content script asks the service worker, which re-checks the request
against the saved rules before acting.
