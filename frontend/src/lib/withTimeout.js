// Race a promise against a timeout. Resolves with the original value or
// rejects with the supplied error after `ms` milliseconds.
//
// Why this exists: Supabase Edge Functions on the free tier cold-start
// in 30-60 s. supabase-js's `functions.invoke()` (and `fetch()`) have no
// built-in client-side timeout, so a hung or cold-starting function would
// otherwise leave the user staring at a spinner forever. Wrap any call
// that crosses the network — especially `invokeFunction(...)` — in this
// helper to put a hard upper bound on the wait and surface a friendly
// message instead.
//
// Picking the timeout:
//   - Quick verifications (Turnstile, Postgres RPCs): 5-15 s
//   - First-hit Edge Functions that may cold start: 30 s
//   - Anything that sends an email through SMTP: 30 s
export function withTimeout(promise, ms, errorMessage) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(errorMessage)), ms);
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}
