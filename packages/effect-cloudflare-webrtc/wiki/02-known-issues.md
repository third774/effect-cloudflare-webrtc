# 02 Known issues

This page has two parts:

- [Part 1](#part-1-the-rxjs-implementation): issues in the RxJS
  implementation (BUG-01 to BUG-33). The new version must not copy them.
- [Part 2](#part-2-effect-cloudflare-webrtc): issues in `effect-cloudflare-webrtc`
  (BUG-34 and higher). They are open until they are fixed.

Confidence:

- **Sure**: the code shows the defect directly.
- **Likely**: the defect follows from the code, but it depends on browser or
  SFU behavior that was not tested.
- **Hazard**: not a defect in all conditions, but a design weakness.

## Part 1: the RxJS implementation

These issues were found by reading `packages/partytracks/src` at commit
`f0a2e97`.

Only BC-11 (the swallowed content error) was confirmed with a test script.
All other entries come from code reading.

### Client: session and API

#### BUG-01 `History` does not give the entry to listeners (Sure)

`History.ts:49` dispatches `new CustomEvent("logentry")` with no entry. The
listener type says that `event.entry` exists. It is always `undefined`.

#### BUG-02 `maxApiHistory` default is not applied (Sure)

`PartyTracks.ts:120` passes `config.maxApiHistory`, not the value with the
default. Without the option, the limit is infinite, not 100. The history grows
without limit.

#### BUG-03 Each response must be JSON, and the status is not examined (Sure)

`PartyTracks.ts:205` calls `response.clone().json()` for each response. A
`401 unauthorized` text response from the server route, or an HTML error page,
gives a `SyntaxError`. The HTTP status is never examined. `sessions/new` does
not examine `errorCode`, so a failed request can give a session with
`sessionId: undefined`.

#### BUG-04 The ICE server request does not use the shared fetch (Sure)

`PartyTracks.ts:763` calls `fromFetch` without `fetchImpl`. Thus the
`generate-ice-servers` request has no `config.headers`, no `apiExtraParams`,
no `redirect: "manual"`, and no history entry.

#### BUG-05 A cross-origin `prefix` does not work with the session lock (Likely)

The documentation permits a full URL for `prefix`. The requests do not set
`credentials: "include"`, and the cookie is `SameSite=Strict`. The browser
does not store or send the session cookie. With `lockSessionToInitiator`, each
request after `sessions/new` gets `401`.

#### BUG-06 `sessionError$` never emits (Sure)

`PartyTracks.ts:133` catches errors of `session$`. But `session$` retries
forever, so it never fails. The application cannot see session errors or
reconnects.

#### BUG-07 Reconnect has no effective backoff (Sure)

The retry counter resets when a session is emitted (`resetOnSuccess`). A
session is emitted when the peer connection is constructed, before it is
connected (SESS-06). If each new connection fails, each retry uses the first
delay (250 ms). Each retry makes a new SFU session.

#### BUG-08 `peerConnectionState$` has no initial value (Sure)

It emits only on a change event. A subscriber gets nothing until the first
change. After a reconnect, the state of the new connection is not emitted
until it changes.

#### BUG-09 `transceiver$` keeps each transceiver forever (Sure)

`PartyTracks.ts:98` uses a `ReplaySubject` with no buffer limit. Each
transceiver (and its peer connection) stays in memory for the life of the
`PartyTracks` instance. Each new subscriber gets all old transceivers, also
those of closed sessions.

### Client: push and pull

#### BUG-10 An option stream that has not emitted blocks the push or pull (Sure)

`PartyTracks.ts:325` and `:534` use `withLatestFrom`. If `sendEncodings$` or
`preferredRid$` has no value when the session arrives, the event is dropped.
The push or pull does not start until the session changes.

#### BUG-11 Failures are not shown to the application (Hazard)

Push and pull retry forever (NEG-06). There is no error output and no state
output. A permanent failure (for example `401`, or a track that does not
exist) looks the same as "not ready yet".

#### BUG-12 A failed pull request does not retry (Sure)

`PartyTracks.ts:481`: the promise chain of the pull has `.then` but no
`.catch`. When the bulk request rejects (network error, `errorCode`, failed
renegotiation), the subscriber gets no error. The retry does not start and
the pull stops forever. There is also an unhandled promise rejection.

Only two paths retry: "Missing Track Info" and a transceiver timeout.

#### BUG-13 The wait for sent data has no time limit (Hazard)

`waitForTransceiverToSendData` polls forever. If the track sends no data (for
example a muted source that is not a partytracks fallback track), the metadata
is never emitted and nothing is reported.

#### BUG-14 `replaceTrack` and `setParameters` results are ignored (Sure)

`PartyTracks.ts:371` and `:376`: the promises are not awaited and not caught.
A rejection is an unhandled rejection. Also:

- `replaceTrack` is skipped with no report when `sender.transport` is `null`.
- The last `sendEncodings` value is applied again on each later emission (each
  track replacement and each new metadata).

#### BUG-15 Old values are emitted again after a reconnect (Sure)

`push` and `pull` use `combineLatest` with the session. When the session is
replaced, `combineLatest` emits one time with the old metadata (old
`sessionId`) or the old track (from the closed connection), before the new
value is ready. The application gets a duplicate of a value that is not valid
any more. During the reconnect, the application cannot know that the track is
not available.

#### BUG-16 Only one transceiver is stopped for each close batch (Likely)

`BulkRequestDispatcher` uses the callback of the first caller for the full
batch. In `#closeTrackInBulk`, that callback closes over one `transceiver`.
`transceiver.stop()` is called only for the first entry. The other entries
are sent to the SFU but are not stopped locally before the offer. This is the
condition that CLOSE-03 wants to prevent.

The same closure also holds the `peerConnection` and `sessionId` of the first
caller. Entries of different sessions in one batch would use the wrong
session.

#### BUG-17 Batch overflow can send an empty batch (Likely)

`Peer.utils.ts:40-76`: when the batch limit is reached, a new batch starts,
but the timer of the old batch sets `#currentBulkResponse = null` when it
fires. A request that arrives between the two timers makes a second promise
and a second timer for the same batch array. One timer gets all entries. The
other gets an empty array and calls the API with no tracks.

#### BUG-18 The transceiver wait leaks and rejects with no error (Sure)

`resolveTransceiver` (`PartyTracks.ts:646`): the timer is never cleared, the
`track` listener is not removed after a timeout, and the rejection value is
`undefined`. When `requiresImmediateRenegotiation` is `false`, no `track`
event occurs and each pull fails after 5 s.

#### BUG-19 Two pulls of the same track share one transceiver (Likely)

If two different `pull` calls ask for the same `sessionId` and `trackName`,
the two entries match the same response track and the same `mid`. When one
pull is closed, the track of the other pull is closed too.

#### BUG-20 The `preferredRid` update is not safe (Sure)

`PartyTracks.ts:581`: the request is not awaited, not caught, and the
response is not examined. The last value is also sent again after each
re-pull, although the pull request already included it.

#### BUG-21 Close is skipped when the connection is not `connected` (Likely)

`#closeTrackInBulk` returns when `connectionState !== "connected"`. This
includes `new`, `connecting`, and a temporary `disconnected`. If the
connection recovers, the track stays open on the SFU and the transceiver
continues to send.

A push that is unsubscribed before its `mid` is set is also never closed.

#### BUG-22 The close response is not examined (Sure)

`PartyTracks.ts:638`: if the response has an error and no
`sessionDescription`, `new RTCSessionDescription(undefined)` throws. The
promise is not caught. The peer connection stays in `have-local-offer`.

#### Per-track errors in a push response are ignored (Sure, part of BUG-11)

In a push, when the response has a top-level `errorCode`, the answer is not
applied, but the tracks are returned. A track entry with its own `errorCode`
is emitted as good metadata.

### Client: devices

#### BUG-23 `devices$` can emit an empty list or fail (Sure / Likely)

`resilientTrack$.ts:38-53`:

- (Sure) When `navigator.permissions.query` is not available, the code merges
  `of([])`. This emits an empty device list synchronously, before the real
  list. `resilientTrack$` then fails immediately with `DevicesExhaustedError`.
- (Likely) When `permissions.query({name: "camera"})` rejects (browsers that
  do not know that permission name), the rejection is not caught. `devices$`
  fails, and each consumer fails.

#### BUG-24 The deprioritized list filters are inverted (Sure)

`deviceManager.ts:106` and `:113` keep the entries that match the device. The
intent is to remove them.

- `deprioritizeDevice` drops all other deprioritized devices.
- `setPreferredDevice` keeps the selected device in the deprioritized list and
  drops all others.

Deprioritized entries also have no expiry.

#### BUG-25 The sort comparator is not consistent (Sure)

`deviceManager.ts:59-65` returns `-1` when `b` is a virtual device, and does
not examine `a`. The result depends on the sort algorithm of the browser.

#### BUG-26 `activeDevice$` can be `undefined` and can be out of date (Sure)

The type is `MediaDeviceInfo`, but the value is `undefined` when the list is
empty. `activeDeviceId$` is not reset when the track is released.

#### BUG-27 Transformations run two times (Sure)

`enabledContent$` is not shared. `broadcastTrack$` and `localMonitorTrack$`
each subscribe to it. With `keepSourceAlive` or a monitor subscriber, each
transformation (for example a background blur) runs two times.

#### BUG-28 The `transforms` option of `createMicrophoneSource` and `createCameraSource` is ignored (Sure)

`getDevices.ts:60` reads the option into `_transforms` and does not pass
it to `makeTrackSource`. Also, a caller `onUnconstrainedDeviceSelection`
replaces the internal handler and stops PREF-09.

#### BUG-29 The audio sink keeps old tracks (Sure)

`audioSink.ts:44`: when `track$` emits a new track, the old track stays in
the `MediaStream` until unsubscription. The rejection of `play()` (autoplay
policy) is not caught.

#### BUG-30 A device list change always interrupts the active track (Hazard)

See ACQ-09. Each change of the list of that kind stops the active track and
calls `getUserMedia` again, also when the active device is still the best
device. A device failure also changes the list (PREF-03) and starts again
from the top.

A track that becomes muted (for example a phone call, or a Bluetooth
disconnect) is detected only when the page becomes visible again (ACQ-10).

### Server

#### BUG-31 The proxy forwards all client headers and drops some bodies (Sure)

`routePartyTracksRequest.ts:78` forwards all request headers to the Realtime
API. This includes `Cookie` (thus also the session JWT and cookies of other
applications on the same origin). A request with `Transfer-Encoding` and no
`Content-Length` loses its body.

#### BUG-32 Session lock weaknesses (Sure)

- The SFU app token is also the JWT signing key.
- The JWT has no expiry.
- Each reconnect sets one more cookie. The cookies are never removed. A tab
  with an unstable network sends a `Cookie` header that grows without limit.
- The response is made with `{...createdSessionResponse}`. A `Response`
  spreads to nothing, so the status of the upstream response is lost.
- When the upstream request fails, a JWT for `sessionId: undefined` is
  signed.

#### BUG-33 `process.env.NODE_ENV` in a default parameter (Likely)

`routePartyTracksRequest.ts:65` reads `process.env.NODE_ENV`. In a runtime
with no `process` global and no bundler replacement, this throws a
`ReferenceError` for each request. The security default also depends on a
build variable.

### Other

- `trackIsHealthy` has `TODO` notes for real content checks (silent audio,
  black video). They are not implemented.
- `fetchWithRecordedHistory` calls `JSON.parse` on each string body.
- The negotiation queue has no time limit for a task. A `fetch` that does
  not return stops all negotiations of the instance.
- An offer can contain media sections of transceivers that are not in the
  track list of the request (a transceiver added while a different batch is
  in the queue). The SFU behavior for this condition is not known.

## Part 2: effect-cloudflare-webrtc

These issues were found in a review of `packages/effect-cloudflare-webrtc` at
commit `69879b2` on 2026-12-02. Four reviewers compared the code with this
wiki. A separate check of the source confirmed each entry. "Probe" means that
a test script outside the repository also showed the defect. Line numbers
refer to commit `69879b2`. Paths are relative to `packages/effect-cloudflare-webrtc`.

Each fixed entry starts with "Fixed in `<commit>`" and the names of the tests
that cover it. BUG-50 is deferred. BUG-56 was examined on a real SFU and is
not a defect.

### Status of the Part 1 issues

The review found that these Part 1 issues were not fully fixed. The Part 2
entries in the last column completed them. All other Part 1 issues are fixed,
and each one has a test with its ID in the name.

| Issue                           | Status                                                     | Completed by                                   |
| ------------------------------- | ---------------------------------------------------------- | ---------------------------------------------- |
| BUG-07                          | Fixed                                                      | BUG-37                                         |
| BUG-11                          | Fixed                                                      | BUG-35, BUG-36, BUG-39, BUG-52                 |
| BUG-14                          | Fixed                                                      | BUG-40, BUG-52                                 |
| BUG-16                          | Not a defect (live test on a real SFU)                     | BUG-56                                         |
| BUG-20                          | Fixed                                                      | BUG-40, BUG-43, BUG-52                         |
| BUG-21                          | Fixed, and the side effect is removed                      | BUG-42                                         |
| BUG-22                          | Fixed                                                      | BUG-44, and the tests in [Other](#other-1)     |
| BUG-24                          | Fixed                                                      | BUG-47                                         |
| BUG-29                          | Fixed, except a plain input that changes back to undefined | BUG-51. The rest is BUG-50, which is deferred. |
| Other: queue with no time limit | Fixed                                                      | BUG-34                                         |

### Effect client: session and API

#### BUG-34 The request time limit does not include the response body (Sure, probe)

Fixed in `6efc6e3` (the response body) and `2d73d86` (the browser SDP calls and `replaceTrack(null)`). Tests: `BUG-34 a createOffer that does not end releases the queue`, `BUG-34 a replaceTrack(null) that does not end does not block the close`, `BUG-34 a response body that does not end times out`, `BUG-34 a slow body inside the time limit succeeds`.

`src/effect/client/RealtimeApi.ts:182-202`: `Effect.timeoutOrElse` wraps
only `client.execute`. The body is read later, at `:205`, with no time limit.
`execute` ends when the headers arrive.

If a server or a proxy sends the headers and then stops, the request never
ends. The request holds the negotiation queue of the session
(`src/effect/client/internal/Negotiator.ts:120`, `:196`, `:287`, `:387`). All
later pushes, pulls, updates, and closes of that session stop. The session is
not replaced, because no error occurs. 04 says that each API request has a
time limit.

Also (Hazard): the browser calls `sdp(...)` (`Negotiator.ts:126-127`) and
`replaceTrack(null)` (`Negotiator.ts:420-422`) run in the queue with no time
limit.

Related: Part 1, Other (the queue has no time limit).

#### BUG-35 Session creation does not use the error table (Sure, probe)

Fixed in `215aab3`. Tests: `BUG-35 a 503 of sessions/new is tried again`, `BUG-35 a not_found of the ICE server request gives Failed`, `BUG-35 after Failed and the idle time, a new push starts a new session`, `BUG-35 an unauthorized sessions/new gives Failed`.

`src/effect/client/internal/Session.ts:254-261` changes each `ApiError` to a
session end with `stable: false`. The retry at `:292-301` uses only the
`sessionRetry` schedule. It never calls `errorAction`.

Thus a permanent error from `sessions/new` or `generate-ice-servers`
(`unauthorized`, `not_found`, `invalid_params`) is tried again forever with
the default policy. The Q-08 table says "No retry. The state is `Failed`." A
probe with a `401 unauthorized` response made 7 attempts in 20 s, and the
state stayed `Reconnecting`.

The wiki does not agree with itself. The Q-08 table says `Failed`. The Q-08
decision row (06) and the session section of 04 say that `Failed` occurs only
with a `sessionRetry` policy that ends. Make the pages agree when you fix
this.

Related: BUG-11.

#### BUG-36 A failed session does not reach the pushes and pulls (Sure)

Fixed in `c20c18c`. Tests: `BUG-36 a pull fails when the session fails`, `BUG-36 a push fails when the session fails`, `BUG-36 pushStream and pullStream fail when the session fails`.

When the session state is `Failed`, `src/effect/client/RealtimeClient.ts:252-260`
changes it to `Option.none()`, the same value as "no session yet". Each push
and pull stays in `WaitingForSession` forever. `pushStream` and `pullStream`
never fail, but their documentation (`RealtimeClient.ts:593`, `:620-621`, and 04) says that they fail.

After `Failed`, the session supervisor waits forever (`Session.ts:302`). The
`RcRef` stays held while a push or pull is open (`Session.ts:305-314`), so no
new session is made.

Related: BUG-11, BUG-35.

#### BUG-37 Session stability is not measured as one connected period (Sure)

Fixed in `215aab3`. Tests: `BUG-37 a session connected for sessionStableAfter is stable`, `BUG-37 a session that connects and disconnects is not stable`.

`src/effect/client/internal/Session.ts:194-197` sets `connectedAt` at the
first `connected` state and never resets it. `stable` (`:242-248`) is the
time from the first connection to the end of the session. 04 says that the
session must stay connected for `sessionStableAfter`.

A session that connects for a short time, then disconnects and fails more
than 10 s after the first connection, is marked stable. The retry delay goes
back to its first value, and the next session starts with no delay. If this
occurs again and again, it is the fast reconnect loop of BUG-07.

With the default options, one disconnection with no break fails after about
8 s, which is less than 10 s. The defect occurs when ICE changes between
`disconnected` and `checking` (the 7 s timer stops at each change), when the
connection drops and comes back more than one time, or when
`iceDisconnectedTimeout` is 10 s or more.

Related: BUG-07.

#### BUG-38 State streams do not drop old values (Sure, probe)

Fixed in `3421adb` (the public streams) and `3c47efe` (the internal streams). Tests: `BUG-38 a fast consumer gets each value`, `BUG-38 a slow consumer gets the newest value`, `BUG-38 pushed.metadata does not give the metadata of a replaced session to a slow consumer`.

`src/effect/client/Subscribable.ts:17` gives `SubscriptionRef.changes` with
no change. In Effect 4.2.0, `SubscriptionRef` uses
`PubSub.unbounded({ replay: 1 })`. Each subscriber has its own queue with no
limit. 04 says "Latest wins: a slow consumer does not get old values". RISK-2
in 03 says that `SubscriptionRef` gives this property, which is not correct
for Effect 4.

The push and pull `state`, `metadata`, and `track` streams
(`RealtimeClient.ts:423-427`, `:559-563`, `:581`) are built the same way. A slow
consumer gets each old value, and its queue keeps old `MediaStreamTrack` and
transceiver objects in memory. After a reconnect, a slow consumer of
`pushed.metadata` can get the `Published` value of the closed session. A probe
with a slow consumer got all of the values `[0, 1, 2, 3, 4, 5]`.

### Effect client: push and pull

#### BUG-39 A per-track `ReplaceSession` error stops the track forever (Sure, probe)

Fixed in `2d73d86`. Tests: `BUG-39 a per-track invalid_session_description of a pull replaces the session`, `BUG-39 a per-track session_error of a push replaces the session`.

`src/effect/client/internal/Negotiator.ts:258-272` (push) and `:341-353`
(pull) fail only the request entry with a `TrackError`. They do not call
`fail`, so the session is not replaced. `errorAction.ts:66-67` maps a
per-track `session_error` or `invalid_session_description` to
`ReplaceSession`. `RealtimeClient.ts:379-383` (push) and `:513-517` (pull) then
set `WaitingForSession` and wait for a new session.

No new session comes, so the track stays in `WaitingForSession` while the
session is `Open`. A probe showed this state after 3 s, with 1 `sessions/new`
and 1 `tracks/new`.

Related: BUG-11.

#### BUG-40 `setSendEncodings` and `setPreferredRid` are lost during `Negotiating` (Sure, probe)

Fixed in `3c47efe` and `b07384c` (the core), and `6424130` (the React hooks). Tests: `BUG-40 BUG-42 closing a pull during the late update does not wait for tracks/update`, `BUG-40 BUG-42 closing a push during the late apply does not wait for setParameters`, `BUG-40 setPreferredRid during Negotiating is applied`, `BUG-40 setSendEncodings during Negotiating is applied`, `BUG-40 usePushedTrack and usePulledTrack apply a change during negotiation`, `BUG-40 usePushedTrack keeps the value before a failed call as applied`, `BUG-40 usePushedTrack sends a new value after a failed call`.

A push attempt reads `encodings` when it starts (`RealtimeClient.ts:333`).
`published` is set only after the negotiation (`:337-340`).
`setSendEncodings` (`:428-443`) stores the value, then returns with success
when `published` is empty. Nothing applies the stored value later in that
attempt. Pull has the same defect: `preferredRid` is read at `:477`, and
`setPreferredRid` (`:564-576`) sends no `tracks/update` when `live` is empty.

A probe pushed `[{rid:"a"}]` and called `setSendEncodings([{rid:"b"}])`
during `Negotiating`. At `Published`, the sender still had `[{rid:"a"}]`. A
pull with `"h"` and `setPreferredRid("l")` during `Negotiating` sent `"h"` and
no update. The new value is used only on the next attempt (a retry or a new
session).

The React hooks make this worse. `src/react/index.ts:83` and `:144` record
the value as applied before the call, and they do not try again when the
state becomes `Published` or `Live`.

Related: BUG-14, BUG-20.

#### BUG-41 `Failed` is not final for push and pull (Sure)

Fixed in `c20c18c`. Tests: `BUG-41 a failed pull is not requested again after a reconnect`, `BUG-41 a failed push is not sent again after a reconnect`.

04 says that `Failed` means "no more attempts are made". But `publishOn` and
`pullOn` set `Failed` (`RealtimeClient.ts:383`, `:513-518`) and return normally.
The `publisher` (`:395-405`) and `puller` (`:527-540`) fibers stay subscribed
to the session. After a reconnect, the state changes from `Failed` to
`WaitingForSession`, and the failed track is sent to the SFU again.

Only a failure of the source or of the metadata stream is final
(`RealtimeClient.ts:413`, `:550`). `pushStream` and `pullStream` stop at the
first `Failed`, so they hide the defect. Code that reads `state` directly
sees it.

#### BUG-42 Push and pull acquisition cannot be interrupted (Sure, probe)

Fixed in `20112e1`. Tests: `BUG-42 a pull interrupted after the request is sent is closed when the response arrives`, `BUG-42 a push interrupted after the request is sent is closed when the response arrives`, `BUG-42 a push interrupted before the batch is sent is not sent`, `BUG-42 a push starts on the new session without a wait for the old request`, `BUG-42 closing a pull during negotiation does not wait for the response`, `BUG-42 closing a push during negotiation does not wait for the response`, `BUG-42 React Strict Mode on an open session sends one track`.

`RealtimeClient.ts:329-336` (push) and `src/effect/client/internal/Session.ts:148-151`
(pull) put `negotiator.push` and `negotiator.pull` in the acquire step of
`Effect.acquireRelease`. Thus the full request cannot be interrupted: the
batch delay, the wait for the queue, the HTTP request (up to 5 s), the SDP
calls, and the wait for a stable signaling state (up to 5 s). The pull
`RcMap` entry waits for the same lookup fiber when its scope closes.

Probes showed:

- When the session failed during a `tracks/new`, the push on the new session
  started after about 5 s, not after about 260 ms.
- `handle.close()` during a `tracks/new` took about 5 s. RISK-3 in 03 names a
  close that waits for the network as a risk to prevent.
- In React Strict Mode with a session that is already open, the SFU got one
  `tracks/new` with two tracks, then one `tracks/close`. 05 and 08 say that
  batching removes the first request and that Strict Mode causes one
  negotiation. `src/tests/plain/react.test.ts:110-124` passes only because
  `sessions/new` is not complete during the double mount.

The `acquireRelease` is there for BUG-21: a push that is interrupted after
its `mid` is set must still be closed. The pattern in
`src/effect/client/MediaDevices.ts:74-90` (`uninterruptibleMask`,
`forkDetach`, `onInterrupt`) keeps that guarantee and lets the caller
interrupt. To also remove a request from a batch that is not sent yet, the
request must stay interruptible until the batch is sent.

Related: BUG-21.

#### BUG-43 The RID of a shared pull is lost on reconnect (Sure)

Fixed in `3c47efe`. Tests: `BUG-43 a new pull of the same track after the last close sends its own request`, `BUG-43 the shared RID is used after a reconnect`.

04 says that, for pulls of the same track, the last `setPreferredRid` call of
any pull sets the layer. But each pull handle has its own `preferredRid`
`Ref` (`RealtimeClient.ts:459`). On a new session, the first handle that gets
the `RcMap` entry (`Session.ts:138-153`) supplies the RID. The RIDs of the
other handles are not sent.

Example: pull A has `"h"`. Pull B of the same track calls
`setPreferredRid("l")`. After a reconnect, the new request has `"h"`. Which
handle comes first depends on the order of the fibers.

Also: a later `pull` for the same key writes `pullInputs` (`Session.ts:160-165`),
but only `lookup` removes entries (`:142`). The entry stays in the map.

The reconnect test at `src/tests/Pull.test.ts:310-330` uses only one handle.

Related: BUG-19, BUG-20.

#### BUG-44 `close_track_error` is not handled as Q-08 says (Sure)

Fixed in `2d73d86`. Tests: `BUG-44 a close_track_error response is not tried again`, `BUG-44 a negotiated close with per-track close_track_error does not replace the session`.

The Q-08 table says that `close_track_error` means "The track is closed. No
error." The code has no entry for this code (`src/effect/client/internal/errorAction.ts:26-43`),
so the default `"Retry"` applies (`:50`):

- A top-level `close_track_error` is tried again 5 times
  (`Negotiator.ts:466-474`), then a warning is written.
- A close response with a per-track error and no `sessionDescription` fails
  in `answerOf` (`Negotiator.ts:188-191`, `:443`) with
  `NegotiationOutcomeUnknown`, and the session is replaced. It is not known
  if the SFU sends this response.

The row "A close that the SFU refuses is tried again 5 times" in the
implementation changes of 06 does not name this code. No test covers it.

Related: BUG-22.

#### BUG-45 The retry attempt count and the waiting state can be wrong (Sure)

Fixed in `c20c18c`. Tests: `BUG-45 a push waits for the session when its track arrives during Connecting`, `BUG-45 the attempt count starts again on a new session`, `BUG-45 the attempt count starts again on new metadata`.

- `attempts` (`RealtimeClient.ts:298`, `:467`) is reset only after a success
  (`:348`, `:483`). It is not reset when the session or the pull target
  changes. Each `Effect.retry` (`:375-378`, `:509-512`) starts its schedule
  again, but the `attempt` number continues from the old count. Example:
  three `Retrying` states on session A, then on session B the first failure
  shows `attempt: 4`.
- A push stays in `WaitingForTrack` when the first track arrives while the
  session is `Connecting`. `waiting` (`:388-393`) reads `latestTrack` one
  time. When the source sets `latestTrack` later (`:407-410`), the state is
  not changed to `WaitingForSession`.

#### BUG-46 The wait for sent data polls up to every 500 ms, not 100 ms (Sure)

Fixed in `c20c18c`. Test: `BUG-46 PUSH-06 the data poll interval is 100 ms at most`.

PUSH-06 in 01 says that the interval grows to a maximum of 100 ms.
`RealtimeClient.ts:279` uses a maximum of 500 ms. No decision in this wiki
records the change. `Published` can come up to about 500 ms after the track
starts to send data.

Related: BUG-13.

### Effect client: devices

#### BUG-47 Deprioritizing the preferred device has no effect (Sure)

Fixed in `83c8d4a`. Tests: `BUG-47 a device list change does not go back to a failed preferred device`, `BUG-47 a preferred device that failed is ranked after the other devices`, `BUG-47 a request with no device constraint does not select a deprioritized device`, `BUG-47 selecting a failed device again makes it first`.

`src/effect/client/DevicePreferences.ts:220-226`: `deprioritize` adds the
device to `deprioritized` but keeps it in `preferred`.
`src/effect/client/internal/devicePriority.ts:28-35` examines `preferred`
first (rank 0), so the failed device stays first. `onDeviceFailure`
(`src/effect/client/DeviceSource.ts:157-161`) calls only `deprioritize`.

In one acquisition, the `tried` list (`ResilientTrack.ts:210-219`) skips the
failed device. But after each change of the device list, the first device is
not the active device, so `resilientTrack` starts again (`:194-202`). It
tries the failed device again and interrupts the working device. Each new
acquisition also starts with the failed device. 06 says: "A device that fails
one time stays after the others until the user selects it."

No test covers a device that is both preferred and deprioritized.

Related: BUG-24, BUG-30.

#### BUG-48 `resilientTrack` can acquire the same device again with no limit (Hazard)

Fixed in `3b9c848`. Tests: `BUG-48 a device that mutes after a long time is acquired again`, `BUG-48 a device that mutes again and again fails over`.

`src/effect/client/ResilientTrack.ts:217-218`:
`while (outcome === "again") outcome = yield* attempt(device, list)` has no
limit and no delay, and the device is not added to `tried`. `"again"` comes
from a `mute` event of the active track (`:185`), or from a page visibility
event while the track is not healthy (`:190-193`).

This is not a loop that uses the CPU: each attempt waits for a real event. But
a device that gives a healthy track and then mutes again and again (Bluetooth
profile changes, iOS interruptions) is acquired again forever. It never fails
over and `onDeviceFailure` is never called. Each cycle gives a new
`MediaStreamTrack` to the consumers.

Related: BUG-30.

#### BUG-49 A screen share with no audio does not always disable the source when it ends (Sure, probe)

Fixed in `ee17f48`. Test: `BUG-49 a screen share with no audio disables the source when it ends`.

`src/effect/client/ScreenShareSource.ts:156-161`: when the capture has no audio
track, the audio content is `capture.pipe(Stream.switchMap(() => fallbackAudio))`.
The fallback stream never ends (`FallbackTracks.ts:29`), so the audio content
stream does not end when the capture ends. `disable` runs only when the
content stream ends (`TrackSource.ts:225-233`).

The video track disables the source if its content is running. Thus the
defect occurs when the capture has no audio and the video content is not
running (`video.stopBroadcasting` with no monitor, or no consumer of the video
track). Then the user ends the share in the browser, and `isEnabled`
stays `true`. This is not what SS-03 and BC-10 in 01 say.

No test covers it. The SS-03 test (`src/tests/ScreenShareSource.test.ts:82-99`) uses
a capture with audio.

### Plain API and React

#### BUG-50 The plain API ignores a change back to `undefined` (Sure, probe)

Deferred on 2026-12-03. No fix is planned yet.

`src/client/internal.ts:52-65`: `streamOf` drops each `undefined` value. This
is correct for the first value, but it also drops a later change from a value
to `undefined`. The core API cannot get "no value" in a different way.

- Pull (`src/client/RealtimeClient.ts:297`): after `metadata.set(undefined)`, the
  pull stays `Live` with the old track, and no close is sent. A probe showed
  0 close requests.
- `usePulledTrack` (`src/react/index.ts:111-117`): when the `metadata` prop
  becomes `undefined`, the hook keeps the old remote track.
- `AudioSink.attach` (`src/client/sources.ts:456`): when the input becomes
  `undefined` (for example `pulled.track` after `Closed`), the old track
  stays in the element.
- Push (`src/client/RealtimeClient.ts:262`) and `usePushedTrack`
  (`src/react/index.ts:58-62`): the old track is still sent. PUSH-13 keeps
  the last track when a source completes, so this part can be correct. 05
  must say which behavior is intended.

05 permits `Readable<… | undefined>` inputs but does not say what a change to
`undefined` does. A change to `streamOf` alone is not sufficient. The core
must accept "no value" (for example a stream of `Option`), or the plain layer
must close and start the core handle again.

The tests at `src/tests/plain/RealtimeClient.test.ts:87-109` cover only
`undefined` to a value, and a value to a different value.

Related: BUG-29.

#### BUG-51 `AudioSink.dispose()` in the plain API does not close the attachments (Sure, probe)

Fixed in `9bbe95d`. Tests: `BUG-51 attach after dispose does nothing`, `BUG-51 attach and dispose before the handle is ready do nothing`, `BUG-51 detach after dispose does not change the element`, `BUG-51 dispose closes the attachments`, `BUG-51 dispose closes the transforms`, `BUG-51 the Effect AudioSink does not write to the element after its scope closes`.

`src/client/sources.ts:450-466`: each `attach` makes its own root scope with
`Scope.make()`. That scope is not a child of the sink scope.
`dispose()` (`:278-287`) closes only the sink scope. The attach fiber and
its subscription to the `Readable` stay active.

A probe attached track A, called `dispose()` (`srcObject` became `null`), then
emitted track B. `srcObject` then had track B again
(`src/effect/client/AudioSink.ts:117-119`, `:140-146`). A `detach()` after
`dispose()` also sets `srcObject` to an empty `MediaStream`, not `null`. The
library does not call `play()` again, but an element with `autoplay` can
play. `sources.ts:161` says that `dispose` removes all tracks from the
element.

`addTransform` (`sources.ts:334`) uses the same unconnected scope. That scope
holds only an entry in a list that nothing reads after `dispose`, so it causes
no visible defect.

Related: BUG-29.

#### BUG-52 The React hooks drop setter errors (Sure)

Fixed in `6424130`. Tests: `BUG-52 a failed setPreferredRid is logged`, `BUG-52 a failed setSendEncodings is logged`.

`src/react/index.ts:84-85` (`setSendEncodings`) and `:145-146`
(`setPreferredRid`) end with `.catch(() => {})` and the comment "The error is
in the log of the client." Nothing logs these errors: the plain methods
(`src/client/RealtimeClient.ts:277-280`, `:311-312`) only reject, and the Effect
methods return the error with no log. The hook can show `Published` or `Live`
when the encodings or the layer were not applied.

Related: BUG-11, BUG-14, BUG-20.

#### BUG-53 `usePulledTrack` cannot clear `preferredRid` (Sure)

Fixed in `6424130`. Tests: `BUG-53 usePulledTrack clears preferredRid`, `BUG-53 usePulledTrack sends nothing when preferredRid starts undefined`.

`src/react/index.ts:136-143` returns early when `preferredRid` is
`undefined`. A change from `"h"` to `undefined` sends nothing, so the SFU
stays on `"h"`. The value is also used after each re-pull
(`src/effect/client/RealtimeClient.ts:477`). `setPreferredRid("")` clears the
preference (`src/tests/Pull.test.ts:250`), but the hook never sends it.

### Server

#### BUG-54 The session lock examines only the first path segment (Hazard)

Fixed in `70c1dd3`. Tests: `BUG-54 a path with a dot segment is refused`, `BUG-54 a path with an encoded backslash is refused`, `BUG-54 a path with an encoded slash is refused`, `BUG-54 the paths of the client pass`.

`src/server/routeRealtimeRequest.ts:275` reads the `sessionId` from the
first segment after `/sessions/`. The token is compared with that value only
(`:284-286`). The rest of the path is sent to the Realtime API with no check,
with the app token as `Authorization` (`:233`).

`new URL` resolves `%2e%2e` to `..`, so that form is not a risk. But an
encoded slash is kept: `/sessions/A/x%2f..%2f..%2fB/tracks/close` passes with
the token of session A and is sent upstream with no change. If the Realtime
API, or a proxy in front of it, decodes `%2f` and then resolves `..`, the
request acts on session B or on a path outside `/sessions/`. This upstream
behavior was not examined.

Possible fix: refuse a path that has `%2f`, `%5c`, or a `.` or `..` segment,
or accept only the known endpoints under `/sessions/<id>/`.

Related: BUG-32.

### Observability

#### BUG-55 The spans, log annotations, and logs of 04 and Q-12 are missing (Sure)

Fixed in `939378f`. Tests: `BUG-55 a device acquisition makes the span of 04`, `BUG-55 a pull makes the span of 04`, `BUG-55 a push makes the spans of 04`, `BUG-55 a Retrying push logs its error`, `BUG-55 Q-12 an auth redirect with no handler is logged`, `BUG-55 the logs of a push have sessionId and trackName`.

- 04 lists the spans `realtime.session`, `realtime.push`,
  `realtime.pull`, `realtime.negotiate`, and `realtime.acquire`. The
  source does not create spans: there is no `withSpan`.
  `HttpClient.TracerPropagationEnabled` (`RealtimeApi.ts:184`) only sends
  trace headers.
- 04 says that all logs have the annotations `sessionId`, `trackName`, and
  `mid`. Only `Session.ts:236` (`sessionId`) and `Negotiator.ts:475`
  (`sessionId`, `mid`) add annotations. No log has `trackName`. The warning
  "The session ended" (`Session.ts:279`) is outside the annotated scope.
- Q-12 says that, with no `onAuthRedirect` handler, the plain API logs an
  error. `src/client/RealtimeClient.ts:205-207` calls `options.onAuthRedirect?.()`
  and logs nothing.
- The errors of `Retrying` push and pull states are not logged
  (`RealtimeClient.ts:365-374`, `:494-506`). `ApiAuthRedirect` maps to `Retry`
  (`errorAction.ts:57`), so a redirect during a push or pull gives no log.

### Not confirmed

These entries depend on SFU or browser behavior that was not tested. To
examine them, use the live tests (`live/`) on a real SFU.

#### BUG-56 Several last tracks closed in one batch (Likely)

`src/effect/client/internal/Negotiator.ts:406-432`: when a close batch closes
all of the active transceivers of a session, the code parks `closing[0]` as
`inactive`. It stops the other transceivers and sends `force: true` with no
offer.

06 and 07 document this method for one last transceiver only. The spike did
not examine a batch with more than one. A transceiver that is stopped this way
is in the next offer with port 0, so the next push offer has rejected media
sections that are not in its request. The SFU behavior for this offer is not
known.

Result: not a defect. The live test "BUG-56 two last tracks in one batch"
(`live/run.ts`, `81147ab`) closes two last tracks in one batch in Chromium,
Firefox, and WebKit. The SFU accepts one `tracks/close` with `force: true` and
both mids. The next push is `Published` on the same session, and a second page
gets its data.

Related: BUG-16.

#### BUG-57 A failed push stops its transceivers before the rollback (Likely)

Fixed in `2d73d86` (the order) and `a186bf1` (the retry). Tests: `BUG-57 a
failed push is tried again with the same transceiver`, `BUG-57 the push shows
Retrying during the retry in the batch`, `BUG-57 after the last retry the
session is replaced and the push is sent on the new session`, `BUG-57 a push
that fails with a Fail error replaces the session and fails`, and the live
test "BUG-57 a push retries after a 503 tracks/new and is Published"
(`live/run.ts`).

`Negotiator.ts:244-246` calls `transceiver.stop()` on each new transceiver,
then `recover()` does the rollback (`:171-174`). 04 gives the opposite order:
rollback, then stop. No test runs this path in a real browser, and the fake
WebRTC has no "stopping" state, so it cannot show a defect. The next offer
after a stopped transceiver with no `mid` can be different in each browser
engine.

Result: confirmed. The order was not the cause. The live test (`81147ab`)
answered the first `tracks/new` with `503 temporarily_unavailable_error`.
After the rollback and the stop, the retry with a new transceiver failed in
all three engines:

- Chromium and WebKit: the stopped transceiver keeps the `mid` "1", and the
  new transceiver has no `mid`, but the offer has `a=mid:1` for it. The
  request sends `"mid": ""`, and the SFU answers `406 invalid_params`.
- Firefox: the offer keeps the stopped transceiver as a rejected section
  with no `a=mid`. The SFU answers `400 invalid_session_description`.

A transceiver that was never negotiated must not be stopped, because the SFU
then refuses each later offer of the session. The fix tries the exchange
again inside the batch with the same transceivers, at most 3 times. After
the last retry, or after a `Fail` error, the session is replaced.

#### BUG-58 A pull of a track with no media replaces the session (Sure, probe)

Fixed with the new option `pullTimeout` (default 15 s). Tests: `BUG-58 a
pull request waits 15 s, longer than the SFU waits for media`, `BUG-58
pullTimeout sets the time limit of a pull request`, `BUG-58 a push request
keeps the time limit of 5 s`.

Found in the app `effect-cloudflare-realtime`: a participant announced a
track that did not exist. Each tab that pulled the track lost its session.

The SFU answers a pull `tracks/new` only when each remote track has media,
or when it stops waiting for the media. On the real SFU, a pull of the
session `fake` was answered after 8.2 s and 8.3 s, with
`empty_track_error`. A pull of an unknown session of 64 hex digits took
2.0 s, and a pull of a missing track of a real session took 0.2 s, both
with `not_found_track_error`.

Each request had the time limit `negotiationTimeout` (5 s,
`RealtimeApi.ts`). The slow pull failed with `ApiTransportError`, which is
`NegotiationOutcomeUnknown` (Q-24), and the session was replaced. All
pushes and pulls of the session started again.

A pull request now has its own time limit, `pullTimeout`. The other
requests keep `negotiationTimeout`.

#### BUG-59 A close of the first media section ends the transport (Sure, probe)

Fixed. Tests: `BUG-59 a closed pull in the first media section keeps its
transceiver, so that the transport stays`, `BUG-59 a batch that closes the
first media section keeps its transceiver and stops the others, with no
offer`, and the live test "BUG-59 a closed pull in the first media section
keeps the connection" (`live/run.ts`).

Found in the app `effect-cloudflare-realtime`: a participant reloaded the
page and joined again. The other participant did not see the new video for
about 12 s.

The other participant pulled the old tracks first, so the old audio track
had mid 0. The first media section has the BUNDLE tag, and it owns the
transport of the session. The close stopped its transceiver. Chrome then
removed the transport at once: `connectionState` and `iceConnectionState`
changed from `connected` to `new` and stayed `new`. No media went in or out,
and no state was an error, so the session did not end. It was replaced
only when the pull of the new tracks failed.

The close now keeps the transceiver of the first media section, as it
keeps the last transceiver (CLOSE-04). It becomes `inactive` with no track,
the other transceivers of the batch are stopped, and the request has
`force: true` and no offer. On the real SFU (Chromium), the connection
stays `connected`, a pushed track keeps its media, and the same session
pulls again.

#### BUG-60 In Firefox, a video push after a video pull gets error 500 (Sure, probe)

Temporary fix with the new option `reserveVideoSection` (default: true in
Firefox). Tests: `BUG-60 with reserveVideoSection, the session pushes a
video section with no track before the first pull`, `BUG-60 the reserved
video section stays when the tracks of the session close`, `BUG-60 the
reserved video section is tried again on the same session after a 503`,
`BUG-60 a session whose reserved video section is refused is replaced`, and
the live test "BUG-59 a page pulls a track, then pushes a track"
(`live/run.ts`) in Firefox.

Found with the live test of BUG-59 in Firefox 159. A session pulled a video
track, then pushed a video track. The SFU answered the push `tracks/new`
with `500 internal_error "Backend error"`, also after 3 retries. The new
session pulled first again, and failed in the same way. Chromium and
WebKit were not affected, and a push before the pull worked in Firefox.

The pulled track's media section has the payload types of the SFU. In the
offer of the push, Firefox gave the new video section its own payload
types. Some numbers then had a different codec in each section: for
example, PT 125 was H264 in the first section and rtx in the new section.
Chromium uses the numbers that the connection already has. A probe that
changed the payload types of the new section to agree got `200`, but the
SFU's answers changed the numbers again in longer sequences, so this is not
a fix.

The fix: each session first pushes a `sendonly` video section with no track
(SFU track `reserved-video-section`), before the session is open. The SFU
then uses the payload types of that section for the video tracks that it
offers later. With this order, a sequence of 11 pushes and pulls got `200`
in Firefox and Chromium, and a viewer decoded each pushed track. The
section sends no packets, and it is never closed, so it stays the first
media section (BUG-59). Its exchange is tried again as a push exchange is
(BUG-57). An audio section first does not prevent the error.

This is temporary. The SFU must not answer `500` to this offer. When the SFU
accepts it, remove the option.

### Other

- A negotiated close that is rolled back and tried again had no test. Two
  tests cover it now, and both pass with no code change:
  - `BUG-22 a negotiated close that the SFU refuses one time is tried again`
    (`src/tests/Negotiation.test.ts`, `2d73d86`).
  - The live test "BUG-22 a close refused one time" (`live/run.ts`,
    `81147ab`), in Chromium, Firefox, and WebKit.
- `errorAction.ts:42` maps `realtime_session_token_invalid` to
  `ReplaceSession`, and `src/tests/errorAction.test.ts:90-100` tests this.
  This is correct: the usual cause is an expired token, and a new session
  gets a new token. The Q-08 row "`401` from the proxy route" in 06 now says
  this.
