import type { ConnectionStats } from "../src/effect/client/index";

// What a live test page gives to the runner. The Effect page and the plain
// page have the same functions.
interface Metadata {
  readonly sessionId: string;
  readonly trackName: string;
  readonly location: "remote";
}

export type HistoryEntry =
  | {
      readonly type: "request";
      readonly method: string;
      readonly endpoint: string;
      readonly body: unknown;
    }
  | {
      readonly type: "response";
      readonly endpoint: string;
      readonly status: number;
      readonly body: unknown;
    };

/** A response that the page gives to one request, in place of the server. */
export interface PlannedFailure {
  /** Part of the request URL, for example "tracks/new". */
  readonly path: string;
  readonly status: number;
  readonly body: unknown;
}

export interface LiveApi {
  listen(): void;
  readonly messages: unknown[];
  readonly log: string[];
  readonly publishedMetadata: Metadata[];
  /** Pushes a canvas track. The metadata arrives in `publishedMetadata`. */
  publish(trackName: string): Promise<void>;
  unpublish(trackName: string): Promise<void>;
  /** Closes the tracks in the same turn of the event loop, so that they batch. */
  unpublishMany(trackNames: ReadonlyArray<string>): Promise<void>;
  /** The state of the push with this track name. */
  pushState(
    trackName: string
  ): Promise<{ tag: string; error: unknown } | undefined>;
  /**
   * The next request whose URL contains `path` gets this response from the
   * page. The request does not go to the server.
   */
  failNext(failure: PlannedFailure): void;
  /** Pulls a track into a video element. `update` gives it new metadata. */
  subscribe(name: string, metadata: Metadata): Promise<void>;
  update(name: string, metadata: Metadata): Promise<boolean>;
  unsubscribe(name: string): Promise<void>;
  /** How many tracks the pull gave, and the bytes that the last one received. */
  received(name: string): Promise<{ tracks: number; bytes: number }>;
  pullState(name: string): Promise<{ tag: string; error: unknown } | undefined>;
  setPreferredRid(name: string, rid: string): Promise<string>;
  session(): Promise<{
    tag: string;
    sessionId: string | undefined;
    connectionState: string | undefined;
  }>;
  /** The first sample of the statistics, after `interval` milliseconds. */
  stats(interval: number): Promise<ConnectionStats>;
  /** Ends the current peer connection. */
  killConnection(): boolean;
  history(): Promise<ReadonlyArray<HistoryEntry>>;
}

declare global {
  interface Window {
    live: LiveApi;
  }
}
