# AGENTS.md — Chrome Commander

Rules for any AI agent changing this repository. [`README.md`](./README.md)
describes what the extension does and how the code is laid out.

## Read first

| File                                             | Read it when                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------- |
| [`docs/architecture.md`](./docs/architecture.md) | You need to know how a rule gets from a page load to an action      |
| [`docs/decisions.md`](./docs/decisions.md)       | You are about to change a design, or want the list of unbuilt ideas |
| [`docs/notes.md`](./docs/notes.md)               | Something in Chrome, Bun or the live-Chrome tests behaves oddly     |

Keep them current: a change to how runs, messages or the rule model work
updates `architecture.md`; a settled design question goes in `decisions.md`; a
browser or tooling surprise goes in `notes.md`.

## Package manager

Use **bun** for everything: `bun install`, `bun add`, `bun run <script>`. Do not
use npm, yarn or pnpm. Dependency versions are exact (`.npmrc` sets
`save-exact`).

## Before you call a change done

```sh
bun run check && bun run test:e2e
```

`bun run check` is type-check, lint and unit tests. `bun run test:e2e` builds
the extension and drives it in a real headless Chrome; it is the only tier that
proves a rule acts on a page, so run it for any change under `src/`.

## Commits

Commit straight to `main` and push it; this repository takes no branches or
pull requests. Commit and push only when the user asks.

## TypeScript

- No `any` and no `as` casts; the linter rejects both. Data that crosses a
  boundary — storage, messages, imported files, JSON — is parsed with a valibot
  schema, and the type comes from the schema.
- `src/` is checked a second time without Bun or Node types
  (`src/tsconfig.json`). Code that ships to Chrome must not use them.
- Keep logic that can be tested without a browser out of the entry points
  (`content-script.ts`, `service-worker.ts`, `options.ts`, `popup.ts`). Pass
  the `chrome.*` and timer dependencies in, as `createEngine` and
  `handleTabAction` do.

## Extension rules

1. **The rule model lives in one place.** `src/shared/rule-schema.ts` defines
   conditions, actions and rules. A new condition or action kind also needs:
   evaluation in `src/content/`, a description in `src/shared/describe.ts`, a
   default in `src/shared/defaults.ts`, fields and validation in
   `src/ui/options/`, a row in the README tables, and tests.
2. **Tab actions go through the service worker.** The content script sends only
   a rule id, a run id and an action position; the service worker reads the
   actions from storage and re-checks that the rule is enabled and targets the
   sender's page. It runs the waits from that position and the tab action they
   lead to, because a page that has navigated cannot. Do not add a message
   that carries a URL or an action of its own.
3. **Anything that can re-trigger itself needs a stop.** Navigation and reload
   pass through the loop guard; repeating rules are capped per page. A new
   action that can cause its own rule to match again needs the same.
4. **Every run leaves a trace.** A run's steps reach the activity log as they
   happen (`run-log` messages, and the service worker's own steps), keyed by
   run id, so a run cut short still shows how far it got. A new action logs
   what it did; the log never stores a query string.
5. **Stored rules must stay loadable.** New fields get a default in the schema
   so rules saved by an older version still parse.
6. **Do not widen permissions casually.** The manifest asks for `storage`,
   `tabs` and `userScripts`, with HTTP(S) host access for user scripts, and
   injects one content script. Say why in the commit message if that changes.
7. **Content scripts are classic scripts.** `scripts/build.ts` bundles the
   content script as an IIFE and everything else as ES modules.

## Tests

- Unit tests live in `tests/`, use `bun:test`, and get a DOM from happy-dom by
  calling `registerDom()`.
- The live-Chrome suite is `tests/e2e/extension.e2e.test.ts`, on top of
  `tests/lib/chrome-harness.ts`. The harness launches Chrome with a throwaway
  profile and removes it on close. Never point it at a real profile, and close
  every browser you launch.
- A live-Chrome assertion waits for the state it checks; it never reads right
  after the action that causes it. `docs/notes.md` lists the races this has
  already caused. After fixing a flaky test, run the suite several times.

## Checking a change in the user's own Chrome

`bun run test:e2e` stays the gate. When the user asks to see a change in their
own Chrome, or a bug only shows there, use `scripts/chrome/live.sh` (macOS
only). It drives the unpacked extension through AppleScript:

```sh
bun run build            # The edit hook in .claude/settings.json also builds.
bun run chrome:reload    # Reload the extension; report the build Chrome runs.
bun run chrome:activity  # The latest activity entries, steps included.
```

It tries the fast way first and falls back on its own:

1. **JavaScript from Apple Events** (Chrome's View → Developer → Allow
   JavaScript from Apple Events). The script reads the page's text and prints
   it. `chrome:reload` exits 1 when Chrome runs a different build from `dist/`.
   These scripts run in an isolated world without `chrome.*`, so they read and
   click the rendered page; they cannot call extension APIs.
2. **Window screenshots**, when that setting is off. The script prints the path
   of a PNG; open it and read the version in the lower-left corner, or the
   Activity table. It needs Screen Recording permission for the terminal.
   `CC_MODE=screenshot` forces this path.

Exit code 2 means it could not check. Tell the user why rather than working
around it.

- **Touch only the extension's own pages.** Do not run JavaScript in, reload or
  screenshot any other tab, and never take a full-screen screenshot: it
  captures whatever else the user has open. Window screenshots still show the
  user's tab titles; keep them out of anything you send elsewhere.
- **More than one Chrome process means AppleScript may reach the wrong one**,
  such as an automation browser with its own profile. The script refuses; ask
  the user to close the others, and do not close them yourself.
- **A reload closes every extension tab and cuts off content scripts in open
  pages**; the script reopens the options page. Pages the user has open need a
  refresh before rules apply in them again.
- **Never write to the Chrome profile directory.** To read storage another way,
  copy it to a temporary folder first.

## Comments

Write a comment only for what the code cannot say: a constraint, a browser
quirk, the reason for a surprising choice.
