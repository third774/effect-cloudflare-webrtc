import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as References from "effect/References";

export type LogLevel = "none" | "error" | "warn" | "info" | "debug";

export interface LogEntry {
  readonly level: Exclude<LogLevel, "none">;
  /** The parts of the message, as for `console.log`. */
  readonly message: ReadonlyArray<unknown>;
  readonly date: Date;
}

const order: ReadonlyArray<LogLevel> = [
  "none",
  "error",
  "warn",
  "info",
  "debug"
];

let globalLevel: LogLevel = "warn";

/**
 * Sets the log level of the media sources (`createMicrophoneSource` and the others) and of
 * each client that has no `logLevel` option. Default: "warn".
 */
export function setLogLevel(level: LogLevel): void {
  globalLevel = level;
}

const toConsole = (entry: LogEntry) => {
  console[entry.level]("[effect-cloudflare-webrtc]", ...entry.message);
};

/** Sends the logs of the Effect core to the console or to a function. */
export const loggerLayer = (options: {
  readonly logLevel?: LogLevel | undefined;
  readonly logger?: ((entry: LogEntry) => void) | undefined;
}): Layer.Layer<never> => {
  const write = options.logger ?? toConsole;
  const logger = Logger.make<unknown, void>(({ logLevel, message, date }) => {
    const level: LogEntry["level"] =
      logLevel === "Fatal" || logLevel === "Error"
        ? "error"
        : logLevel === "Warn"
          ? "warn"
          : logLevel === "Info"
            ? "info"
            : "debug";
    const limit = options.logLevel ?? globalLevel;
    if (order.indexOf(level) > order.indexOf(limit)) return;
    write({
      level,
      message: Array.isArray(message) ? message : [message],
      date
    });
  });
  return Layer.merge(
    Logger.layer([logger]),
    // The logger filters. The level can change while the page runs.
    Layer.succeed(References.MinimumLogLevel, "All")
  );
};
