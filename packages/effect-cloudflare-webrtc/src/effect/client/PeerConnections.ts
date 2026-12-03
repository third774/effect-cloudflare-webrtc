import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type * as Scope from "effect/Scope";

/** Makes peer connections. Tests replace this service with a fake. */
export class PeerConnections extends Context.Service<
  PeerConnections,
  {
    /** The peer connection is closed when the scope closes. */
    readonly make: (
      configuration: RTCConfiguration
    ) => Effect.Effect<RTCPeerConnection, never, Scope.Scope>;
  }
>()("effect-cloudflare-webrtc/PeerConnections") {
  /** Uses the `RTCPeerConnection` of the browser. */
  static layerBrowser: Layer.Layer<PeerConnections> = Layer.succeed(
    PeerConnections,
    PeerConnections.of({
      make: (configuration) =>
        Effect.acquireRelease(
          Effect.sync(() => new RTCPeerConnection(configuration)),
          (peerConnection) => Effect.sync(() => peerConnection.close())
        )
    })
  );
}
