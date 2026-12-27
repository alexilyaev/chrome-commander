# Architecture

How Chrome Commander is put together, and what happens from a page loading to a
tab closing. [`README.md`](../README.md) covers what the extension does for its
user; [`decisions.md`](./decisions.md) covers why it is built this way.

## The parts

| Part           | Entry point                        | Runs in                       | Job                                                                |
| -------------- | ---------------------------------- | ----------------------------- | ------------------------------------------------------------------ |
| Content script | `src/content/content-script.ts`    | Every http(s) page, top frame | Decides when a rule matches, and performs the actions on the page  |
| Service worker | `src/background/service-worker.ts` | The extension's background    | Tab actions, the loop guard, and every write to the activity log   |
| Options page   | `src/ui/options/options.ts`        | A tab                         | Rule list and editor, activity log, import and export              |
| Popup          | `src/ui/popup/popup.ts`            | The toolbar popup             | Master switch, current rules and script runs, recent activity      |
| Shared         | `src/shared/`                      | All of the above              | Rule model, URL patterns, storage, messages, one-line descriptions |

The entry points only wire `chrome.*`, timers and the DOM into plain functions.
The logic lives beside them and takes its dependencies as arguments:
`createEngine` (content), `handleTabAction` and `handleRunLog` (service worker),
`createActivityLog`, `createLoopGuard`. That is what lets the unit tests run
without a browser.

## Storage

Persistent settings and activity live in `chrome.storage.local`.

| Key            | Holds                                                      | Written by                     |
| -------------- | ---------------------------------------------------------- | ------------------------------ |
| `rules`        | The array of rules                                         | Options page, popup (toggles)  |
| `settings`     | `{ enabled }`, the master switch                           | Options page, popup            |
| `activity`     | Up to 200 run entries, newest first                        | The service worker only        |
| `fileSync`     | The linked sync file's name and status                     | File sync (worker, options)    |
| `fileSyncBase` | The rules as this profile and the file last agreed on them | File sync                      |
| `scripts`      | Folder status, source, metadata and approval per revision  | Scripts sync (worker, options) |

The loop guard keeps its counters in `chrome.storage.session`, so they survive
the service worker being stopped but not a browser restart.

Every read goes through a valibot schema. A rule that fails to parse is dropped
and the rest are kept (`parseRules`); settings and activity fall back to their
defaults.

## User scripts

The first visit to Scripts prompts for a folder if none is linked. A flag
in local storage remembers dismissal per profile. The Scripts tab shows
the folder in a searchable sidebar. Each filename
links to `#script=<encoded filename>`. The view keeps the requested name
until it loads the library. Bare `#scripts` and missing files fall back to
the first file in folder order. A removed file with edits stays available
until its draft is discarded. Folder checks update the list and the selected
file's status without replacing a dirty editor. The Scripts **Sync now**
button shares the Rules button’s 400 ms minimum for **Syncing…** feedback.
The timer does not delay folder sync.

New scripts start as drafts in the options tab. The title supplies
`metadata.name`. A lowercase, hyphenated slug supplies the filename, with a
numeric suffix to avoid collisions with files and drafts. The sidebar keeps
drafts selectable across syncs. Save checks the folder under the scripts lock.
If the name is already taken in a newly linked folder or after an external
change, the editor retries with an available filename and updates the hash.
Discard removes a new draft from the tab.

The selected editor pairs a native textarea with a highlighted copy of its text.
The two scroll together. An IntersectionObserver
starts `script-highlight-worker.js` when a preview first becomes visible.
The worker returns token offsets and color names. The options page reuses
the text node and static ranges for each filename across redraws.
It removes hidden ranges from the CSS highlight registry and drops cached
previews when switching files, except for unsaved drafts. Typing shifts the existing
colors with the text immediately. After 100 ms of inactivity the worker
parses the new source and the editor replaces the colors in one pass.
A revision number keeps earlier replies from coloring newer text.

