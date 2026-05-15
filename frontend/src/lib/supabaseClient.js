import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!url || !anonKey) {
  // Surface this loudly during dev so a missing env file is obvious.
  // eslint-disable-next-line no-console
  console.error(
    'Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY. Copy frontend/.env.example to frontend/.env and fill in the values.',
  )
}

// ---------------------------------------------------------------------------
// boundedAuthLock — replacement for supabase-js's default navigator.locks
// wrapper that NEVER blocks the UI for more than LOCK_ACQUIRE_CAP_MS.
//
// Why this exists
// ---------------
// supabase-js (auth-js) serialises every auth-surface operation
// (getSession, refresh, updateUser, signOut, ...) through a single
// `lock-${storageKey}` Web Lock so multiple tabs can't fight over token
// refresh. Some internal call sites pass `acquireTimeout = -1` ("wait
// forever"). When the holding operation is slow (cold Supabase project,
// stalled SMTP, network blip), every subsequent auth-using call queues
// behind it indefinitely.
//
// Symptoms we kept hitting before this lock:
//   * "Verifying your code, hold on a moment..." spinning forever after
//     the verify_email_otp RPC actually succeeded.
//   * "Saving..." button on the password-reset page stuck because the
//     update went through but signOut couldn't acquire the lock.
//   * "Submit suggestion" button stuck disabled on the new-catalog-request
//     form because the .insert()'s implicit auth read couldn't complete.
//   * "Data doesn't display until I refresh after switching tabs" — the
//     visibility-change-triggered refresh held the lock through a slow
//     network hop and starved every page-mount fetch behind it.
//
// What this implementation does
// -----------------------------
// 1. acquireTimeout === 0  → unchanged (try once via { ifAvailable: true }).
// 2. acquireTimeout  >  0  → clamp to the cap, abort with an AbortSignal.
// 3. acquireTimeout  <  0  → translate "wait forever" to the cap.
// 4. If the cap fires before we acquire, log a single warning and run the
//    operation lock-free as a best-effort fallback. This means in pure
//    multi-tab refresh races the loser may try to refresh too, but that's
//    a far better failure mode (worst case: one tab gets signed out and
//    the user logs back in) than a UI that's frozen forever.
// 5. No browser locks API at all (e.g. SSR / Node test runner) → run the
//    op directly. Same behaviour supabase-js falls back to itself.
// ---------------------------------------------------------------------------
const LOCK_ACQUIRE_CAP_MS = 10_000

async function boundedAuthLock(name, acquireTimeout, fn) {
  if (typeof globalThis === 'undefined' ||
      typeof globalThis.navigator === 'undefined' ||
      typeof globalThis.navigator.locks === 'undefined' ||
      typeof globalThis.navigator.locks.request !== 'function') {
    return await fn()
  }
  const locks = globalThis.navigator.locks

  // Fast path: don't-wait semantics. supabase-js uses this for inline
  // session reads that should fail fast rather than block the caller.
  if (acquireTimeout === 0) {
    return await locks.request(
      name,
      { mode: 'exclusive', ifAvailable: true },
      async (lock) => {
        if (!lock) {
          // Mirror supabase-js's own NavigatorLockAcquireTimeoutError
          // shape so its catch sites recognise it.
          const err = new Error(
            `Acquiring an exclusive Navigator LockManager lock "${name}" immediately failed`,
          )
          err.name = 'NavigatorLockAcquireTimeoutError'
          throw err
        }
        return await fn()
      },
    )
  }

  const cap = acquireTimeout < 0
    ? LOCK_ACQUIRE_CAP_MS
    : Math.min(acquireTimeout, LOCK_ACQUIRE_CAP_MS)

  const ctrl = new AbortController()
  const tid = setTimeout(() => ctrl.abort(), cap)
  try {
    return await locks.request(
      name,
      { mode: 'exclusive', signal: ctrl.signal },
      async (lock) => {
        if (!lock) throw new Error('lock not granted')
        return await fn()
      },
    )
  } catch (e) {
    if (e?.name === 'AbortError') {
      // Best-effort fallback. We accept the small multi-tab race risk in
      // exchange for a UI that never freezes. See the file-level comment.
      console.warn(
        `[supabase] auth lock '${name}' wait exceeded ${cap}ms; proceeding lock-free`,
      )
      return await fn()
    }
    throw e
  } finally {
    clearTimeout(tid)
  }
}

