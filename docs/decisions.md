# Decisions

Choices that are not obvious from the code, with the reason for each, and the
ideas that were considered and not built. Add to this file when a change
settles a question that someone would otherwise ask again.

## Rule model

**Several URL patterns live in one string, one per line.** The field is still
`urlPattern`. A glob or a regular expression cannot contain a newline, so the
split is unambiguous, and every rule saved before the change keeps working with
no migration. An array would have been the cleaner type, at the cost of
rewriting stored rules and exported files.

**AND and OR are a `join` on each condition, not nested groups.** A flat list
with a connector per row covers "any of these groups, all within a group",
which is every combination a rule has needed so far, and it keeps the editor to
one row per condition. AND binds first, as in most languages. Old rules have no
`join` and default to `and`, which is what they meant.

**Reordering conditions moves the tests, not the joins.** The AND and OR
belong to the positions between rows. If a join travelled with its row,
swapping the two halves of `a OR b` would produce `b AND a`, because the row
that becomes first loses its join and the other gains the default.

**"When to check" and "how often to run" are separate fields.** `trigger`
(`load` or `match`) answers the first; `runMode` (`once` or `every-match`)
answers the second and applies to `match` only. The editor shows `runMode` as a
checkbox under "On rule match".

**"Check every" is a throttle, not a timer.** A watched page is checked when
its DOM changes, at most once per interval. All three condition kinds read the
DOM, so a MutationObserver sees everything a timer would, and an idle page
costs nothing. The one thing it cannot see is a visibility change that comes
from CSS alone, with no DOM change.

**"On page load" defaults to "when the HTML is ready".** That is the moment
Tampermonkey uses when a script gives no `@run-at`. "Fully loaded" can be
seconds later on a page with slow images; "as soon as loading starts" sees no
content and is only useful for rules with no conditions.

**A duplicated rule starts switched off.** Two identical enabled rules would
both run on the same page.

## Running

**Waits that lead to a tab action run in the service worker.** The real case:
a rule that clicks a confirmation button, waits half a second, and closes the
tab. The click submits a form, the page navigates, the content script dies in
the middle of the wait, and the tab never closes. Running the tail outside the
page is the only place it can finish.

**A request is authorized once, before the waits.** After a wait the tab is
often on a page the rule does not target, which is the point of the feature.
The rule and the master switch are checked again after waiting, so switching
either off still stops it.

**A wait followed by a page action is not handed over.** The service worker
cannot click. Such a run stops if the page goes away, and the log shows it as
unfinished.

**Messages carry positions, never actions.** A compromised page could forge a
message, so the service worker treats the content script as untrusted: it reads
the action from storage and re-checks the rule against the sender's URL.

## Activity log

**Steps are written as they happen, not at the end of a run.** The runs that
need debugging are the ones that never reach their end. A summary sent on
completion would be missing in exactly those cases.

**No query strings or fragments are stored.** A sign-in callback URL carries a
one-time code and a state token in its query. The first version logged full
URLs, and such a code did end up in local storage. Rules still match against
the full URL; only the log is trimmed.

**Only the service worker writes the log.** One writer and one queue keep
concurrent runs from overwriting each other.

## Options page

**The hash uses `replaceState`.** Clicking through rules should not fill the
Back button's history. The cost is that Back does not step between rules.

**A new, unsaved rule has no hash.** It has no stored id to return to, so a
reload goes back to the list.

**No UI framework.** The two pages are small; `h()` in `src/ui/dom.ts` and a
full re-render are enough, and nothing ships that the pages do not use.

## Permissions

**`tabs` rather than `activeTab`.** Two things need the tab's URL: the popup,
to list the rules for the current page, and the service worker, whose
`sender.tab.url` is the only address that follows a single-page app. `activeTab`
does not cover the second.

**One content script on `<all_urls>`.** A user-written URL pattern can name any
site, so the script has to be present everywhere. It stays idle, with no
observer, unless an enabled rule targets the page.

## Tooling

**The live-Chrome suite has no browser-automation dependency.** Chrome is
driven directly over `--remote-debugging-pipe` from Bun
(`tests/lib/chrome-harness.ts`). See [`notes.md`](./notes.md) for why the pipe
is required.

**No `any` and no `as`.** Types come from valibot schemas at every boundary,
which is also what keeps stored data from older versions safe to read.

## File sync

**The File System Access API, not native messaging or `chrome.storage.sync`.**
It needs no new permission and no helper program, and it reaches a file the
user chooses, such as one in a folder both profiles can see. `storage.sync`
would only share rules between profiles signed in to the same Google account.

**The service worker syncs, not only the options page.** The other profile's
changes should arrive without opening the options page. A handle stored in
IndexedDB works in the worker as long as Chrome still grants it; when it does
not, the worker sets `needs-permission` and waits for a click in the options
page.

**Three-way, against the last agreed rules.** Without a base, an edit on one
side and a deletion on the other look the same as a rule that one side never
had. The base is stored per profile, so each profile merges from what it last
saw.

**Conflicts stop the sync rather than pick a winner.** Rules carry no edit time
to compare, and losing a rule silently is worse than asking.

**Merging adopts the file's id for a rule that differs only in its id.**
Export and import give rules new ids, so two profiles that shared rules that
way would otherwise get every such rule twice.

**A file this version cannot fully read is never written.** Writing it back
would drop the rules it rejected.

**A new file is a folder and a name, not the save dialog.** The save dialog
suggests the same name in every profile and replaces a file after one click,
so a second profile could overwrite the first one's file. Picking a folder
lets the extension check the name and offer to sync with a file already there.

**One section for everything between rules and a file.** Import and Export
sat in a row of their own above the sync controls, four file buttons with
nothing saying how they differ. They now close the **Rules file** section,
under the file that stays in sync, as **Import from file…** and **Download a
copy** after "Or copy rules once, without syncing:". A bare "One-time copy"
label read as a button that did nothing, and did not say what was copied.

**One button per sync state; the rest under More.** The rule list's column is
300 to 400 px wide, where four buttons wrap into two rows and the one that
matters is lost among them. Each state shows the button that moves it on, as
the primary one when the sync is stuck. Rename and Stop syncing are rare and
go in a menu. Sync now joins them where another button leads and a sync by
hand can still help, and is left out where it cannot (`needs-permission`).

**The menu is a popover, not a `role="menu"`.** A list of buttons reached
with Tab needs no script. A menu role would promise arrow keys and typeahead
that two or three items do not need.

## Considered, not built

From a look at how Tampermonkey lets a user script say when and where it runs.

| Idea                                     | Tampermonkey equivalent      | Note                                                       |
| ---------------------------------------- | ---------------------------- | ---------------------------------------------------------- |
| Exclude patterns                         | `@exclude` (wins over match) | Could be lines starting with `!` in the URL patterns field |
| Run inside iframes                       | absence of `@noframes`       | Needs `all_frames`, and a frame-aware `authorize`          |
| Limit a rule to normal or incognito tabs | `@run-in`                    |                                                            |
| Run a rule by hand from the popup        | `@run-at context-menu`       | Also useful for testing a rule without reloading the page  |
| "When the body exists" as a load moment  | `@run-at document-body`      | Between "starts loading" and "HTML ready"                  |

Other open ideas:

- Poll on a timer for conditions that depend on CSS-only visibility changes.
- Drag to reorder actions too. They have Up and Down buttons today;
  `reorder.ts` and the grip in `rule-editor.ts` would carry over.
- Link from a popup activity entry to its run in the options page
  (`#activity=<run id>`).
- Actions that need the service worker to act on the page after a navigation,
  such as "wait, then click on the next page". Today that takes a second rule.
