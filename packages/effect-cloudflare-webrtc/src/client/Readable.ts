declare global {
  interface SymbolConstructor {
    /** The interoperability symbol of observable libraries, for example RxJS. */
    readonly observable: symbol;
  }
}

/** What `rxjs.from()` and other observable libraries accept. */
export interface InteropObservable<T> {
  subscribe(observer: ((value: T) => void) | { next?: (value: T) => void }): {
    unsubscribe(): void;
  };
}

/** A value that changes. It always has a current value. */
export interface Readable<T> {
  /** The current value. */
  get(): T;
  /**
   * Calls the listener immediately with the current value, then for each
   * change. Returns a function that stops the subscription.
   */
  subscribe(listener: (value: T) => void): () => void;
  /** For observable libraries: `rxjs.from(readable)` works. */
  [Symbol.observable](): InteropObservable<T>;
}

/** A `Readable` that the application sets. */
export interface Writable<T> extends Readable<T> {
  set(value: T): void;
}

// The symbol exists only when an observable library defined it. The string
// is the name that the libraries use when it does not exist.
const observableKey: PropertyKey = (() => {
  const symbol: unknown = Reflect.get(Symbol, "observable");
  return typeof symbol === "symbol" ? symbol : "@@observable";
})();

export interface StoreOptions {
  /**
   * Called when the store gets its first subscriber. The function that it
   * returns is called when the last subscriber goes away.
   */
  readonly onActive?: () => () => void;
}

/** The implementation of `Readable` and `Writable`. */
export class Store<T> implements Writable<T> {
  private readonly listeners = new Set<(value: T) => void>();
  private deactivate: (() => void) | undefined;
  /** Goes up with each change of the value. */
  private version = 0;

  constructor(
    private value: T,
    private readonly options: StoreOptions = {}
  ) {
    Object.defineProperty(this, observableKey, {
      value: () => this.observable()
    });
  }

  get = (): T => this.value;

  set = (value: T): void => {
    if (Object.is(value, this.value)) return;
    this.value = value;
    const version = ++this.version;
    for (const listener of [...this.listeners]) {
      // A listener set a newer value, and each listener got it.
      if (version !== this.version) return;
      // A listener stopped the subscription of this listener.
      if (!this.listeners.has(listener)) continue;
      listener(value);
    }
  };

  subscribe = (listener: (value: T) => void): (() => void) => {
    // Each subscription is separate, also for the same function.
    const entry = (value: T) => listener(value);
    this.listeners.add(entry);
    if (this.listeners.size === 1) {
      this.deactivate = this.options.onActive?.();
    }
    listener(this.value);
    return () => {
      if (!this.listeners.delete(entry)) return;
      if (this.listeners.size === 0) {
        this.deactivate?.();
        this.deactivate = undefined;
      }
    };
  };

  [Symbol.observable](): InteropObservable<T> {
    return this.observable();
  }

  private observable(): InteropObservable<T> {
    const interop: InteropObservable<T> = {
      subscribe: (observer) => {
        const unsubscribe = this.subscribe((value) => {
          if (typeof observer === "function") observer(value);
          else observer.next?.(value);
        });
        return { unsubscribe };
      }
    };
    // An observable must give itself for the same key.
    Object.defineProperty(interop, observableKey, { value: () => interop });
    return interop;
  }
}

/** A `Readable` that the application sets, for example from a WebSocket. */
export function writable<T>(initial: T): Writable<T> {
  return new Store(initial);
}

export function isReadable(value: unknown): value is Readable<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "get" in value &&
    "subscribe" in value &&
    typeof value.get === "function" &&
    typeof value.subscribe === "function"
  );
}
