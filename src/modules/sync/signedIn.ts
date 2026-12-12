/** The signed-in account changed during a transfer: it stops (see `signedInOnly`). */
export class AccountChangedError extends Error {
  constructor() {
    super("The signed-in account changed during the sync.");
    this.name = "AccountChangedError";
  }
}

type Calls<T> = { [K in keyof T]: T[K] extends (...args: infer A) => Promise<infer R> ? (...args: A) => Promise<R> : never };

/**
 * `remote` for as long as `stillSignedIn()`: once the signed-in account changed, every call
 * rejects with AccountChangedError, so nothing of one account is written to another's files
 * (see engine.syncAs, which does the same for the records).
 */
export function signedInOnly<T extends Calls<T>>(remote: T, stillSignedIn: () => boolean): T {
  const out = {} as Record<string, unknown>;
  // The methods of a plain object and of a class instance (on its prototypes) alike.
  for (let from: object | null = remote; from && from !== Object.prototype; from = Object.getPrototypeOf(from)) {
    for (const name of Object.getOwnPropertyNames(from)) {
      const call = (remote as Record<string, unknown>)[name];
      if (name === "constructor" || name in out || typeof call !== "function") continue;
      out[name] = (...args: unknown[]) => (stillSignedIn() ? call.apply(remote, args) : Promise.reject(new AccountChangedError()));
    }
  }
  return out as T;
}
