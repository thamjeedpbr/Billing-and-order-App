import { cache as reactCache } from "react";

/**
 * Per-request memoisation that also works in server actions.
 *
 * React's `cache()` memoises only while a page (RSC) is being rendered: in a server action it calls straight through,
 * so the sign-in check, the session query and the business-database lookup ran 4–5 times for one bill save (each
 * `getDb()` repeats them). `action()` (lib/actions.ts) runs its work inside `withRequestCache`, and functions wrapped
 * with `requestCache` remember their answer there; during a page render they use React's cache as before; anywhere
 * else (route handlers, scripts, tests, the browser) they call through, as before.
 *
 * Browser-safe: no static Node import. Next puts AsyncLocalStorage on globalThis for its server runtime.
 * Arguments must be primitives (they are joined into the key).
 */
type Store = Map<unknown, Map<string, unknown>>;
type Als = { getStore(): Store | undefined; run<R>(store: Store, fn: () => R): R };

let als: Als | null | undefined;
function storage(): Als | null {
  if (als === undefined) {
    const Ctor = (globalThis as { AsyncLocalStorage?: new () => Als }).AsyncLocalStorage;
    als = typeof window === "undefined" && typeof Ctor === "function" ? new Ctor() : null;
  }
  return als;
}

/** Run `fn` with its own request cache (nested calls share the outer one). */
export function withRequestCache<T>(fn: () => Promise<T>): Promise<T> {
  const a = storage();
  return !a || a.getStore() ? fn() : a.run(new Map(), fn);
}

/** Forget what this request remembered — after something changes who is signed in (a sign-in, "Log in as"). */
export function forgetRequestCache() {
  storage()?.getStore()?.clear();
}

export function requestCache<A extends Array<string | number | boolean | null | undefined>, R>(fn: (...args: A) => R): (...args: A) => R {
  const inRender = reactCache(fn);
  return (...args: A): R => {
    const store = storage()?.getStore();
    if (!store) return inRender(...args);
    let memo = store.get(fn);
    if (!memo) store.set(fn, (memo = new Map()));
    const key = args.map((a) => `${typeof a}:${String(a)}`).join("|");
    if (memo.has(key)) return memo.get(key) as R;
    const value = fn(...args);
    memo.set(key, value);
    return value;
  };
}
