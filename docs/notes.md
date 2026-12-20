# Notes: Chrome, Bun and testing

Things learned by running into them. Each one cost time once. Verified against
Chrome 158 and Bun 1.4.0; re-check after a major upgrade of either.

## Chrome extensions

**A navigation destroys the content script, timers and all.** A `click` that
submits a form or follows a link ends everything the script was doing,
silently. Nothing after it runs and no error is raised. Anything that must
outlive the page belongs in the service worker.

**`sender.url` is the address the document loaded with; `sender.tab.url` is the
tab's address now.** After a single-page app calls `pushState`, `sender.url` is
stale and only `sender.tab.url` is right. After a real navigation it is the
other way round: `sender.tab.url` may already be the next page while
`sender.url` still names the one that sent the message. `authorize` accepts a
rule that targets either.

**`sender.tab.url` needs the `tabs` permission** (or a host permission for the
page). Without it the field is missing.

**The Navigation API reaches content scripts.** `navigation`'s
`navigatesuccess` fires in the isolated world for `pushState` and
`replaceState`, which have no other event. `popstate` and `hashchange` cover
the rest.

**`crypto.randomUUID` does not exist on plain-http pages.** A content script
shares the page's secure-context status. `crypto.getRandomValues` is available
everywhere, so run ids are built from that. Extension pages are always secure,
so `randomUUID` is fine for rule ids.

**The service worker is stopped after about 30 seconds idle.** A pending
`setTimeout` does not keep it alive; an extension API call does. The long
sleep in `service-worker.ts` wakes every 20 seconds and makes a trivial call.

**State kept in service-worker variables is lost when it stops.** The loop
guard's counters are in `chrome.storage.session` for that reason.

**Content scripts already in open tabs are orphaned when the extension is
reloaded.** `chrome.runtime.id` becomes undefined and messaging throws. The
content script checks for this and disposes itself. Tabs open before an install
or reload need a page reload before rules apply.

**A rebuild reaches the pages before it reaches the rest.** The options page
and the popup are read from `dist/` each time they open, so a page refresh
shows the new UI. The service worker and the content script stay at the
version Chrome loaded when the extension was last reloaded on
`chrome://extensions`. The result is a new editor saving rules that old code
runs: new fields are ignored and new log features are missing. The build time
in the options page's lower-left corner tells: `chrome.runtime.getManifest()`
returns the manifest Chrome loaded, not the one in `dist/`, so an older time
than `dist/manifest.json`'s `version_name` means the extension needs a reload.
An activity entry with an empty `runId` is another sign of it. So the options
page compares the two when it opens (`fetch` of the extension's own
`manifest.json` reads the file on disk) and calls `chrome.runtime.reload()`
when they differ. A store install never differs, so it never reloads. The
reload closes every open extension page, the options tab included.

**AppleScript reaches one Chrome process, and not always yours.** With an
automation browser running alongside (its own `--user-data-dir`), `tell
application "Google Chrome"` went to that one. JavaScript it runs through
`execute javascript` lands in an isolated world: the DOM is shared, but
`chrome.*` is missing and page globals are not visible, and only a synchronous
result comes back. A tab list walked while a reload closes a tab throws an
invalid-index error, and `sips` ignores `--cropOffset`.

**`onInstalled` also fires on every reload of an unpacked extension.** It is
used to seed the example rule and to rewrite the activity log in the current
format.

**Content scripts are classic scripts.** No `import` at the top level, so the
bundle is an IIFE.

**A message sent during `pagehide` usually arrives, but it is not guaranteed.**
The "page was unloaded" log step is a best effort; the `unfinished` state of
the entry is what the UI relies on.

**The response to `runtime.sendMessage` may have nobody listening.** After a
tab action the page is gone. Calling `sendResponse` then is harmless.

**`minimum_chrome_version` is 123** because the CSS uses `light-dark()` and
`field-sizing: content`.

**A service worker can use a file handle a page stored in IndexedDB.**
`queryPermission`, `getFile` and `createWritable` all work there (checked in
headless Chrome with an origin-private file, which is always granted).
`FileSystemObserver` exists in pages but not in the service worker, so the
worker checks the file on tab and window events instead.

**A picked file's grant ends when the last extension page closes**, unless
the user picks **Allow on every visit**. Checked on Chrome 158: with "Allow
this time", closing and reopening the options page brought back
`needs-permission` every time. Chrome offers the three-way prompt to a
`chrome-extension://` origin too, when **Allow access** calls
`requestPermission` on the stored handle; after "Allow on every visit" the
prompt stopped coming back, even across an extension reload. That choice
writes the origin to the profile's `file_system_access_extended_permission`
preference (`setting: 1`), which was empty before.

**The pickers are out of reach of the live-Chrome tests.** They are native
dialogs. The tests put an origin-private file's handle where a picked one
would go, and replace `window.showDirectoryPicker` with one that answers with
the origin-private folder, which needs no permission.

