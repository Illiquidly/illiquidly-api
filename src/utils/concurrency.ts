/**
 * Per key, runs at most one call at a time and keeps at most one more waiting.
 * Callers that arrive in between share the waiting call, so the result they get
 * never comes from work that started before they asked.
 */
export class Coalescer<T> {
  private readonly running = new Map<string, Promise<T>>();
  private readonly waiting = new Map<string, Promise<T>>();

  run(key: string, fn: () => Promise<T>): Promise<T> {
    const waiting = this.waiting.get(key);
    if (waiting) return waiting;

    const running = this.running.get(key);
    if (!running) return this.start(key, fn);

    const next = running
      .catch(() => undefined)
      .then(() => {
        this.waiting.delete(key);
        return this.start(key, fn);
      });
    this.waiting.set(key, next);
    return next;
  }

  private start(key: string, fn: () => Promise<T>): Promise<T> {
    const promise = fn().finally(() => this.running.delete(key));
    this.running.set(key, promise);
    return promise;
  }
}

/** Runs the calls that share a key one after the other. */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(fn);
    const tail = result
      .catch(() => undefined)
      .finally(() => {
        if (this.tails.get(key) === tail) this.tails.delete(key);
      });
    this.tails.set(key, tail);
    return result;
  }
}

/** Runs `task` when asked to, but no more often than every `intervalMs`. */
export class Throttled {
  private lastRun = -Infinity;
  private current?: Promise<void>;

  constructor(private readonly intervalMs: number, private readonly task: () => Promise<void>) {}

  run(): Promise<void> {
    if (this.current) return this.current;
    if (Date.now() - this.lastRun < this.intervalMs) return Promise.resolve();
    this.current = this.task()
      .then(() => {
        this.lastRun = Date.now();
      })
      .finally(() => {
        this.current = undefined;
      });
    return this.current;
  }
}

/** Waits for all the promises even if some fail, then throws the first error, if any. */
export async function settleAll<T>(promises: Promise<T>[]): Promise<T[]> {
  await Promise.allSettled(promises);
  return Promise.all(promises);
}
