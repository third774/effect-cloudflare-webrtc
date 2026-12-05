import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Stream from "effect/Stream";

import { DevicePreferences } from "../../effect/client/DevicePreferences";
import { RealtimeClient as Core } from "../../effect/client/RealtimeClient";
import { RealtimeApi } from "../../effect/client/RealtimeApi";
import { runtimeServices } from "../../client/internal";
import {
  coreConfig,
  createRealtimeFromLayer
} from "../../client/RealtimeClient";
import { makeSources } from "../../client/sources";
import { FakeMediaBackend } from "../fakes/FakeMedia";
import { fakePrefix, FakeSfu } from "../fakes/FakeSfu";
import {
  FakeMediaStreamTrack,
  makeFakePeerConnections
} from "../fakes/FakeWebRtc";

import type { RealtimeClientOptions } from "../../client/RealtimeClient";

/** Waits until the check passes. The plain API runs on real time. */
export async function until<A>(
  check: () => A | undefined | false,
  timeout = 2000
): Promise<A> {
  const end = Date.now() + timeout;
  while (true) {
    const result = check();
    if (result !== undefined && result !== false) return result;
    if (Date.now() > end) {
      throw new Error(`The condition did not become true in ${timeout} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

export const sleep = (millis: number) =>
  new Promise((resolve) => setTimeout(resolve, millis));

/** The plain client on the fake SFU and the fake peer connections. */
export function makePlainClient(options: RealtimeClientOptions = {}) {
  const sfu = new FakeSfu();
  const fake = makeFakePeerConnections();
  const config = { ...coreConfig(options), prefix: fakePrefix };
  const layer = Core.layer(config).pipe(
    Layer.provide(fake.layer),
    Layer.provide(RealtimeApi.layer(config)),
    Layer.provide(sfu.layer)
  );
  return {
    sfu,
    peerConnections: fake.control,
    realtime: createRealtimeFromLayer(options, layer)
  };
}

const fallback = (kind: "audio" | "video") =>
  Stream.concat(
    Stream.make<[MediaStreamTrack]>(
      new FakeMediaStreamTrack(kind, `fallback ${kind}`)
    ),
    Stream.never
  );

/** The plain media sources on the fake browser. */
export function makePlainSources() {
  const media = new FakeMediaBackend();
  const runtime = ManagedRuntime.make(
    Layer.provideMerge(
      Layer.mergeAll(media.layer, DevicePreferences.layerMemory),
      runtimeServices({})
    )
  );
  return {
    media,
    runtime,
    ...makeSources(() => runtime, {
      audio: fallback("audio"),
      video: fallback("video")
    })
  };
}
