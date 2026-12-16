import * as Stream from "effect/Stream";
import { writable } from "../../client/Readable";
import { broadcastOutput } from "../../internal/Broadcast";

export const fakeBroadcast = (track?: MediaStreamTrack) =>
  broadcastOutput(writable<MediaStreamTrack | undefined>(track));

export const fakeStream = <E, R>(
  tracks: Stream.Stream<MediaStreamTrack, E, R>
) => broadcastOutput(Stream.suspend(() => tracks));
