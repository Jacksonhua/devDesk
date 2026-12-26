/**
 * Share one in-flight invocation for identical read keys.
 *
 * React StrictMode mounts page effects twice in development; both calls then arrive
 * at the same IPC read before the first has settled. Joining the pending promise
 * avoids paying for (and rendering from) the same database/collector read twice.
 * The entry is removed as soon as the promise settles, so this is not a cache and a
 * later call always reads fresh data.
 */
const inFlightReads = new Map<string, Promise<unknown>>();

export function dedupeInFlightRead<T>(key: string, start: () => Promise<T>): Promise<T> {
  const existing = inFlightReads.get(key);
  if (existing !== undefined) return existing as Promise<T>;
  let promise: Promise<T>;
  try {
    // Promise.resolve keeps a (test) double that returns a non-promise value safe
    // to share; a synchronous throw stays a rejection instead of escaping callers.
    promise = Promise.resolve(start());
  } catch (error) {
    return Promise.reject(error);
  }
  inFlightReads.set(key, promise);
  const cleanup = () => {
    if (inFlightReads.get(key) === promise) inFlightReads.delete(key);
  };
  promise.then(cleanup, cleanup);
  return promise;
}
