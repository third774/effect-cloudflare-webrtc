# 02 Known issues in the RxJS implementation

These issues were found by reading `packages/partytracks/src` at commit
`f0a2e97`. The new version must not copy them.

Confidence:

- **Sure**: the code shows the defect directly.
- **Likely**: the defect follows from the code, but it depends on browser or
  SFU behavior that was not tested.
- **Hazard**: not a defect in all conditions, but a design weakness.

Only BC-11 (the swallowed content error) was confirmed with a test script.
All other entries come from code reading.

## Client: session and API

### BUG-01 `History` does not give the entry to listeners (Sure)

`History.ts:49` dispatches `new CustomEvent("logentry")` with no entry. The
listener type says that `event.entry` exists. It is always `undefined`.

### BUG-02 `maxApiHistory` default is not applied (Sure)

`PartyTracks.ts:120` passes `config.maxApiHistory`, not the value with the
default. Without the option, the limit is infinite, not 100. The history grows
without limit.

### BUG-03 Each response must be JSON, and the status is not examined (Sure)

`PartyTracks.ts:205` calls `response.clone().json()` for each response. A
`401 unauthorized` text response from the server route, or an HTML error page,
gives a `SyntaxError`. The HTTP status is never examined. `sessions/new` does
not examine `errorCode`, so a failed request can give a session with
`sessionId: undefined`.

### BUG-04 The ICE server request does not use the shared fetch (Sure)

`PartyTracks.ts:763` calls `fromFetch` without `fetchImpl`. Thus the
`generate-ice-servers` request has no `config.headers`, no `apiExtraParams`,
no `redirect: "manual"`, and no history entry.

### BUG-05 A cross-origin `prefix` does not work with the session lock (Likely)

The documentation permits a full URL for `prefix`. The requests do not set
`credentials: "include"`, and the cookie is `SameSite=Strict`. The browser
does not store or send the session cookie. With `lockSessionToInitiator`, each
request after `sessions/new` gets `401`.

### BUG-06 `sessionError$` never emits (Sure)

`PartyTracks.ts:133` catches errors of `session$`. But `session$` retries
forever, so it never fails. The application cannot see session errors or
reconnects.

### BUG-07 Reconnect has no effective backoff (Sure)

The retry counter resets when a session is emitted (`resetOnSuccess`). A
session is emitted when the peer connection is constructed, before it is
connected (SESS-06). If each new connection fails, each retry uses the first
delay (250 ms). Each retry makes a new SFU session.

### BUG-08 `peerConnectionState$` has no initial value (Sure)

It emits only on a change event. A subscriber gets nothing until the first
change. After a reconnect, the state of the new connection is not emitted
until it changes.

### BUG-09 `transceiver$` keeps each transceiver forever (Sure)

`PartyTracks.ts:98` uses a `ReplaySubject` with no buffer limit. Each
transceiver (and its peer connection) stays in memory for the life of the
`PartyTracks` instance. Each new subscriber gets all old transceivers, also
those of closed sessions.

## Client: push and pull

### BUG-10 An option stream that has not emitted blocks the push or pull (Sure)

`PartyTracks.ts:325` and `:534` use `withLatestFrom`. If `sendEncodings$` or
`preferredRid$` has no value when the session arrives, the event is dropped.
The push or pull does not start until the session changes.

### BUG-11 Failures are not shown to the application (Hazard)

Push and pull retry forever (NEG-06). There is no error output and no state
output. A permanent failure (for example `401`, or a track that does not
exist) looks the same as "not ready yet".

### BUG-12 A failed pull request does not retry (Sure)

`PartyTracks.ts:481`: the promise chain of the pull has `.then` but no
`.catch`. When the bulk request rejects (network error, `errorCode`, failed
renegotiation), the subscriber gets no error. The retry does not start and
the pull stops forever. There is also an unhandled promise rejection.

Only two paths retry: "Missing Track Info" and a transceiver timeout.

### BUG-13 The wait for sent data has no time limit (Hazard)

`waitForTransceiverToSendData` polls forever. If the track sends no data (for
example a muted source that is not a partytracks fallback track), the metadata
is never emitted and nothing is reported.

### BUG-14 `replaceTrack` and `setParameters` results are ignored (Sure)

`PartyTracks.ts:371` and `:376`: the promises are not awaited and not caught.
A rejection is an unhandled rejection. Also:

- `replaceTrack` is skipped with no report when `sender.transport` is `null`.
- The last `sendEncodings` value is applied again on each later emission (each
  track replacement and each new metadata).

### BUG-15 Old values are emitted again after a reconnect (Sure)

`push` and `pull` use `combineLatest` with the session. When the session is
replaced, `combineLatest` emits one time with the old metadata (old
`sessionId`) or the old track (from the closed connection), before the new
value is ready. The application gets a duplicate of a value that is not valid
any more. During the reconnect, the application cannot know that the track is
not available.

### BUG-16 Only one transceiver is stopped for each close batch (Likely)

`BulkRequestDispatcher` uses the callback of the first caller for the full
batch. In `#closeTrackInBulk`, that callback closes over one `transceiver`.
`transceiver.stop()` is called only for the first entry. The other entries
are sent to the SFU but are not stopped locally before the offer. This is the
condition that CLOSE-03 wants to prevent.

The same closure also holds the `peerConnection` and `sessionId` of the first
caller. Entries of different sessions in one batch would use the wrong
session.

### BUG-17 Batch overflow can send an empty batch (Likely)

`Peer.utils.ts:40-76`: when the batch limit is reached, a new batch starts,
but the timer of the old batch sets `#currentBulkResponse = null` when it
fires. A request that arrives between the two timers makes a second promise
and a second timer for the same batch array. One timer gets all entries. The
other gets an empty array and calls the API with no tracks.