The Scripts tab (`#scripts`) stores its directory handle in IndexedDB
under a separate key from the rules file and its parent. The worker checks the
folder on the same events as the rules file and when the master switch changes.
The options page checks when the tab opens or regains focus and on request.
`syncScripts` holds a Web Lock across writes, scans and registration changes.
Opening Scripts, linking, saving or manually syncing creates missing
`tsconfig.json` and `chrome-commander.d.ts` files after the starter check.
Setup failures show a warning independently of script registration.
Background scans stay read-only and consider top-level `.ts` scripts,
excluding declarations.
Save validates the draft, requests write access, compares the revision on
disk with the one opened and rechecks the source before closing the writable
stream. Save approves the validated source under a new revision id. The
scan keeps that approval only if the file still matches the saved text.
Dirty editors survive background checks and failed saves.
Delete takes a revision id, resolves it against the stored library under
the same lock and rechecks the file contents before removing the entry.
The scan and registration update then run as usual. After deletion the editor
selects the next file, the previous file at the end of the list, or the
unsaved example when the folder is empty.
An exact filename and source match keeps the revision id and approval.
When migrating from `.js` to `.ts`, the same stem also keeps approval if
the source matches and Sucrase emits it unchanged. Old script links resolve
to the corresponding `.ts` filename.
An enable request names the id the user saw. The scan runs first, so a stale
button cannot enable replacement code. **Enable all** snapshots the eligible
revision ids before the scan, excluding drafts and errors. **Disable all**
clears approvals across the scanned library while preserving error messages.
Each action uses one lock, scan and registration update, regardless of the
sidebar filter.

`script-source.ts` transpiles TypeScript with Sucrase and reads literal
metadata from Acorn's syntax tree. It validates the fields with Valibot,
removes the export keyword and wraps the body in an async function with
DOM helpers. Neither the service worker nor the options page executes the
source. Chrome registers enabled revisions for future matching documents.
Sync removes stale registrations and pauses injection when folder access
lapses or automation is off.

The wrapper sends a start and an outcome to `runtime.onUserScriptMessage`.
The worker combines the revision and Chrome document ids into a run id.
It records the sender's trimmed URL and fixed step text. Exceptions stay
in the page console. The loop guard checks each start and disables the
script for future documents if the tab exceeds the limit. The current
injection has already begun when the worker receives the message.

The worker also forwards each phase to the content script with
`tabs.sendMessage`, targeting the sender's tab and document id. A verified
start supplies the script name, filename, revision id and start time.
The content script ignores outcomes for unknown revisions. It keeps the
current document's runs in memory and sends a snapshot and live updates
over a `page-scripts` port when the popup connects to the active top frame.
The popup links each result to its editor by filename.

## The rule model

Defined once, in `src/shared/rule-schema.ts`. Every field added after the first
version has a default, so rules saved by any earlier version still load.

| Field          | Meaning                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------- |
| `urlPattern`   | One pattern per line; the rule targets a page matching any of them. A glob, or `/regex/flags`.                 |
| `conditions`   | Tests against the page. Each has a `join` (`and` or `or`) to the ones before it.                               |
| `actions`      | Run in order. Page actions: `click`, `fill`, `remove`, `wait`. Tab actions: `close-tab`, `navigate`, `reload`. |
| `trigger`      | `load`: check once at `loadAt`. `match`: watch the page and check as it changes.                               |
| `loadAt`       | For `load`: `start`, `dom-ready` (default) or `loaded`.                                                        |
| `checkEveryMs` | For `match`: the shortest gap between two checks. 100 to 60,000; default 250.                                  |
| `runMode`      | For `match`: `once` per page URL, or `every-match` (again each time the conditions become true).               |
| `delayMs`      | How long the conditions must hold before the actions run.                                                      |

Conditions form groups: `conditionGroups` splits the list at each `or`, and the
rule's conditions hold when every condition of at least one group does. So AND
binds tighter than OR, and the first condition's `join` is ignored.

`tabActionTail(actions, index)` returns the waits that lead from `index`
straight to a tab action, or null. Both sides use it to agree on what the
service worker runs (see below).

## From page load to action

```text
content script                                   service worker
──────────────                                   ──────────────
load rules + settings
engine.update()
engine.evaluate()  ← DOMContentLoaded, load,
                     URL change, rules change
engine.pageChanged() ← MutationObserver
   conditions met → wait delayMs → still met?
   run starts ─────── run-log (trigger step) ──→ creates the activity entry
   page action ────── run-log (step) ──────────→ appends the step
   …
   only waits and a tab action remain
   ─────────────────── tab-action ─────────────→ re-authorizes, runs the waits,
                                                  loop guard, chrome.tabs call,
                                                  closes the entry
   or: no tab action
   ─────────────────── run-log (outcome) ──────→ closes the entry
```

### Checking

`createEngine` (`src/content/engine.ts`) keeps one runtime record per rule.

