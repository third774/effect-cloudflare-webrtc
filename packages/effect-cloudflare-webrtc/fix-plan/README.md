# Fix plan for the open issues of `effect-cloudflare-webrtc`

The open issues are BUG-34 to BUG-57 in Part 2 of
[`wiki/02-known-issues.md`](../wiki/02-known-issues.md). The Part 1 issues
that are not fully fixed (BUG-07, 11, 14, 16, 20, 21, 22, 24, 29, and the
queue with no time limit) are covered by Part 2 entries. The table "Status
of the Part 1 issues" in 02 gives the mapping.

Each task file is the instructions for one subagent. Each subagent also
reads [`_common.md`](./_common.md). The manager (the main session) starts
the subagents, merges their branches, and edits the wiki.

## Ordering graph

```mermaid
graph LR
  subgraph W1["Wave 1 (parallel)"]
    T01[T01 API body timeout<br/>34]
    T02[T02 Negotiator<br/>39 44 57 34 22]
    T03[T03 Devices<br/>47 48]
    T04[T04 Screen share<br/>49]
    T05[T05 Server path<br/>54]
    T06[T06 AudioSink dispose<br/>51]
    T07[T07 Latest wins<br/>38]
    T08a[T08a Session<br/>35 37]
    T08b[T08b Push/pull state<br/>36 41 45 46]
    T11[T11 React, setter errors<br/>52 53 40-React]
  end
  subgraph W2["Wave 2"]
    T09[T09 Interruptible acquire<br/>42]
    T13[T13 Live tests<br/>56 57]
    T14[T14 Push retry, same transceivers<br/>57]
  end
  subgraph W3["Wave 3"]
    T10[T10 Setters, shared RID<br/>40 43]
  end
  subgraph W4["Wave 4"]
    T12[T12 Observability<br/>55]
  end
  M[M Manager: wiki, 02 status, final checks]
  ENV([live/.env from the person]):::gate

  T02 --> T09
  T08a --> T09
  T08b --> T09
  T02 --> T13
  ENV --> T13
  T07 --> T10
  T09 --> T10
  T01 --> T12
  T02 --> T12
  T03 --> T12
  T08a --> T12
  T08b --> T12
  T10 --> T12
  T11 --> T12
  T04 --> M
  T05 --> M
  T06 --> M
  T12 --> M
  T13 --> T14
  T14 --> M
  classDef gate fill:#fff3,stroke-dasharray: 4 4
```

Why this order:

- `src/effect/client/PartyTracks.ts` and `internal/Session.ts` have most of
  the defects. Wave 1 splits them by region: T07 owns the returned objects,
  T08b owns the push and pull loops, T08a owns the session supervisor. The
  task files say which region each task owns.
- T09 rewrites the acquire step that T08b and T02 also touch, so it waits
  for them. T10 changes the same functions again, and it uses the helper of
  T07.
- T11 and T09 both add tests to `src/tests/plain/react.test.ts`. If T11 is
  not merged when T09 starts, the manager resolves the conflict at the
  merge.
- T12 adds spans and logs in most files, so it runs last.
- T13 changes only `live/`. It can run at any time after T02, when
  `live/.env` exists.

## Tasks

| Task                                        | Bugs                           | Depends on                   | Main files                                                       |
| ------------------------------------------- | ------------------------------ | ---------------------------- | ---------------------------------------------------------------- |
| [T01](./T01-api-body-timeout.md)            | 34 (API)                       | –                            | `RealtimeApi.ts`                                                 |
| [T02](./T02-negotiator.md)                  | 39, 44, 57, 34 (queue), 22     | –                            | `Negotiator.ts`, `errorAction.ts`                                |
| [T03](./T03-devices.md)                     | 47, 48                         | –                            | `DevicePreferences.ts`, `devicePriority.ts`, `ResilientTrack.ts` |
| [T04](./T04-screenshare.md)                 | 49                             | –                            | `Screenshare.ts`                                                 |
| [T05](./T05-server-path.md)                 | 54                             | –                            | `routePartyTracksRequest.ts`                                     |
| [T06](./T06-audiosink-dispose.md)           | 51                             | –                            | `client/sources.ts`, `AudioSink.ts`                              |
| [T07](./T07-latest-wins.md)                 | 38                             | –                            | `Subscribable.ts`, returned objects of `PartyTracks.ts`          |
| [T08a](./T08a-session.md)                   | 35, 37                         | –                            | `Session.ts` (supervisor)                                        |
| [T08b](./T08b-push-pull-state.md)           | 36, 41, 45, 46                 | –                            | `PartyTracks.ts` (loops), `Errors.ts`                            |
| [T09](./T09-interruptible-acquire.md)       | 42                             | T02, T08a, T08b              | `PartyTracks.ts`, `Session.ts`                                   |
| [T10](./T10-setters-and-shared-rid.md)      | 40 (core), 43                  | T07, T09                     | `PartyTracks.ts`, `Session.ts`                                   |
| [T11](./T11-react-and-setter-errors.md)     | 52, 53, 40 (React)             | –                            | `react/index.ts`, `client/PartyTracks.ts` (setters)              |
| [T12](./T12-observability.md)               | 55                             | T01–T03, T08a, T08b, T09–T11 | most files                                                       |
| [T13](./T13-live-verification.md)           | 56, 57 (verify)                | T02, `live/.env`             | `live/*`                                                         |
| [T14](./T14-push-retry-same-transceiver.md) | 57 (the defect that T13 found) | T02, T09, T13                | `Negotiator.ts`, `PartyTracks.ts` (`publishOnce`)                |