### BUG-18 The transceiver wait leaks and rejects with no error (Sure)

`resolveTransceiver` (`PartyTracks.ts:646`): the timer is never cleared, the
`track` listener is not removed after a timeout, and the rejection value is
`undefined`. When `requiresImmediateRenegotiation` is `false`, no `track`
event occurs and each pull fails after 5 s.

### BUG-19 Two pulls of the same track share one transceiver (Likely)

If two different `pull` calls ask for the same `sessionId` and `trackName`,
the two entries match the same response track and the same `mid`. When one
pull is closed, the track of the other pull is closed too.

### BUG-20 The `preferredRid` update is not safe (Sure)

`PartyTracks.ts:581`: the request is not awaited, not caught, and the
response is not examined. The last value is also sent again after each
re-pull, although the pull request already included it.

### BUG-21 Close is skipped when the connection is not `connected` (Likely)

`#closeTrackInBulk` returns when `connectionState !== "connected"`. This
includes `new`, `connecting`, and a temporary `disconnected`. If the
connection recovers, the track stays open on the SFU and the transceiver
continues to send.

A push that is unsubscribed before its `mid` is set is also never closed.

### BUG-22 The close response is not examined (Sure)

`PartyTracks.ts:638`: if the response has an error and no
`sessionDescription`, `new RTCSessionDescription(undefined)` throws. The
promise is not caught. The peer connection stays in `have-local-offer`.

### Per-track errors in a push response are ignored (Sure, part of BUG-11)

In a push, when the response has a top-level `errorCode`, the answer is not
applied, but the tracks are returned. A track entry with its own `errorCode`
is emitted as good metadata.

## Client: devices

### BUG-23 `devices$` can emit an empty list or fail (Sure / Likely)

`resilientTrack$.ts:38-53`:

- (Sure) When `navigator.permissions.query` is not available, the code merges
  `of([])`. This emits an empty device list synchronously, before the real
  list. `resilientTrack$` then fails immediately with `DevicesExhaustedError`.
- (Likely) When `permissions.query({name: "camera"})` rejects (browsers that
  do not know that permission name), the rejection is not caught. `devices$`
  fails, and each consumer fails.

### BUG-24 The deprioritized list filters are inverted (Sure)

`deviceManager.ts:106` and `:113` keep the entries that match the device. The
intent is to remove them.

- `deprioritizeDevice` drops all other deprioritized devices.
- `setPreferredDevice` keeps the selected device in the deprioritized list and
  drops all others.

Deprioritized entries also have no expiry.

### BUG-25 The sort comparator is not consistent (Sure)

`deviceManager.ts:59-65` returns `-1` when `b` is a virtual device, and does
not examine `a`. The result depends on the sort algorithm of the browser.

### BUG-26 `activeDevice$` can be `undefined` and can be out of date (Sure)

The type is `MediaDeviceInfo`, but the value is `undefined` when the list is
empty. `activeDeviceId$` is not reset when the track is released.

### BUG-27 Transformations run two times (Sure)

`enabledContent$` is not shared. `broadcastTrack$` and `localMonitorTrack$`
each subscribe to it. With `retainIdleTrack` or a monitor subscriber, each
transformation (for example a background blur) runs two times.

### BUG-28 The `transformations` option of `getMic` and `getCamera` is ignored (Sure)

`getDevices.ts:60` reads the option into `_transformations` and does not pass
it to `makeBroadcastTrack`. Also, a caller `onUnconstrainedDeviceSelection`
replaces the internal handler and stops PREF-09.

### BUG-29 The audio sink keeps old tracks (Sure)

`audioSink.ts:44`: when `track$` emits a new track, the old track stays in
the `MediaStream` until unsubscription. The rejection of `play()` (autoplay
policy) is not caught.

### BUG-30 A device list change always interrupts the active track (Hazard)

See ACQ-09. Each change of the list of that kind stops the active track and
calls `getUserMedia` again, also when the active device is still the best
device. A device failure also changes the list (PREF-03) and starts again
from the top.

A track that becomes muted (for example a phone call, or a Bluetooth
disconnect) is detected only when the page becomes visible again (ACQ-10).

## Server

### BUG-31 The proxy forwards all client headers and drops some bodies (Sure)

`routePartyTracksRequest.ts:78` forwards all request headers to the Realtime
API. This includes `Cookie` (thus also the session JWT and cookies of other
applications on the same origin). A request with `Transfer-Encoding` and no
`Content-Length` loses its body.

### BUG-32 Session lock weaknesses (Sure)

- The SFU app token is also the JWT signing key.
- The JWT has no expiry.
- Each reconnect sets one more cookie. The cookies are never removed. A tab
  with an unstable network sends a `Cookie` header that grows without limit.
- The response is made with `{...createdSessionResponse}`. A `Response`
  spreads to nothing, so the status of the upstream response is lost.
- When the upstream request fails, a JWT for `sessionId: undefined` is
  signed.

### BUG-33 `process.env.NODE_ENV` in a default parameter (Likely)

`routePartyTracksRequest.ts:65` reads `process.env.NODE_ENV`. In a runtime
with no `process` global and no bundler replacement, this throws a
`ReferenceError` for each request. The security default also depends on a
build variable.

## Other

- `trackIsHealthy` has `TODO` notes for real content checks (silent audio,
  black video). They are not implemented.
- `fetchWithRecordedHistory` calls `JSON.parse` on each string body.
- The negotiation queue has no time limit for a task. A `fetch` that does
  not return stops all negotiations of the instance.
- An offer can contain media sections of transceivers that are not in the
  track list of the request (a transceiver added while a different batch is
  in the queue). The SFU behavior for this condition is not known.
