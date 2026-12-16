// Shared by the client and React entry points, even in separate bundles.
const broadcast = Symbol.for("effect-cloudflare-webrtc/Broadcast");

export type Broadcast<T> = T & { readonly [broadcast]: true };

/** Mark only the output that follows the source's broadcast controls. */
export function broadcastOutput<T extends object>(output: T): Broadcast<T> {
  const marker: { readonly [broadcast]: true } = { [broadcast]: true };
  return Object.assign(output, marker);
}

export function requireBroadcast(output: object): void {
  if (!(broadcast in output)) {
    throw new TypeError("Pass the source's broadcastTrack to push");
  }
}