Critical path: T08b (or T02) → T09 → T10 → T12. At most 10 subagents run at
the same time (wave 1).

## Coverage

| Issue                                              | Task                               |
| -------------------------------------------------- | ---------------------------------- |
| BUG-34                                             | T01 (body), T02 (SDP calls)        |
| BUG-35, 37                                         | T08a                               |
| BUG-36, 41, 45, 46                                 | T08b                               |
| BUG-38                                             | T07 (API), T10 (internal streams)  |
| BUG-39, 44, 57                                     | T02 (57 also T13 and T14)          |
| BUG-40                                             | T10 (core), T11 (React)            |
| BUG-42                                             | T09                                |
| BUG-43                                             | T10                                |
| BUG-47, 48                                         | T03                                |
| BUG-49                                             | T04                                |
| BUG-50                                             | Deferred (no task)                 |
| BUG-51                                             | T06                                |
| BUG-52, 53                                         | T11                                |
| BUG-54                                             | T05                                |
| BUG-55                                             | T12                                |
| BUG-56                                             | T13 (fix after the result, if any) |
| Other: no test of a negotiated close tried again   | T02 (fake), T13 (real SFU)         |
| Other: `partytracks_session_token_invalid` mapping | M (wiki only, see decisions)       |
| Wiki drift: Q-08 rows, RISK-2, 04 §7               | M, from the task reports           |

## Decisions made for this plan

- **BUG-35:** the Q-08 table wins. A permanent error of session creation
  gives `Failed` immediately. The manager changes the Q-08 decision row in
  06 and the session section of 04.
- **BUG-46:** the poll interval follows PUSH-06 (100 ms).
- **BUG-47:** a deprioritized device goes after the other devices also when
  it is preferred. The stored preference is kept.
- **BUG-48:** after 3 reacquisitions in a row of a track that lived less
  than 10 s, the device counts as failed.
- **BUG-50:** deferred by the person on 2026-12-03. No task changes what a
  `Readable` input that becomes `undefined` does.
- **BUG-54:** the route refuses encoded slashes, backslashes, and dot
  segments with 400 `partytracks_invalid_path`, in all modes.
- **`partytracks_session_token_invalid`:** stays `ReplaceSession`, because
  a new session gets a new token (the usual cause is an expired token). The
  manager changes the Q-08 row "`401` from the proxy route".
- **BUG-36:** a new `SessionFailed` error in the `Failed` state of push and
  pull (a public type change).

## Manager protocol

Setup, one time:

1. Commit the wiki changes and this folder on a new branch
   `fix/integration` from `69879b2` (not on `main`). Nothing is pushed.
2. For each task of a wave: `git worktree add
/Users/kkipp/temp/effect-calls-worktrees/<task> -b fix/<task-file-name>
fix/integration`, then `pnpm install --offline` in the worktree.

For each task:

3. Start one `general` subagent with the model
   `cloudflare-workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1017#high`
   (`deepseek-v4-pro` points to a snapshot that was deprecated on
   2026-11-20). The prompt is:
   "Read `<abs path>/fix-plan/_common.md`, then `<abs path>/fix-plan/<task
file>`. Your worktree is `<dir>`." Nothing else is necessary.
4. Read the report. If it is `Partial` or `Blocked`, answer the subagent
   (same session) or change the task file.
5. Review the diff of the branch (`git diff fix/integration...fix/<task>`):
   owned files only, no `any`/`!`/`as`, a test for each bug that failed
   before the fix.
6. Merge into `fix/integration` with `--no-ff`. Resolve conflicts. Run
   `npx vitest --no-watch`, `npx tsc -p tsconfig.json`, `npx oxlint`, and
   `npx oxfmt --check . "!dist"` on the merge. Fix or send back on failure.
7. Start a task when all its dependencies are merged. Make its worktree
   from the current `fix/integration`.

At the end (M):

8. Apply the wiki changes from the reports. Add "Fixed in `<commit>`" and
   the test names to each entry of Part 2 of 02, and update the status
   table. Change the status line in `wiki/README.md`.
9. Make a new task for each defect that T13 found (BUG-56).
10. Run the browser check (`npm run check:browser`) and the live tests.
11. Remove the worktrees. Ask the person before a merge into `main`.
