import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/**
 * One instance for the page. It is made for the first consumer and closed
 * when the last consumer goes away.
 */
function sharedForPage<A>(
  make: () => { readonly value: A; readonly close: () => void }
): Stream.Stream<A> {
  let consumers = 0;
  let current: { readonly value: A; readonly close: () => void } | undefined;
  return Stream.unwrap(
    Effect.acquireRelease(
      Effect.sync(() => {
        consumers++;
        current ??= make();
        return current.value;
      }),
      () =>
        Effect.sync(() => {
          consumers--;
          if (consumers === 0) {
            current?.close();
            current = undefined;
          }
        })
    ).pipe(
      Effect.map((value) => Stream.concat(Stream.make(value), Stream.never))
    )
  );
}

const userGestureEvents = [
  "click",
  "contextmenu",
  "auxclick",
  "dblclick",
  "mousedown",
  "mouseup",
  "pointerup",
  "touchend",
  "keydown",
  "keyup"
];

// After one audio context started in this page, the browser lets the next
// one start with no user gesture.
let audioContextStartedBefore = false;

/**
 * An audio track that cannot be heard. It sends a small quantity of data,
 * which lets a push complete while the microphone is muted.
 */
export const inaudibleAudioTrack: Stream.Stream<MediaStreamTrack> =
  sharedForPage(() => {
    const audioContext = new AudioContext();
    const oscillator = audioContext.createOscillator();
    oscillator.type = "triangle";
    oscillator.frequency.setValueAtTime(20, audioContext.currentTime);
    const gain = audioContext.createGain();
    // Some packets are sent although the gain is 0.
    gain.gain.setValueAtTime(0, audioContext.currentTime);
    oscillator.connect(gain);
    const destination = audioContext.createMediaStreamDestination();
    gain.connect(destination);
    const [track] = destination.stream.getAudioTracks();
    if (track === undefined) {
      throw new Error("The audio context gave no audio track");
    }

    let oscillatorStarted = false;
    const removeGestureListeners = () => {
      for (const gesture of userGestureEvents) {
        document.removeEventListener(gesture, resume, { capture: true });
      }
    };
    const resume = () => {
      audioContext.resume().then(removeGestureListeners, () => {
        // The browser needs a user gesture. The listeners stay.
      });
    };
    const onStateChange = () => {
      // Safari has the state "interrupted", which the type does not have.
      const state: string = audioContext.state;
      if (state === "running") {
        audioContextStartedBefore = true;
        if (!oscillatorStarted) {
          oscillator.start();
          oscillatorStarted = true;
        }
      }
      if (state === "suspended" || state === "interrupted") resume();
    };
    audioContext.addEventListener("statechange", onStateChange);

    if (audioContextStartedBefore) {
      resume();
    } else {
      for (const gesture of userGestureEvents) {
        document.addEventListener(gesture, resume, { capture: true });
      }
    }

    return {
      value: track,
      close: () => {
        track.stop();
        audioContext.removeEventListener("statechange", onStateChange);
        removeGestureListeners();
        audioContext.close().catch(() => {});
      }
    };
  });

/**
 * A black video track of 1280x720. The canvas is drawn again each second,
 * because a frame is sent only when the canvas changes.
 */
export const blackVideoTrack: Stream.Stream<MediaStreamTrack> = sharedForPage(
  () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const context = canvas.getContext("2d");
    const draw = () => {
      if (context === null) return;
      context.fillStyle = "black";
      context.fillRect(0, 0, canvas.width, canvas.height);
    };
    draw();
    const interval = setInterval(draw, 1000);
    const [track] = canvas.captureStream().getVideoTracks();
    if (track === undefined) {
      clearInterval(interval);
      throw new Error("The canvas gave no video track");
    }
    return {
      value: track,
      close: () => {
        track.stop();
        clearInterval(interval);
      }
    };
  }
);
