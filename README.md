# 7DtD Map Renderer

Map renderer for 7 Day to Die.

- https://kui.github.io/7dtd-map/

## Build

Linux, macOS, and Windows are supported.

1. Point the project at your installed copy of the game by creating a
   `tools/vanilla` link at the project root. The path appears in the task
   `sources` globs in `mise.toml`, so it must be a static project-local path,
   not a runtime config file. Pick the command for your OS:

   - **macOS / Linux** (symlink):

     ```
     ln -s "/Users/<UserName>/Library/Application Support/Steam/steamapps/common/7 Days To Die/7DaysToDie.app" tools/vanilla
     ```

     Linux Steam example:

     ```
     ln -s "$HOME/.local/share/Steam/steamapps/common/7 Days To Die" tools/vanilla
     ```

   - **Windows** (directory junction, no admin required). Run from the project
     root in `cmd.exe`:

     ```
     mklink /J tools\vanilla "C:\Program Files (x86)\Steam\steamapps\common\7 Days To Die"
     ```

     Or in PowerShell:

     ```
     New-Item -ItemType Junction -Path tools\vanilla -Target "C:\Program Files (x86)\Steam\steamapps\common\7 Days To Die"
     ```

2. Install [mise](https://mise.jdx.dev/) and
   [activate it in your shell](https://mise.jdx.dev/getting-started.html#activate-mise).
   It installs the Node version pinned in `mise.toml` and runs the build tasks
   defined there. Every command in this README, and the git pre-commit hook,
   assumes a mise-activated shell: `devEngines` in `package.json` makes npm
   (including `npx`) refuse to run on an older Node.

3. Install dependencies and build:

   ```
   mise install
   npm ci
   mise run build
   ```

   `npm ci` also points `core.hooksPath` at `.githooks`, which enables the
   pre-commit hook.

   On a second run each task skips itself when neither its source files nor
   the matched game files have changed since the last run.

## Code lint

```
npm run fix
```

## Run all checks

```
npm run ci
```

This runs `mise run --continue-on-error ci`. Lint, ast-grep, format check, type
check, and unit tests run in parallel, up to mise's `jobs` setting (default 4).
The e2e tests run after them. Every failing check is reported.

## Mutation testing

```
npm run mutation:diff
```

[Stryker](https://stryker-mutator.io/docs/stryker-js/introduction/) breaks the
lines changed since the merge base with `origin/master`, one at a time, and
lists each change that no unit test notices ("Survived" or "NoCoverage"). Pass
another base with `npm run mutation:diff -- <ref>`, or run `npm run mutation` to
cover every file listed in `stryker.config.json`.

Stryker only makes mutants that fit inside the changed lines. After changing one
line of a multi-line expression, such as one operand of an `if` condition, the
expression as a whole is not mutated.

CI runs the same check on pushes to branches other than `master` and writes the
result to the job summary. Surviving mutants do not fail CI: some of them do not
change behavior and need no test.

## Serve pages for development

```
npm run serve
```

Note: You need to use HTTPS for development or access it using "localhost"
because 7dtd-map uses `navigator.storage` which requires
"[Secure Contexts][Secure Contexts]".

[Secure Contexts]: https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts
