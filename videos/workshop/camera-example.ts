import { writable, type TrackMetadata, type RealtimeClient, type DeviceSource } from "effect-cloudflare-webrtc/client";

// Each browser has its own client. Use a dedicated, authorized camera
// channel. The server relays Alice's JSON to Bob, including the latest
// publication for late joiners. Install Bob's listener before delivery.
// The app owns WebSocket reconnection. Rebind the sender on replacement
// so the current metadata is replayed without creating another push.
export function publishCamera(client: RealtimeClient, camera: DeviceSource) {
  // Start capture from a user gesture with await camera.startBroadcasting().
  const published = client.push(camera.broadcastTrack);

  function bind(socket: WebSocket) {
    const unsubscribe = published.metadata.subscribe(metadata => {
      if (metadata && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(metadata));
      }
    });

    // The subscription may have fired while the socket was connecting.
    const replay = () => {
      const metadata = published.metadata.get();
      if (metadata) socket.send(JSON.stringify(metadata));
    };
    socket.addEventListener("open", replay);
    return () => {
      socket.removeEventListener("open", replay);
      unsubscribe();
    };
  }
  // Call the unbind function before rebinding or leaving.
  // On leave, also close the publication and release the camera.
  return { published, bind };
}

export function receiveCamera(client: RealtimeClient, video: HTMLVideoElement) {
  const remoteCamera = writable<TrackMetadata | undefined>(undefined);
  const received = client.pull(remoteCamera);

  const detach = received.track.subscribe(track => {
    video.srcObject = track ? new MediaStream([track]) : null;
  });

  function bind(socket: WebSocket) {
    function onMessage(event: MessageEvent) {
      if (typeof event.data !== "string") return;
      let metadata;
      try { metadata = JSON.parse(event.data); } catch { return; }
      if (metadata?.location !== "remote" ||
          typeof metadata.sessionId !== "string" ||
          typeof metadata.trackName !== "string") return;
      remoteCamera.set(metadata);
    }
    socket.addEventListener("message", onMessage);
    return () => socket.removeEventListener("message", onMessage);
  }
  // Use an autoplay, muted, playsinline video element. Unbind before close.
  return { bind, async close() {
    detach();
    video.srcObject = null;
    await received.close();
  }};
}