// ---------------------------------------------------------------------------
// timedFetch — every Supabase HTTP request is forced through here so we can
// guarantee a hard upper bound on how long the underlying socket can stay
// in flight, AND so we get one transparent retry when the first attempt
// dies on a stale TCP socket.
//
// Why this exists (it's not the same problem as boundedAuthLock above)
// --------------------------------------------------------------------
// boundedAuthLock prevents supabase-js's *internal* Web Lock from hanging
// the auth client. It does NOT cancel an in-flight `fetch()`. The bug we
// kept hitting after that was different: when a browser tab regains focus
// after being backgrounded, the underlying TCP connection to the Supabase
// edge can be in a half-open state (intermediate proxy timed it out, but
// the browser still believes it's alive). The next request goes out on
// that dead socket, the server never receives it, and the fetch promise
// just sits there forever. A JS-side `setTimeout` (e.g. our withTimeout
// helper) does fire after its delay, but it can only reject the awaiting
// caller — the underlying fetch promise still never settles, which means
// any page that does
//
//     try { await supabase.from(...) } finally { setLoading(false) }
//
// keeps `loading=true` forever and the spinner stays on screen until the
// user reloads the page. Exactly the symptom reported as "internal tabs
// refreshing indefinitely after switching browser tabs".
//
// AbortController.abort() is the only mechanism the platform gives us to
// actually tear that fetch down. Wiring our own controller into every
// Supabase request closes that loophole once and for all — every
// `.from(...)`, `.functions.invoke(...)`, `.auth.*` call now has a real
// 12 s ceiling, after which the browser releases the socket.
//
// The transparent one-shot retry
// ------------------------------
// Aborting the first attempt is necessary but not sufficient: the abort
// only kills the HTTP/2 stream, not the underlying TCP connection. If the
// caller immediately re-fires (e.g. because the user clicks our Retry
// button), the new request goes out on the *same* dead socket and hangs
// for another 12 s. The fix is to wait briefly inside timedFetch so the
// browser has time to detect the dead socket via HTTP/2 PING and reap it,
// then re-try once on a fresh connection. In practice this turns the
// stale-tab failure mode from "spinner forever, click Retry, spinner
// again" into a single transparent ~13 s wait.
//
// Idempotency: GET / HEAD / OPTIONS are always safe to retry. Mutations
// (POST/PUT/PATCH/DELETE) are not, with one exception — POST
// `/auth/v1/token` is the token-refresh endpoint and is safe to repeat,
// because the worst case is two refreshes in a row.
//
// Caller-supplied AbortSignals (rare — supabase-js doesn't pass one for
// the operations we care about, but the door is left open) abort BOTH
// attempts and are NOT considered timeouts — we never retry a caller
// cancellation.
// ---------------------------------------------------------------------------
const FETCH_TIMEOUT_MS = 12_000
const FETCH_RETRY_DELAY_MS = 1_500

const TIMEOUT_MESSAGE =
  'Request timed out — the Supabase server took too long to respond. Please try again.'

function isIdempotent(method, url) {
  const m = (method || 'GET').toUpperCase()
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return true
  // Token refresh is the one POST that is safe to repeat — at worst we
  // burn a second refresh round-trip.
  try {
    const u = typeof url === 'string' ? url : url?.url || ''
    if (m === 'POST' && u.includes('/auth/v1/token')) return true
  } catch {
    // ignore — fall through to false
  }
  return false
}

