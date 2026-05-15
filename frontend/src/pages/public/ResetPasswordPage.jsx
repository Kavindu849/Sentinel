import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { supabase } from '../../lib/supabaseClient.js'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { LoadingPanel } from '../../components/LoadingPanel.jsx'
import { withTimeout } from '../../lib/withTimeout.js'

// Hard upper bound on the password-update network call. The GoTrue
// PUT /auth/v1/user round-trip should complete in well under a second;
// 10 s leaves comfortable slack and still surfaces a clean error if the
// host is unreachable instead of leaving the form on "Saving..." forever.
const UPDATE_PASSWORD_TIMEOUT_MS = 10_000

// Strip any sb-* keys that supabase-js owns out of localStorage. We do
// this manually after a successful password change because
// supabase.auth.signOut() acquires the same internal Web Lock as
// supabase.auth.updateUser() — which is exactly the lock that hangs on
// this page (see onSubmit comment). Wiping the storage directly is
// synchronous, lock-free, and is what supabase-js does internally inside
// signOut() anyway.
function wipeLocalSession() {
  try {
    const doomed = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith('sb-')) doomed.push(k)
    }
    doomed.forEach((k) => localStorage.removeItem(k))
  } catch (e) {
    // localStorage can throw in private mode / when quota is exceeded;
    // nothing actionable for us here, just don't break the redirect.
    console.warn('[reset] wipeLocalSession failed', e?.message ?? e)
  }
}

