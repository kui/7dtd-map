# AGENTS.md

Guidance for AI agents working on this repository.

## Checking Your Work

- Run `npm ci` first in a new git worktree. A worktree inside the main checkout
  has no `node_modules` of its own, and Node silently falls back to the main
  checkout's, which may not match this branch's `package-lock.json`.
- While working, run only the tests for what you changed, for example
  `npx vitest run src/test/url-state.test.ts` or
  `npm run e2e -- e2e/index.spec.ts`.
- Run `npm run ci` once, before opening a PR. The pre-commit hook covers lint,
  format, types and affected unit tests, but not e2e. Do not repeat a check that
  passed unless the code changed since. Leave mutation testing to CI unless the
  task is about test quality.
- For a bug that is hard to reproduce, or a change to the build or CI, check as
  much as you need to.
- No check needs the game files. Only the `mise run build` tasks that read
  `tools/vanilla` do, and a new worktree does not have that link either.

## Language

Everything written into the repository or GitHub is in English: code comments,
documentation, commit messages, PR titles/descriptions, issues, and review
comments. This holds regardless of the chat language. When asked in Japanese to
"open an issue", file the issue in English.

## Required Tools

mise is the only tool contributors install outside `npm ci`. Keep it that way
where possible: prefer leaning on mise or Node over adding another one.

## Error Handling: `tools/` and `src/` Differ

- Code under `tools/` parses upstream game data (prefab XMLs, rwgmixer.xml,
  .tts/.nim blobs, etc.). When the schema drifts in a future game version, the
  build must break loudly: throw a descriptive `Error` naming the offending
  file/value on any unknown shape, missing property, or unknown variant, rather
  than dropping, coercing, or defaulting it.
- Runtime code under `src/` is the opposite: degrade gracefully. Tolerate
  missing JSON entries with nullish-coalescing defaults so a partial dataset
  still renders a usable page.
- Failed requests for the site's own assets (label JSON, prefab data, images,
  etc.) are not a case we design for at present. Keep the existing fallbacks,
  but do not add notifications, retries, or consistency handling for them, and
  do not report their absence in reviews or issues. This does not cover map
  files the user imports, or a failed request that breaks later operations.

## The Map Name Is Only a Label

The map name on the 2D map page is the name of the map the user chose last. It
is used only for display and for the file name of the saved PNG. It may differ
from the stored files, for example after a load that fails, stores nothing, or
is interrupted by a reload, or when several tabs are open. Do not add code to
keep them in sync, and do not report a mismatch in reviews or issues. This does
not cover stored map files that are lost, or that do not match what the map
shows.

## Frozen Snapshots in `public/old/`

`public/old/<version>/` (e.g. `a20/`, `v2.6/`) are frozen, self-contained
snapshots of previous major releases. Do not edit them, including refactors,
renames, and style fixes.

The only exception is a major version upgrade: copy the current system into a new
`public/old/<version>/` and edit only the nav / version banner in that new copy's
top-level HTML, in the same commit as the copy.

The pre-commit hook rejects changes to files under `public/old/` that are already
in `HEAD`. A merge without conflicts is not checked, because git does not run the
hook for it. Do not use `git commit --no-verify` unless the user explicitly
instructs it, because it skips the lint, type and test checks too.

## Adding npm Dependencies

- Before hand-writing generic infrastructure (an HTTP server, a parser for a
  standard format, etc.), check whether a widely used package already does it.
  Choosing a package is fine; a hand-rolled version needs a reason.
- Before adding a package, check and state in the PR: its latest release and
  commit dates, open issues about the features you rely on, weekly downloads
  compared with the main alternatives, and its transitive dependency count.
  Prefer the maintained, mainstream option; do not pick an unmaintained one
  because it is smaller.

## PR Descriptions State Only What Was Verified

- Mark a checklist item done, or claim a behavior ("handled by X",
  "returns 404"), only after running something that shows it: a command, a
  request, a test. Put what you ran in the Verification section.
- If something was not verified, or is only partly met, say so explicitly
  instead of checking the box.
