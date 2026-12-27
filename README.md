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

## User scripts

Open **Scripts** in the options page. Each script lives in a separate
`.ts` file. You can write plain JavaScript or add TypeScript annotations.

```ts
export const metadata = {
  name: 'YouTube distractions',
  description: 'Hide the sidebar',
  matches: ['https://www.youtube.com/watch*'],
  runAt: 'document-start',
};

cc.addStyle('#secondary #related { display: none !important; }');
```

1. In `chrome://extensions`, open Chrome Commander’s **Details** and turn on
   **Allow User Scripts**. Chrome versions before 138 use **Developer mode**.
   Refresh the options page after changing this setting.
2. On your first visit to **Scripts**, choose a dedicated folder. If you
   cancel, use **Link folder…** later. An empty folder gets `YouTube.ts`
   from the example above. The extension reads top-level `.ts` files
   (up to 2 MiB total) and skips declarations, subfolders and `.js` files.
3. Select a script in the sidebar to review or edit it. **Save** (⌘S or Ctrl+S)
   writes to the linked file and enables that version in this profile, even
   if the script was off. Allow write access if Chrome asks. **Discard**
   reloads the latest version from disk. Invalid code or a conflicting edit
   leaves the file untouched and keeps your draft in the editor.
4. Reload a matching page. For a file you imported without editing, choose
   **Enable** first. Scripts can read and change the page, including form
   fields, and make network requests. Save or enable code you trust.

Choose **+ New script** and enter a title. The dialog previews the generated
filename. For example, `USD/ILS` becomes `usd-ils.ts`. If the filename is
taken, Chrome Commander adds a number such as `usd-ils-2.ts`. The title
stays intact in `metadata.name`.

Choose **Create draft**, replace the selected example URL in `matches`, then
write your code below the metadata. **Save** creates the file and enables it.
If no folder is linked, choose one when you save. **Discard** removes an
unsaved draft without creating a file.

The Scripts tab opens the first file by default. Filter the list by name,
filename or URL. Use the arrow keys and Enter to open a result. The address
bar links to the selected file, so you can bookmark it and navigate with
Back and Forward. Switching files keeps unsaved edits in this tab. Save
before closing or reloading the options page.

**Enable all** and **Disable all** apply to the whole Scripts library in this
profile, including filtered-out files. Enable all skips scripts with unsaved
edits or errors and any files added or changed during the check. Disable all
keeps your drafts and leaves Rules and the master switch alone. Reload matching
tabs to apply the changes.

**Delete** removes the selected file from the linked folder after confirmation.
The deletion also syncs to other devices sharing that folder. Choose **Disable**
to keep the file and stop running it in this profile instead. Reload matching
tabs to clear changes a script has already made.