export function ResetPasswordPage() {
  const { register, handleSubmit, formState: { errors, isSubmitting }, watch } = useForm()
  const [error, setError] = useState(null)
  const [done, setDone] = useState(false)
  // ready=true means we're confident the user landed here from a working
  // recovery link (Supabase auth has populated a session in response to the
  // ?code= / hash on the redirect). Without this guard the page renders the
  // form even if the link is missing/expired, the user types a new password,
  // and the GoTrue PUT then fails with a confusing "Auth session missing!".
  const [ready, setReady] = useState(false)
  const [linkInvalid, setLinkInvalid] = useState(false)
  const navigate = useNavigate()

  // Cache the recovery session as soon as it lands so onSubmit can pull
  // an access token out of it without ever touching supabase.auth.* (see
  // the onSubmit comment for why we have to bypass the supabase-js auth
  // surface entirely on this page).
  const sessionRef = useRef(null)

  useEffect(() => {
    let cancel = false
    // detectSessionInUrl in supabaseClient picks up the recovery code on
    // mount and emits a PASSWORD_RECOVERY auth event. We listen for it AND
    // poll getSession() once to catch the case where the session was already
    // hydrated before this page mounted (e.g. an HMR reload).
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (session) sessionRef.current = session
      if (event === 'PASSWORD_RECOVERY' || (session && event === 'SIGNED_IN')) {
        if (!cancel) setReady(true)
      }
    })
    supabase.auth.getSession().then(({ data }) => {
      if (cancel) return
      if (data.session) {
        sessionRef.current = data.session
        setReady(true)
      } else {
        // Give detectSessionInUrl a moment to swap the recovery code into a
        // session before declaring the link invalid — otherwise users hit a
        // brief flash of "invalid" on a perfectly good link.
        setTimeout(() => {
          if (cancel) return
          supabase.auth.getSession().then(({ data: d2 }) => {
            if (cancel) return
            if (d2.session) {
              sessionRef.current = d2.session
              setReady(true)
            } else {
              setLinkInvalid(true)
            }
          })
        }, 1500)
      }
    })
    return () => {
      cancel = true
      sub.subscription.unsubscribe()
    }
  }, [])

  const onSubmit = async ({ password }) => {
    setError(null)
    console.log('[reset] update start')

    // Why not supabase.auth.updateUser({ password })?
    // ----------------------------------------------
    // supabase-js wraps every auth-surface call (updateUser, signOut,
    // getSession, refreshSession, ...) in a navigator.locks-based Web
    // Lock so multiple tabs can't fight over token refresh. On this
    // page that lock is contended with detectSessionInUrl's recovery-
    // code exchange and, in dev, the StrictMode double-mount of the
    // PASSWORD_RECOVERY listener — so the call would hang indefinitely
    // (the user reported a 10s timeout firing with no /auth/v1/user
    // request ever appearing in the Network tab).
    //
    // We sidestep the lock by hitting GoTrue's PUT /auth/v1/user
    // endpoint directly with fetch(), using the access token that the
    // useEffect above captured into sessionRef as soon as the recovery
    // session was hydrated. Same exact wire format as supabase-js, no
    // lock involved.
    const accessToken = sessionRef.current?.access_token
    if (!accessToken) {
      setError(
        'Your reset link has expired or was already used. Please request a fresh one.',
      )
      return
    }

    const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
    const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY
    const t0 = performance.now()
    try {
      await withTimeout(
        (async () => {
          const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
            method: 'PUT',
            headers: {
              apikey: anonKey,
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({ password }),
          })
          const text = await res.text()
          let body = null
          if (text) {
            try { body = JSON.parse(text) } catch { body = { msg: text } }
          }
          console.log('[reset] update timing', {
            elapsed_ms: Math.round(performance.now() - t0),
            status: res.status,
            ok: res.ok,
          })
          if (!res.ok) {
            // GoTrue surfaces the human-readable message under `msg`
            // (legacy) or `error_description` / `error` (newer envelope).
            const msg =
              body?.msg ||
              body?.error_description ||
              body?.error ||
              body?.message ||
              `Update failed (HTTP ${res.status}).`
            throw new Error(msg)
          }
          return body
        })(),
        UPDATE_PASSWORD_TIMEOUT_MS,
        "Updating your password is taking longer than expected. Please try again, or request a fresh reset link.",
      )
    } catch (err) {
      console.warn('[reset] update failed', err?.message ?? err)
      setError(err?.message ?? 'Could not update your password. Please try again.')
      return
    }

    console.log('[reset] update ok')
    // Show the confirmation immediately. Everything below is cleanup that
    // runs in parallel with (or after) the user seeing "Password updated".
    setDone(true)

    // Local cleanup: synchronously drop the recovery session out of
    // localStorage so the next AuthProvider mount sees no session and
    // genuinely starts logged-out. Doing this ourselves (rather than
    // awaiting supabase.auth.signOut) keeps us off the same Web Lock
    // that hung updateUser above.
    wipeLocalSession()

    // Server cleanup: tell GoTrue to invalidate the refresh token. Pure
    // fire-and-forget — if the host is slow we don't care, the local
    // session is already gone and the new password is in effect.
    fetch(`${supabaseUrl}/auth/v1/logout`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${accessToken}`,
      },
    }).catch((e) => console.warn('[reset] background logout', e?.message ?? e))

    // Hard navigate (window.location.replace) instead of React Router's
    // navigate(): a full page load forces AuthProvider to re-mount and
    // re-read localStorage (which we just wiped), guaranteeing the user
    // hits /login as a logged-out visitor. With a SPA navigate the in-
    // memory `session`/`profile` in AuthProvider would still be the old
    // recovery session, and LoginPage's auto-prompt useEffect would try
    // to redirect them straight back into /app/* with the stale session.
    setTimeout(() => {
      window.location.replace('/login')
    }, 1500)
  }

  if (done) {
    return (
      <div className="card auth-card">
        <h1 className="card__title">Password updated</h1>
        <div className="panel panel--success">
          Your password has been changed. Use it the next time you sign in.
        </div>
        <p>Redirecting you to sign in shortly...</p>
        <div className="form-actions">
          {/* Plain anchor (not <Link>) so the click triggers a full page
              load — see the comment in onSubmit's setTimeout for why. */}
          <a href="/login" className="btn">Sign in now</a>
        </div>
      </div>
    )
  }

  if (linkInvalid) {
    return (
      <div className="card auth-card">
        <h1 className="card__title">Reset link invalid</h1>
        <p>
          This password-reset link is missing or has expired. Please request a fresh
          one from the sign-in page.
        </p>
        <div className="form-actions">
          <Link to="/forgot-password" className="btn">Request a new link</Link>
          <Link to="/login" className="btn btn--secondary">Back to sign in</Link>
        </div>
      </div>
    )
  }

  if (!ready) return <LoadingPanel label="Verifying reset link..." />

  return (
    <div className="card auth-card">
      <h1 className="card__title">Set a new password</h1>
      {error && <ErrorPanel message={error} />}
      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        <div className="field">
          <label htmlFor="password">New password</label>
          <input
            id="password"
            type="password"
            autoComplete="new-password"
            {...register('password', { required: 'Required', minLength: { value: 8, message: 'At least 8 characters' } })}
          />
          {errors.password && <div className="field__error">{errors.password.message}</div>}
        </div>
        <div className="field">
          <label htmlFor="confirm">Confirm password</label>
          <input
            id="confirm"
            type="password"
            autoComplete="new-password"
            {...register('confirm', {
              required: 'Required',
              validate: (v) => v === watch('password') || 'Passwords do not match',
            })}
          />
          {errors.confirm && <div className="field__error">{errors.confirm.message}</div>}
        </div>
        <div className="form-actions">
          <button className="btn" type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Saving...' : 'Update password'}
          </button>
          <Link to="/login" className="btn btn--secondary">Cancel</Link>
        </div>
      </form>
    </div>
  )
}