**`move()` renames a picked file in place since Chrome 111, but not with
access to the file alone.** Chrome's `GetRenamePermission` wants write access
to the new path: a grant on the folder covers it, a grant on the file does
not. `kFileSystemAccessRenameRequiresParentWritePermission` is on by
default, with `kOnlyInHomedir` off, so a recent click no longer helps either.
On Chrome 158, a file linked through the open picker failed with
`NotAllowedError`. So a file made with **New file…** keeps its folder and is
renamed in place, after a check that the new name is free (a folder grant
also lets `move()` overwrite). A file linked on its own is "renamed" through
the save window instead, opened in its folder (`startIn: handle`): the rules
are written to the file picked there, and the old one goes with `remove()`,
which needs write access to the file only. Picking the linked file itself in
that window may empty it, so its text is put back. In the origin-private
folder the tests use, every rename is allowed.

**A test that unlinks the file must take the sync's lock.** The service worker
may be syncing the last test's file; removing the keys outside the lock lets
that sync store the link again.

## Reading an installed copy's storage

Useful when a rule misbehaves on a real profile and the question is what is
actually stored.

- An unpacked extension's id is the SHA-256 of its absolute path, first 32 hex
  digits, with `0-9a-f` mapped to `a-p`.
- Its `chrome.storage.local` is a LevelDB directory at
  `<profile>/Local Extension Settings/<id>/`.
- Chrome holds a lock on it, but the `.log` file can be copied and read. It is
  a journal: every write to `rules` and `activity` appears in order, as plain
  JSON, so it also shows how a rule changed over time.

Treat that data as private. Read a copy, never the live files, and delete the
copy afterwards. The journal can hold whatever an older version logged.

## Driving Chrome in tests

**Allow User Scripts starts off in a fresh profile.** The script test opens
the extension's Chrome details page in the throwaway profile, clicks the
inner `cr-toggle` (clicking the row itself has no effect), waits for the
checked state and opens a fresh options page. A context that saw an
unavailable `chrome.userScripts` can keep that value after the toggle changes.

**Chrome checks the query when matching a user script.** A pattern ending
in `/form` skipped `/form?secret=hidden` in the live test. Use `/form*` when
the pattern should allow any suffix, including a query.

**Branded Chrome ignores `--load-extension`.** The harness installs the built
extension with the DevTools command `Extensions.loadUnpacked`, which Chrome
accepts only over `--remote-debugging-pipe`, and only with
`--enable-unsafe-extension-debugging`. The pipe carries NUL-separated JSON:
commands on fd 3, replies on fd 4.

**Every launch gets a throwaway profile** and removes it on close. Never point
the harness at a real profile.

**The options page is the test's window into storage.** Evaluating in that tab
gives access to `chrome.storage` and to the real UI. `chrome.action.openPopup()`
opens the real popup as its own target.

**`--headless=new` runs extensions**, service worker included.

**A real mouse drag works in headless Chrome.** `browser.drag()` sends
`Input.dispatchMouseEvent` press, moves and release, and Chrome turns them into
native `dragstart`, `dragover` and `drop`. The pointer has to travel in several
steps before Chrome starts a drag. Prefer this over synthetic `DragEvent`s,
which pass even when a native drag would never begin.

**A row is draggable only while its grip is held.** `draggable` is set on
`pointerdown` on the grip and cleared on `dragend`. A permanently draggable row
would stop text in its inputs from being selected with the mouse.

### Races that produced flaky tests

Each of these passed most of the time before it was fixed.

- **Reading the log right after the effect.** A tab closes a moment before its
  log entry is closed, and an entry now exists (as `unfinished`) before its run
  ends. Wait for the entry to settle (`settledActivity()`), not for it to
  exist.
- **Asserting after `location.reload()`.** The old document is still there for
  a moment and satisfies the assertion. Set a mark on `window` before
  reloading; it dies with the old document, so a match means the new one.
- **Evaluating in a tab that has just opened.** `document.body` can still be
  null. Use optional chaining or wait.
- **The first test after launch.** The options page can render before the
  service worker has seeded storage. Wait for the seed.
- **Clearing the log while the previous test's run is still being logged.**
  The entry lands in the next test's log. `seed()` waits for the newest entry
  to settle before it clears.
- **Seeding in two writes.** A page could see the rules without the settings.
  Seeding is one `storage.set` call.

When a live-Chrome test fails once, run the suite several times before calling
a fix done.

## Bun

**`pathIgnorePatterns` in `bunfig.toml` also applies to a file named on the
command line.** `bun test ./tests/e2e/x.e2e.test.ts` finds nothing while the
pattern excludes it. `test:e2e` passes its own `--path-ignore-patterns` to
replace the list.

**Use `node:child_process` to spawn Chrome with extra pipes.** It gives the
`stdio` array with fds 3 and 4 that the debugging pipe needs.

**`happy-dom` is close but not Chrome.** `innerText`, layout and navigation
differ. Anything that depends on them is covered in the live-Chrome suite, not
only in unit tests.

## TypeScript and lint

- `exactOptionalPropertyTypes` is on. To leave an optional property out, spread
  it conditionally (`...(value && { key: value })`).
- `as const` is allowed; every other `as` is rejected, and so is `any`.
- Test helpers that build rules take the schema's input type (`RuleInput`), so
  a test can leave out fields that have defaults. Code that reads rules uses
  the output type (`Rule`), where every field is present.
- A function that returns a promise without awaiting anything must not be
  `async` (`require-await`); return `Promise.resolve(...)`.