The editor highlights JavaScript and TypeScript in light and dark mode.
Press **⌘/** or **Ctrl+/** to toggle `//` on the current line or selected lines.
Comment markers align with the least-indented nonblank line in the selection.
Press **⌘⇧K** or **Ctrl+Shift+K** to delete the current line or selected lines.
Files over 131,072 UTF-16 code units or 8,000 highlighted ranges display as
plain text. These display limits do not affect execution.

**Sync.** Edit scripts here or in your own editor. Link the same folder in each profile,
or use a shared folder such as iCloud Drive across machines. Each profile
reads the source files on startup, on returning to the browser, on tab changes
and on **Sync now**. Background checks never write files. The rules JSON
stays separate. Changes from another editor or profile and renamed files
need your approval via **Enable**. Deleting a file or disconnecting the folder removes its registration
on the next sync. Reload already open pages to clear earlier effects.

**Format.** Use a literal `export const metadata` object. Give it a `name` and
one or more HTTP(S) [Chrome match patterns](https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns)
in `matches`. The optional fields are `description` and `runAt`
(`document-start`, `document-end` by default, or `document-idle`). Scripts run
once per matching top-level document, in an isolated JavaScript environment
with access to the DOM. A single-page app changing its URL without a new
document does not trigger another injection.

**TypeScript.** Chrome Commander creates `tsconfig.json` for editor checks and
`chrome-commander.d.ts` for completion of the `cc` helpers. Opening **Scripts**,
linking a folder, saving or choosing **Sync now** restores missing setup files.
Existing files are preserved.

[Sucrase](https://github.com/alangpierce/sucrase#transforms) compiles each
file locally without type checking or reading your editor configuration.
Keep each script self-contained, with no static imports or extra exports.
Local enums and top-level `await` work. For example, after the metadata
you can write

```ts
const input: Element = await cc.waitForElement('#password');
if (input instanceof HTMLInputElement) {
  input.type = 'password';
}
```

`cc.addStyle(css)` returns the style element and works before the head exists.
`cc.waitForElement(selector, timeoutMs)` returns the first match or rejects
after 30 seconds by default.

**Scripts on this page** appears in the toolbar popup when a script has
started in the current tab's document. It shows **Running**, **Ran** or
**Failed**. Click a script name to open its editor. A full reload starts
a fresh list. Changing the URL inside a single-page app keeps the same list.

**Activity** records script starts, completions and failures. See the page
console for exceptions. The master switch controls rules and scripts alike.
After more than ten starts in one tab within a minute, Chrome Commander turns
that script off in this profile to stop possible reload loops.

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

| Action          | What it does                                                                                                           |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Close the tab   | Closes the tab. Can show a countdown of seconds before closing (3 seconds by default), independent of delays or waits. |
| Click element   | Clicks the first element matching the selector.                                                                        |
| Fill input      | Sets the value of the first matching input, textarea or select.                                                        |
| Remove element  | Removes every element matching the selector.                                                                           |
| Wait            | Pauses before the next action.                                                                                         |
| Go to URL       | Sends the tab to an http(s) URL.                                                                                       |
| Reload the page | Reloads the tab.                                                                                                       |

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

**Duplicate** copies the open rule; the copy starts switched off.

### Rules file

The **Rules file** section under the rule list holds everything that moves
rules to or from a file: a file kept in sync (below), and, under "Or copy
rules once, without syncing", **Import from file…** (adds the rules in a JSON
file) and **Export** (saves all rules as a JSON file).

### Sync rules to a file

In the **Rules file** section, **New file…** asks for a folder, then for a
file name, and writes this profile's rules there; **Existing file…** links a
file you already have. From then on the rules and the file stay in sync both
ways, so two Chrome profiles linked to the same file share their rules.

While a file is linked, the section names it and says whether it is in sync.
Next to that is the one button the state calls for: **Sync now** when all is
well (rules sync on their own; this checks the file right away, reads
**Syncing…** meanwhile, then says when it checked), or the fix when the sync
is stuck. **Rename…** and **Stop syncing** are under **More**.

- A new file's name that is already taken in the folder, such as by the file
  another profile syncs with, offers to **sync with it** (as an existing file)
  or to choose another name. It is never overwritten.
- An existing file with no rules gets this profile's rules.
- An existing file with rules asks whether to **merge** them with this
  profile's rules or **replace** this profile's rules with them. When merging,
  a rule that differs on the two sides is shown side by side, one at a time,
  and you pick the version to keep.
- Later, a rule changed both here and in the file since the last sync stops
  the sync until you pick a version (**Resolve…**). Rules changed on one side
  only, or different rules changed on each side, are combined without asking.
- After a browser restart Chrome may ask again before the extension can use
  the file (**Allow access**). Choose **Allow on every visit** in Chrome's
  prompt and it stops asking. Changes made meanwhile wait in this profile.
- A file that was moved or deleted is chosen again with **Choose file…**.
- **Rename…** renames the linked file. For a file linked with **Existing
  file…**, Chrome's save window opens in the file's folder, since Chrome will
  not rename it in place without access to the folder. Other profiles synced
  with it lose track of it and ask you to choose it again.
- **Stop syncing** leaves the file as it is. A file the extension cannot read
  is never written to.

The master switch and the activity log are not synced.

The options page keeps the open rule in its address (`#rule=<id>`, or
`#activity` for the log), so a reload or a bookmark returns to the same place.

## Limits

- Rules run in the top frame of http and https pages only. Chrome does not let
  extensions run on `chrome://` pages or the Chrome Web Store.
- A content script is injected into every page (`<all_urls>`) so that any URL
  pattern can work. It watches the DOM only on pages that an enabled _On rule match_ rule targets.
- Chrome Commander keeps rules, script copies and activity in
  `chrome.storage.local`. The linked rules file contains rules alone.
  Chrome Commander makes no network requests of its own.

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
  shared/              Rule model, URL patterns, storage, messages, file sync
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
