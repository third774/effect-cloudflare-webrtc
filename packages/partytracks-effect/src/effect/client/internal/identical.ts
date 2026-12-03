import * as Option from "effect/Option";

/**
 * The same value or the same object. `Stream.changes` compares by structure,
 * which reads each property of the object. That is slow for a browser
 * object such as a `MediaStreamTrack`, and it does not end for some.
 */
export const identical = <A>(a: A, b: A): boolean =>
  Object.is(a, b) ||
  (Option.isOption(a) &&
    Option.isOption(b) &&
    (Option.isSome(a)
      ? Option.isSome(b) && Object.is(a.value, b.value)
      : Option.isNone(b)));