- `evaluate()` checks every rule now. The content script calls it when the page
  reaches a new stage of loading, when the URL changes, and when the rules or
  settings change.
- `pageChanged()` is the MutationObserver callback. It re-checks `match` rules
  only, each no more often than its own `checkEveryMs`; a change inside the
  interval queues one check for the interval's end, so nothing is missed.
- A `load` rule gets one check per URL, once `document.readyState` has reached
  its `loadAt`. A single-page app's change of address is a new URL, so it gets
  a new check.
- A `match` rule is edge-triggered: only a new match, or the same match at a
  new URL, schedules a run.

The observer is attached only while some enabled `match` rule targets the
current URL (`engine.isWatching()`).

An edited rule gets a fresh runtime record (`update` compares the rule's JSON),
which is why saving a rule re-arms it on pages that are already open.

### Running

Page actions run in the content script. A tab action cannot: it needs
`chrome.tabs`. And a wait cannot be trusted there either, because an earlier
action may have sent the page elsewhere, which destroys the content script. So
when all that remains from some position is waits followed by a tab action, the
content script hands that tail to the service worker in one `tab-action`
message and stops.

The service worker (`src/background/tab-actions.ts`):

1. Re-authorizes the request against its own copy of the rules: automation on,
   rule enabled, top frame, and the rule targets the sender's page. It accepts
   either the tab's current URL or the URL the sending document loaded with,
   because the page may already have moved on.
2. Runs the waits. After a wait it checks again that the rule and the master
   switch are still on.
3. Passes `navigate` and `reload` through the loop guard.
4. Calls `chrome.tabs`, and closes the run's log entry.

A message never carries a URL or an action. It names a rule, a run and a
position, and the service worker reads the rest from storage.

When a `close-tab` action has `showCountdown` enabled (the default, 3 seconds),
the service worker logs a `countdown N s` step, pushes a `close-countdown`
message to the tab (and re-pushes on `tabs.onUpdated` if an earlier action
navigated the tab away), waits for `countdownSeconds`, re-checks the rule and
master switch, and then closes the tab. The countdown belongs strictly to the
`close-tab` action itself, independent of `delayMs` or preceding `wait` actions.
The content script renders it in a Shadow DOM (`src/content/countdown.ts`) on
`documentElement`.

## The activity log

One entry per run, keyed by a run id the content script generates
(`src/background/activity-log.ts`).

- Steps arrive as they happen, from the page (`run-log`) and from the service
  worker's own work, and are merged into the entry in time order.
- An entry starts as `unfinished` and stays that way until something closes it
  as `fired`, `failed` or `blocked`. A run whose page went away mid-way is
  therefore visible, with the steps it got through. On `pagehide` the content
  script adds a step saying the page was unloaded.
- Only a page the rule targets may create an entry. Later steps for an existing
  run are accepted even if the page has moved on.
- All changes go through one promise queue, since each is a read-modify-write
  of a single storage key.
- The page address is stored without its query string or fragment
  (`pageAddress`), on write and again on read, so entries from an older version
  are cleaned too.

## File sync

The user links a file from the options page (`src/ui/options/sync-flow.ts`):
the folder picker and a name dialog for a new file (a taken name is linked as
an existing file), the open picker for an existing one. **Rename…** calls
`FileSystemFileHandle.move()` and stores the handle again when the folder is
known (kept beside the file's handle by **New file…**; Chrome renames only with
write access to the folder). A file linked on its own is moved instead
(`moveToFile`): to the file Chrome's save window picks, and the old one is
removed. The
`FileSystemFileHandle` goes into IndexedDB (`src/shared/sync-handle.ts`),
which the service worker and the pages share; `chrome.storage` cannot hold a
handle. The file uses the export format, with ids kept.

`syncWithFile` (`src/shared/file-sync.ts`) is a three-way merge against
`fileSyncBase` (`planMerge` in `src/shared/rule-merge.ts`):

- Only one side changed since the base: that side wins whole, order included.
- Both changed: per rule, the side that changed it wins; a rule changed, or
  deleted, differently on both sides is a conflict. A conflict writes nothing
  and sets the status to `conflict`; the options page settles it with the
  user, rule by rule, and commits through `linkFile`.
- The file is re-read just before it is written. If another profile changed it
  in between, the merge runs again (up to three times).
- A file that is not a rules file, comes from a newer version, or holds a rule
  this version rejects, is never written; the status says why.
- An emptied file is filled again from this profile.

The rules, the base and the status are stored in one `set`, so no reader sees
rules without the base that goes with them. Syncs run one at a time per
profile under the Web Lock `chrome-commander-file-sync`; the lock does not
reach the other profile, hence the re-read.

Who runs it:

| Where          | When                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| Service worker | Rules changed (after 300 ms), startup, and on window focus, tab activation and tab loading, at most every 5 s |
| Options page   | On opening, focus and becoming visible; Sync now; after Allow access                                          |

Pages change rules through `updateRules`, which reads the stored rules first,
so a page's stale copy cannot undo rules the sync brought in. The options page
asks before saving a rule that changed in storage since its editor opened.

When the handle's permission is not `granted`, the sync stops at
`needs-permission` and the options page asks for it on a click; only a page
can.

The options page shows all of this in one section under the rule list,
**Rules file** (`src/ui/options/sync-panel.ts`), which is drawn from the
status alone:

| Status             | Button in view            | Under More                      |
| ------------------ | ------------------------- | ------------------------------- |
| Not linked         | New file…, Existing file… | (no menu)                       |
| `ok`               | Sync now                  | Rename…, Stop syncing           |
| `needs-permission` | Allow access              | Rename…, Stop syncing           |
| `conflict`         | Resolve…                  | Sync now, Rename…, Stop syncing |
| `missing`          | Choose file…              | Sync now, Stop syncing          |
| `invalid`, `error` | Sync now                  | Rename…, Stop syncing           |

Import from file… and Export, the one-time copies, close the
section in every state. Sync now pressed by hand shows **Syncing…** for at
least 400 ms, keeps the focus (it is `aria-disabled`, not `disabled`), and
the `ok` status then adds "Checked the file just now" unless the check synced
a change, which already shows as the last change. The
More menu is a `popover` placed with CSS anchor positioning; Chrome closes it
on Escape or a click elsewhere, and each item closes it through
`popovertargetaction="hide"`, so it needs no script.

## Safeguards

| Guard              | Limit                                                                    | Where                            |
| ------------------ | ------------------------------------------------------------------------ | -------------------------------- |
| Loop guard         | 10 `navigate`/`reload` per tab and rule per 60 s; refused attempts count | `src/background/loop-guard.ts`   |
| Repeat cooldown    | An `every-match` rule runs at most once a second                         | `EVERY_MATCH_COOLDOWN_MS`        |
| Runs per page      | 100 per rule and page load                                               | `MAX_RUNS_PER_PAGE`              |
| Navigation targets | http and https only                                                      | `rule-schema.ts`                 |
| Message sender     | Must be this extension (`sender.id`), top frame                          | `service-worker.ts`, `authorize` |
| Activity log       | 200 entries, 100 steps per run, no query strings                         | `storage.ts`, `activity-log.ts`  |

## The options page

A single module-level state (`rules`, `settings`, `activity`, `view`, `draft`)
and a `render()` that rebuilds the page from it. No framework.

- The sidebar is one panel that stays in view while the editor scrolls. Each
  rule shows its name on up to two lines, its first URL pattern, and a "when"
  and a "then" phrase (`describeWhen`, `describeThen`). From six rules on it
  has a filter box, which rebuilds only the list so that typing keeps the
  focus.
- The editor works on a `draft`, a clone of the rule. A draft with unsaved
  edits is never replaced by a storage change, and leaving it asks first.
- A draft is dirty when it differs from the rule as the editor opened it
  (`sameValue`), not when a field was touched, so undoing an edit by hand
  makes it clean again. Save is disabled for a clean draft of a saved rule.
  The switches in the rule list save at once and are not draft edits.
- The URL hash mirrors what is shown (`src/ui/options/route.ts`).
  Rules use `#rule=<id>`, `#new=<pattern>` or an empty hash, and Activity uses
  `#activity`. Script links and transitions to and from Scripts add history
  entries. Automatic selections and rule edits use `history.replaceState`.
- `validateRule` produces the messages shown above the form; the schema is the
  last line of defence behind it.

## Build

`scripts/build.ts` uses `Bun.build`: the two workers and the two pages are
ES modules, the content script is an IIFE because Chrome runs content scripts
as classic scripts. Static files are copied, and the manifest's version and
description come from `package.json`. `src/` is type-checked a second time
without Bun or Node types (`src/tsconfig.json`).