function attemptOnce(input, init, callerSignal) {
  const ctrl = new AbortController()
  const timeoutErr = new Error(TIMEOUT_MESSAGE)
  timeoutErr.name = 'TimeoutError'
  const tid = setTimeout(() => ctrl.abort(timeoutErr), FETCH_TIMEOUT_MS)

  let removeCallerListener = null
  if (callerSignal) {
    if (callerSignal.aborted) {
      clearTimeout(tid)
      return Promise.reject(callerSignal.reason ?? new DOMException('aborted', 'AbortError'))
    }
    const onCallerAbort = () => ctrl.abort(callerSignal.reason)
    callerSignal.addEventListener('abort', onCallerAbort, { once: true })
    removeCallerListener = () =>
      callerSignal.removeEventListener('abort', onCallerAbort)
  }

  return fetch(input, { ...init, signal: ctrl.signal }).finally(() => {
    clearTimeout(tid)
    if (removeCallerListener) removeCallerListener()
  })
}

function timedFetch(input, init = {}) {
  const callerSignal = init.signal
  const method = init.method
  const canRetry = isIdempotent(method, input)

  return attemptOnce(input, init, callerSignal).catch((err) => {
    // Bail if the caller cancelled — that's deliberate and must not retry.
    if (callerSignal?.aborted) throw err
    // Only retry on OUR timeout, not on network errors that already
    // mean the socket is being torn down (those are surfaced verbatim).
    const isTimeout =
      err?.name === 'TimeoutError' ||
      (err?.name === 'AbortError' && err?.message === TIMEOUT_MESSAGE)
    if (!isTimeout || !canRetry) throw err

    return new Promise((resolve, reject) => {
      const tid = setTimeout(() => {
        attemptOnce(input, init, callerSignal).then(resolve, reject)
      }, FETCH_RETRY_DELAY_MS)
      if (callerSignal) {
        callerSignal.addEventListener(
          'abort',
          () => {
            clearTimeout(tid)
            reject(callerSignal.reason ?? new DOMException('aborted', 'AbortError'))
          },
          { once: true },
        )
      }
    })
  })
}

export const supabase = createClient(url ?? '', anonKey ?? '', {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: 'pkce',
    lock: boundedAuthLock,
  },
  global: {
    fetch: timedFetch,
  },
})

// supabase-js wraps non-2xx Edge Function responses in a FunctionsHttpError
// whose `.message` is the unhelpful string "Edge Function returned a non-2xx
// status code". The actual server message lives on `error.context` (a Response
// object). This helper unwraps it so callers see e.g. "A code was just sent.
// Please wait 33s before requesting another." instead of the generic shrug.
//
// Returns the parsed JSON body on success, or throws an Error whose message is
// the server's `error` field (or response body / status text as a fallback).
export async function invokeFunction(name, options = {}) {
  const { data, error } = await supabase.functions.invoke(name, options)
  if (error) {
    let serverMsg = null
    const ctx = error.context
    if (ctx && typeof ctx.text === 'function') {
      try {
        const raw = await ctx.text()
        if (raw) {
          try {
            const parsed = JSON.parse(raw)
            serverMsg =
              parsed?.error ||
              parsed?.message ||
              parsed?.msg ||
              (typeof parsed === 'string' ? parsed : null)
          } catch {
            serverMsg = raw
          }
        }
        if (!serverMsg && ctx.status) {
          serverMsg = `${ctx.status} ${ctx.statusText || ''}`.trim()
        }
      } catch {
        // ignore parse failures and fall back to error.message
      }
    }
    const wrapped = new Error(serverMsg || error.message || 'Edge function failed.')
    wrapped.cause = error
    wrapped.status = ctx?.status
    throw wrapped
  }
  // Some functions return { success: false, error: "..." } with a 2xx status.
  // Treat those as failures too so callers don't have to repeat the check.
  if (data && data.success === false) {
    const wrapped = new Error(data.error || data.message || 'Request failed.')
    wrapped.data = data
    throw wrapped
  }
  return data
}
