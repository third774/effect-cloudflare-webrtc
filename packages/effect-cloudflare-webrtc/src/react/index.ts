import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore
} from "react";

import { Store } from "../client/Readable";
import type { BroadcastTrack } from "../client/sources";
import { broadcastOutput, requireBroadcast } from "../internal/Broadcast";

import type {
  RealtimeClient,
  PulledTrack,
  PushedTrack
} from "../client/RealtimeClient";
import type { Readable } from "../client/Readable";
import type { PullState, PushState, TrackMetadata } from "../client/types";

/** The current value of a `Readable`. The component renders on each change. */
export function useReadable<T>(readable: Readable<T>): T {
  const subscribe = useCallback(
    (onChange: () => void) => {
      // A `Readable` calls a new listener immediately. React reads the
      // value itself after it subscribes, so that call is not necessary.
      let subscribed = false;
      const unsubscribe = readable.subscribe(() => {
        if (subscribed) onChange();
      });
      subscribed = true;
      return unsubscribe;
    },
    [readable]
  );
  return useSyncExternalStore(subscribe, readable.get, readable.get);
}

// The values of a hook before its handle exists.
const noPushState = new Store<PushState>({ _tag: "WaitingForTrack" });
const noPullState = new Store<PullState>({ _tag: "WaitingForMetadata" });
const noMetadata = new Store<TrackMetadata | undefined>(undefined);
const noTrack = new Store<MediaStreamTrack | undefined>(undefined);

/**
 * Pushes a track while the component is mounted. A new `source` value
 * replaces the track with no new negotiation. New `sendEncodings` are
 * applied to the sender.
 */
export function usePushedTrack(
  realtime: RealtimeClient,
  source: BroadcastTrack,
  options: { sendEncodings?: RTCRtpEncodingParameters[] } = {}
): { metadata: TrackMetadata | undefined; state: PushState } {
  const [current] = useState(() =>
    broadcastOutput(new Store<MediaStreamTrack | undefined>(undefined))
  );
  const [pushed, setPushed] = useState<PushedTrack>();

  useEffect(() => {
    requireBroadcast(source);
    return source.subscribe(current.set);
  }, [current, source]);

  const encodings = JSON.stringify(options.sendEncodings ?? null);
  const latestEncodings = useRef(options.sendEncodings);
  latestEncodings.current = options.sendEncodings;
  const appliedEncodings = useRef(encodings);

  useEffect(() => {
    appliedEncodings.current = JSON.stringify(latestEncodings.current ?? null);
    const handle = realtime.push(current, {
      sendEncodings: latestEncodings.current
    });
    setPushed(handle);
    return () => {
      setPushed(undefined);
      void handle.close();
    };
  }, [realtime, current]);

  useEffect(() => {
    if (pushed === undefined || appliedEncodings.current === encodings) return;
    const previous = appliedEncodings.current;
    appliedEncodings.current = encodings;
    // The error is in the log of the client.
    pushed.setSendEncodings(latestEncodings.current ?? []).catch(() => {
      if (appliedEncodings.current === encodings) {
        appliedEncodings.current = previous;
      }
    });
  }, [pushed, encodings]);

  return {
    metadata: useReadable(pushed?.metadata ?? noMetadata),
    state: useReadable(pushed?.state ?? noPushState)
  };
}

/**
 * Pulls a track while the component is mounted. New `metadata` pulls the
 * new track. A new `preferredRid` changes the simulcast layer with no new
 * track.
 */
export function usePulledTrack(
  realtime: RealtimeClient,
  metadata: TrackMetadata | undefined,
  options: { preferredRid?: string } = {}
): { track: MediaStreamTrack | undefined; state: PullState } {
  const [target] = useState(
    () => new Store<TrackMetadata | undefined>(undefined)
  );
  const [pulled, setPulled] = useState<PulledTrack>();

  const sessionId = metadata?.sessionId;
  const trackName = metadata?.trackName;
  useEffect(() => {
    target.set(
      sessionId === undefined || trackName === undefined
        ? undefined
        : { sessionId, trackName, location: "remote" }
    );
  }, [target, sessionId, trackName]);

  const latestRid = useRef(options.preferredRid);
  latestRid.current = options.preferredRid;
  const appliedRid = useRef(latestRid.current ?? "");

  useEffect(() => {
    appliedRid.current = latestRid.current ?? "";
    const handle = realtime.pull(target, {
      preferredRid: latestRid.current
    });
    setPulled(handle);
    return () => {
      setPulled(undefined);
      void handle.close();
    };
  }, [realtime, target]);

  const nextRid = options.preferredRid ?? "";
  useEffect(() => {
    if (pulled === undefined || appliedRid.current === nextRid) return;
    const previous = appliedRid.current;
    appliedRid.current = nextRid;
    // The error is in the log of the client.
    pulled.setPreferredRid(nextRid).catch(() => {
      if (appliedRid.current === nextRid) appliedRid.current = previous;
    });
  }, [pulled, nextRid]);

  return {
    track: useReadable(pulled?.track ?? noTrack),
    state: useReadable(pulled?.state ?? noPullState)
  };
}
