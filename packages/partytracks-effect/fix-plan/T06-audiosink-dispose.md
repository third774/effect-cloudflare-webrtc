# T06 Plain API: `AudioSink.dispose()` closes the attachments

- **Bugs:** BUG-51. Part 1: BUG-29.
- **Depends on:** nothing. Wave 1.
- **Branch:** `fix/T06-audiosink-dispose`

## Files you own

- `src/client/sources.ts`
- `src/effect/client/AudioSink.ts`
- `src/tests/plain/sources.test.ts`
- `src/tests/AudioSink.test.ts`

## Read first

- 02: `#### BUG-51`, Part 1 `#### BUG-29`.
- 05: section 4 (media sources, audio sink, laziness).
- `src/client/sources.ts` (`Lazy`, `createAudioSink`,
  `plainTrack.addTransform`), `src/effect/client/AudioSink.ts`.

## Not in this task

- BUG-50 (a `Readable` input that changes back to `undefined`) is deferred.
  Do not change `streamOf` or what `attach` does with `undefined`.

## The problem

Each `attach` makes its own root scope with `Scope.make()`. `dispose()`
closes only the sink scope. The attach fiber and its subscription stay
active: a later track goes back into the disposed element, and a `detach()`
after `dispose()` writes an empty `MediaStream` to `srcObject`.

## Required behavior

- The scope of each `attach` and of each `addTransform` is a child of the
  scope of the `Lazy` handle (`Scope.fork`), so that `dispose()` closes
  them. Add a small method to `Lazy` that gives a child scope.
- After `dispose()`:
  - `srcObject` stays `null`. A new value of an attached `Readable` does
    not change it. A `detach()` does not change it.
  - `attach(...)` does nothing and returns a function that does nothing.
- An `attach` that is called before the handle is ready, and a `dispose()`
  that comes before the handle is ready, also follow these rules.
- In the Effect `AudioSink` (`src/effect/client/AudioSink.ts`): after the
  scope of the sink closes, `attach` and its finalizer must not write to the
  element. (An Effect user can attach in a scope that lives longer than the
  sink.) A flag that the release step of the sink sets is sufficient.

## Tests

- `"BUG-51 dispose closes the attachments"`: attach track A, `dispose()`,
  emit track B. `srcObject` is `null`.
- `"BUG-51 detach after dispose does not change the element"`.
- `"BUG-51 attach after dispose does nothing"`.
- `"BUG-51 dispose closes the transforms"` (for `addTransform`).
- `"BUG-51 the Effect AudioSink does not write to the element after its
scope closes"` (in `AudioSink.test.ts`).
