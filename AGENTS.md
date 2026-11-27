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
6. **Do not widen permissions casually.** The manifest asks for `storage` and
   `tabs`, and injects one content script. Say why in the PR if that changes.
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

## Comments

Write a comment only for what the code cannot say: a constraint, a browser
quirk, the reason for a surprising choice.
