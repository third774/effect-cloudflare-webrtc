# Rules for each fix task

Read this file first, then your task file. Your task file has priority if
the two files do not agree.

## Where you work

- The manager gives you a worktree directory in your prompt, for example
  `/Users/kkipp/temp/effect-calls-worktrees/T03`. It has its own branch
  (`fix/T03-...`). Do all edits, tests, and commits there.
- The package is `packages/effect-cloudflare-webrtc` inside that worktree. All
  paths in the task files are relative to that package, unless they start
  with `/`.
- Do not edit `/Users/kkipp/temp/effect-calls` (the main checkout). Other
  agents work in other worktrees at the same time. Do not touch them.
- Do not push. Do not change other branches. Do not run `git reset --hard`,
  `git clean`, or `git checkout -- <file>` on work that is not yours.

## What to read

- The bug text: Part 2 of
  `/Users/kkipp/temp/effect-calls/packages/effect-cloudflare-webrtc/wiki/02-known-issues.md`
  (read it from this absolute path; your worktree can have an older copy).
  Search for the heading `#### BUG-nn`.
- The line numbers in that page refer to commit `69879b2`. Your branch can
  have other changes, so find the code by its content, not by its line
  number.
- The design is in `wiki/` (01 behavior IDs, 04 Effect API, 05 plain API,
  06 decisions). The task file says which sections apply.
- Effect is version 4.2.0. Do not guess an API. Read its source in
  `node_modules/effect/src/` (for example `Stream.ts`, `Scope.ts`,
  `RequestResolver.ts`) before you use a function.

## Which files you can change

- Change only the files in "Files you own" of your task. Other tasks change
  the other files at the same time, and the manager merges the branches.
- You can add helpers to `src/tests/fakes/*` and `src/tests/helpers.ts`, but
  only add. Do not change or remove what is there. Say each addition in your
  report.
- Do not edit `wiki/`. If the wiki must change, write the change in your
  report (page, section, old text, new text). The manager edits the wiki.
- If the fix needs a change to a file that you do not own, stop and say why
  in your report. A small, additive change (one new export, one new union
  member) is permitted if you say it in your report.

## Code rules

- No `any`, no non-null assertion (`!`), no type assertion (`as Type`).
- Model states with tagged unions. Parse inputs at the boundary.
- Keep the style of the nearby code: deep imports (`effect/Effect`),
  `Effect.gen`, the same naming, the same comment density. Comments are
  short, plain English sentences, and only where the code does not explain
  itself.
- When you change a behavior, remove the comments, tests, and docs that
  describe the old behavior. Do not add text that says the old behavior is
  gone.
- Do not change public API names or types unless your task says so. If your
  task permits a public change, update the JSDoc and name the change in your
  report.

## Tests

- Use `@effect/vitest` (`it.effect`) and `TestClock`, like the tests that
  are there. Use the fakes in `src/tests/fakes/`.
- Each new test name starts with the bug ID, for example
  `"BUG-47 a preferred device that failed is ranked last"`. Keep existing
  behavior IDs (`PUSH-06`, `SESS-12`) if a test covers one.
- Write the test first and run it on the code before your fix. It must fail
  for the reason in the bug text. Say in your report that you saw it fail.
  If you cannot make it fail, stop and report: the bug text can be wrong.
- Do not delete or weaken an existing test to make it pass. If an existing
  test asserts the defect, change the assertion to the correct behavior and
  say it in your report.

## Checks before you finish

Run these in `packages/effect-cloudflare-webrtc` of your worktree. All must pass.

```sh
npx vitest --no-watch
npx tsc -p tsconfig.json
npx oxlint
npx oxfmt <each file you changed>
```

If the worktree has no `node_modules`, run `pnpm install --offline` at the
root of the worktree one time.

## Commit

- Commit on your branch. Message: `fix(effect-cloudflare-webrtc): BUG-nn <short
summary>`. One commit for each bug is good. One commit for the task is
  also permitted.
- Do not commit files outside "Files you own", except fakes and helpers as
  described above.

## Report

Your last message is your report to the manager. Use this form:

```text
Status: Done | Partial | Blocked
Branch: fix/Txx-...  Commits: <sha> <subject>, ...

For each bug:
  BUG-nn: what changed (files), test names, "the test failed before the fix: yes/no"

Deviations from the task file, and why:
Wiki changes needed: page, section, old text -> new text
Notes for other tasks (shared code you changed, new exports, risks):
Checks: vitest N/N pass, tsc clean, oxlint clean, oxfmt run
```

If you are blocked, or the task needs a design decision that the task file
does not make, stop and report. Do not make a large API change to get
around the problem.
