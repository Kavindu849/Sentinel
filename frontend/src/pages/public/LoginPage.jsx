import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { supabase, invokeFunction } from '../../lib/supabaseClient.js'
import { TurnstileWidget } from '../../components/TurnstileWidget.jsx'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { useAuth } from '../../context/AuthProvider.jsx'
import { ROLES } from '../../lib/constants.js'
import { withTimeout } from '../../lib/withTimeout.js'

const ROLE_HOME = {
  [ROLES.SYSTEM_ADMIN]: '/app/sysadmin/libraries',
  [ROLES.LIBRARY_ADMIN]: '/app/admin/staff',
  [ROLES.STAFF]: '/app/staff/catalog',
  [ROLES.MEMBER]: '/app/catalog',
}

// Hard upper bound on how long we'll wait for the verify_email_otp RPC.
// fetch() has no built-in timeout, so a hung request would otherwise
// leave the user staring at "Verifying..." forever. The RPC runs in-DB
// via PostgREST and steady-state completes in ~300-700 ms; 5 s leaves
// comfortable slack for cold-path overhead (TLS handshake on a fresh
// connection, pgsodium decrypt of the vault secret, cross-region RTT)
// without making a genuine hang feel indefinite.
const VERIFY_TIMEOUT_MS = 5_000

// Slightly more generous bound on the user-initiated "send code" call:
// request-email-otp can cold-start, and the SMTP send adds another
// second or two. 30 s comfortably covers both without making a genuine
// hang feel indefinite.
const SEND_OTP_TIMEOUT_MS = 30_000

export function LoginPage() {
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm()
  const [turnstileToken, setTurnstileToken] = useState('')
  const [error, setError] = useState(null)
  // mfa state lives only while we're waiting for the user to type the email OTP.
  // { sentAt: epochMs, expiresAt: ISO } — sentAt drives the resend cooldown.
  const [mfa, setMfa] = useState(null)
  const [mfaCode, setMfaCode] = useState('')
  const [busy, setBusy] = useState(false)
  // resending: true while a Resend code request is in flight (used to gate
  // the button so a fast double-click can't fire two simultaneous sends).
  const [resending, setResending] = useState(false)
  // Single source of truth for "we've already kicked off an OTP request for
  // this sign-in attempt". Without this guard, both onSubmit and the auto-
  // prompt useEffect race after sign-in and each fires request-email-otp,
  // costing two emails per sign-in. Reset by cancelMfa / finishLogin.
  const [otpInFlight, setOtpInFlight] = useState(false)
  const [info, setInfo] = useState(null)
  const navigate = useNavigate()
  const location = useLocation()
  const { session, profile, loading, patchProfile } = useAuth()
  const requestedFrom = location.state?.from?.pathname

  // Track which 6-digit codes we've already auto-submitted so the auto-submit
  // useEffect never re-fires for the same value (e.g. on a re-render after
  // setBusy(false)).
  const autoSubmittedRef = useRef(new Set())

  // One-shot guard for finishLogin / setMfa('awaiting_send') so the auto-
  // prompt useEffect cannot fire its work twice for the same sign-in. Without
  // this, a typical sign-in produced hundreds of `[login] auto-prompt: ...`
  // log entries because every AuthProvider state change (session set, then
  // profile set, then a redundant onAuthStateChange + StrictMode double-
  // invocation) re-ran the effect, and `navigate()` to the same path is a
  // no-op so there was no natural unmount to stop the loop.
  const handledRef = useRef(false)

  const finishLogin = async (extraProfilePatch = null, roleHint = null) => {
    if (handledRef.current) return
    handledRef.current = true
    // Apply any patch (e.g. mfa_passed_until from a verify response) to local
    // state immediately so RequireAuth, which runs on the very next render
    // after navigate(), sees the fresh value and doesn't bounce back to /login.
    let patchedProfile = null
    if (extraProfilePatch) {
      patchedProfile = patchProfile(extraProfilePatch)
    }
    // Use the profile already in AuthProvider context — by the time we
    // get here it's been loaded by onAuthStateChange (the OTP screen
    // can't even render without it). Calling refreshProfile() here would
    // hit supabase-js's auth lock, which has been observed to stay
    // contended after a slow supabase.functions.invoke('request-email-otp')
    // and would hang the navigation indefinitely. role doesn't change
    // mid-sign-in, so there's nothing a fresh DB read would tell us.
    const finalProfile = patchedProfile ?? profile
    // roleHint is a fallback for the no-MFA fast path: signInWithPassword
    // resolves before AuthProvider's onAuthStateChange listener has had time
    // to finish loadProfile(), which means `profile` from the useAuth()
    // closure can still be null when finishLogin runs. Without the hint we'd
    // fall through to the `/app/profile` default and a sysadmin would land
    // there instead of `/app/sysadmin/libraries`. onSubmit reads `role`
    // directly from the same DB query it uses for mfa_enabled and passes it
    // here so the role-aware redirect is race-free.
    const finalRole = finalProfile?.role ?? roleHint
    if (requestedFrom && requestedFrom.startsWith('/app/')) {
      console.log('[login] navigate -> requested', requestedFrom)
      navigate(requestedFrom, { replace: true })
      return
    }
    const home = ROLE_HOME[finalRole] ?? '/app/profile'
    console.log('[login] navigate -> home', home, 'role=', finalRole)
    navigate(home, { replace: true })
  }

  const turnstileEnabled = Boolean(import.meta.env.VITE_TURNSTILE_SITE_KEY)

  // Ask the edge function to send a fresh OTP. Used both for the first send
  // after sign-in and for "Resend code" on the verify form. invokeFunction
  // unwraps the function's actual error message (e.g. cooldown copy) instead
  // of the generic supabase-js "non-2xx" string. Wrapped in withTimeout so a
  // hung Edge Function (cold start gone wrong, SMTP provider unreachable)
  // can't leave the user staring at "Sending…" forever.
  const requestOtp = () =>
    withTimeout(
      invokeFunction('request-email-otp', {}),
      SEND_OTP_TIMEOUT_MS,
      "We couldn't reach the verification service. Please try again in a moment.",
    )

  const onSubmit = async ({ email, password }) => {
    console.log('[login] signin start', { email })
    setError(null)
    setInfo(null)
    // A previous sign-in attempt on this same mount may have set handledRef
    // (e.g. user landed on /login already signed in, then signed out via the
    // Cancel button on awaiting_send). Reset so this fresh sign-in's
    // post-auth branch can run.
    handledRef.current = false
    if (turnstileEnabled) {
      if (!turnstileToken) {
        setError('Please complete the bot-protection challenge before continuing.')
        return
      }
      try {
        const verifyData = await withTimeout(
          invokeFunction('verify-turnstile', {
            body: { token: turnstileToken, action: 'login' },
          }),
          15_000,
          "Bot-protection check timed out. Please try again.",
        )
        if (!verifyData?.success) {
          setError('Bot-protection check failed. Please refresh and try again.')
          return
        }
      } catch (err) {
        setError(err?.message ?? 'Bot-protection check failed. Please refresh and try again.')
        return
      }
    }

    const { data, error: signInErr } = await supabase.auth.signInWithPassword({ email, password })
    if (signInErr) {
      console.warn('[login] signInWithPassword failed', signInErr.message)
      setError(signInErr.message)
      return
    }
    if (!data?.session) {
      setError('Sign-in failed. Please try again.')
      return
    }
    console.log('[login] signin ok', { user_id: data.session.user.id })

    // Decide whether MFA is required: read the user's profile.mfa_enabled.
    // The session is now AAL1; selecting the row is allowed by RLS.
    // We also pull `role` here to seed finishLogin's roleHint fallback —
    // see finishLogin for why (race against AuthProvider.loadProfile).
    const { data: profile, error: profErr } = await supabase
      .from('profiles')
      .select('role, mfa_enabled, mfa_passed_until')
      .eq('user_id', data.session.user.id)
      .maybeSingle()
    if (profErr) {
      setError(profErr.message)
      return
    }

    // Already-valid MFA window (e.g. user signed back in within the
    // server-defined window — currently 2 h per device, set in the
    // verify_email_otp RPC): skip the prompt entirely.
    const stillValid =
      profile?.mfa_passed_until && new Date(profile.mfa_passed_until) > new Date()

    if (!profile?.mfa_enabled || stillValid) {
      console.log('[login] mfa skipped', {
        enabled: profile?.mfa_enabled,
        stillValid,
        role: profile?.role,
      })
      await finishLogin(null, profile?.role)
      return
    }

    // Don't burn an email yet. Show the "click to send" step and let the
    // user explicitly request the OTP from the awaiting_send UI. This avoids
    // the 60s server-side resend cooldown locking the user out if they
    // happened to bounce back to the login page or change their mind.
    console.log('[login] mfa required — awaiting user-initiated OTP send')
    handledRef.current = true // stop the auto-prompt effect from re-firing
    setMfa('awaiting_send')
  }

  // Verify the OTP against the backend, with a hard timeout so a hung
  // function can never leave the user stuck on "Verifying...". Both the
  // manual button click and the 6-digit auto-submit feed into this.
  const verifyOtp = async (code) => {
    if (busy) return
    if (!/^\d{6}$/.test(code)) {
      setError('Enter the 6-digit code from your email.')
      return
    }
    console.log('[mfa] verify start', { codeLen: code.length })
    setBusy(true)
    setError(null)
    setInfo(null)
    try {
      // Hit the verify_email_otp Postgres RPC over PostgREST directly with
      // fetch(), rather than `supabase.rpc(...)`. The supabase-js builder
      // path was observed to hang indefinitely from this call site —
      // `verify start` logged, no fetch ever went out, no Network row,
      // promise never resolved — most likely because supabase.auth's
      // internal Web Lock was still held by a sibling call. Bypassing
      // both `supabase.rpc()` and `supabase.auth.getSession()` removes
      // that lock entirely; the access token comes from the live
      // AuthProvider session in component scope.
      if (!session?.access_token) {
        throw new Error('Your session expired. Please sign in again.')
      }
      const accessToken = session.access_token
      const t0 = performance.now()
      const data = await withTimeout(
        (async () => {
          const url = `${import.meta.env.VITE_SUPABASE_URL}/rest/v1/rpc/verify_email_otp`
          const res = await fetch(url, {
            method: 'POST',
            headers: {
              apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({ p_code: code }),
          })
          const text = await res.text()
          let body = null
          if (text) {
            try { body = JSON.parse(text) } catch { body = { message: text } }
          }
          console.log('[mfa] verify timing', {
            elapsed_ms: Math.round(performance.now() - t0),
            status: res.status,
            ok: res.ok,
          })
          if (!res.ok) {
            // PostgREST surfaces a RAISE EXCEPTION's message in body.message
            // (e.g. "Incorrect code. 4 attempt(s) remaining."); the other
            // keys cover the rare PostgREST envelope variants.
            const msg =
              body?.message ||
              body?.error_description ||
              body?.error ||
              body?.hint ||
              `Verification failed (HTTP ${res.status}).`
            throw new Error(msg)
          }
          return body
        })(),
        VERIFY_TIMEOUT_MS,
        'Verification is taking longer than expected. Please wait a moment and try again, or request a new code.',
      )
      console.log('[mfa] verify ok', { mfa_passed_until: data?.mfa_passed_until })
      // handledRef was set to true earlier (when we transitioned to
      // 'awaiting_send') to suppress the auto-prompt useEffect from
      // re-firing on every AuthProvider state change. finishLogin uses
      // the same ref as its own "already navigated" dedup guard, so
      // without this reset finishLogin would early-return and the
      // successful MFA verify would silently leave the user stuck on
      // /login with mfa_passed_until already set on the server. Clear
      // the ref so finishLogin can claim it for navigation dedup.
      handledRef.current = false
      // Patch the cached profile so RequireAuth sees the fresh
      // mfa_passed_until on the same tick we navigate.
      await finishLogin(
        data?.mfa_passed_until ? { mfa_passed_until: data.mfa_passed_until } : null,
      )
    } catch (err) {
      console.warn('[mfa] verify failed', err?.message ?? err)
      setError(err?.message ?? 'Verification failed unexpectedly.')
      // Deliberately DO NOT remove `code` from autoSubmittedRef here.
      // Removing it would let the auto-submit useEffect fire the same
      // 6-digit string again as soon as `busy` flips back to false —
      // which is exactly the loop we used to see in the logs:
      //   verify start → verify failed (timeout) → auto-submit (same code)
      //   → verify start → ...
      // If the previous attempt actually succeeded server-side the OTP
      // is now consumed and the second attempt fails with "No pending
      // code", which is misleading. Keeping the code in the set forces
      // the user to make an explicit decision (Resend or fix typing).
    } finally {
      setBusy(false)
    }
  }

  const submitMfa = (e) => {
    e.preventDefault()
    if (!mfa) return
    autoSubmittedRef.current.add(mfaCode) // mark so the auto-submit doesn't re-fire
    void verifyOtp(mfaCode)
  }

  // Auto-submit as soon as the user has typed (or pasted) all 6 digits. Most
  // users expect the OTP screen to "just go" after the last digit lands;
  // requiring a manual button click was the main reason the previous flow
  // felt broken.
  useEffect(() => {
    if (!mfa || busy) return
    if (mfaCode.length !== 6) return
    if (autoSubmittedRef.current.has(mfaCode)) return
    console.log('[mfa] auto-submit', { code: mfaCode.replace(/\d(?=\d{2})/g, '*') })
    autoSubmittedRef.current.add(mfaCode)
    void verifyOtp(mfaCode)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mfaCode, mfa, busy])

  const sendOtp = async () => {
    if (otpInFlight) return
    setOtpInFlight(true)
    setError(null)
    setInfo(null)
    try {
      const sent = await requestOtp()
      setMfaCode('')
      autoSubmittedRef.current.clear()
      setMfa({ sentAt: Date.now(), expiresAt: sent?.expires_at ?? null })
    } catch (err) {
      setError(err?.message ?? 'Could not send the verification code.')
    } finally {
      // Always reset, even on success: the awaiting_send screen has unmounted
      // so the flag is no longer disabling its button, and leaving it true
      // would block a future resend if the user cancels and tries again.
      setOtpInFlight(false)
    }
  }

  // Resend a code from the OTP-entry screen. Distinct from sendOtp() because
  // it drives the per-button "Sending…" indicator (`resending`) rather than
  // the screen-level `otpInFlight` flag, and because it preserves the existing
  // `mfa` object (we just bump `sentAt` so the cooldown counter restarts).
  const resendOtp = async () => {
    if (resending || busy || cooldownSec > 0) return
    setResending(true)
    setError(null)
    setInfo(null)
    try {
      const sent = await requestOtp()
      setMfaCode('')
      autoSubmittedRef.current.clear()
      setMfa({ sentAt: Date.now(), expiresAt: sent?.expires_at ?? null })
      setInfo('A new code has been sent.')
    } catch (err) {
      setError(err?.message ?? 'Could not resend the verification code.')
    } finally {
      setResending(false)
    }
  }

  const cancelMfa = () => {
    console.log('[mfa] cancel')
    setMfa(null)
    setMfaCode('')
    setError(null)
    setInfo(null)
    setOtpInFlight(false)
    setResending(false)
    autoSubmittedRef.current.clear()
    // Allow the user to start a fresh sign-in attempt from this same mount
    // (e.g. they typed the wrong email and want to retry without a refresh).
    handledRef.current = false
    // Local-scope only so the cancel doesn't kick the user out of any other
    // device they're already signed in on; we just want to drop the AAL1
    // session this tab is holding so the next sign-in is clean.
    supabase.auth.signOut({ scope: 'local' }).catch(() => {})
  }

  // Tick once a second while we're on the MFA screen so the resend-cooldown
  // counter and the "expires in" hint update in real time. We track a noop
  // counter just to force re-renders; cooldownSec/expiresInSec are derived.
  // Only ticks once an OTP has actually been sent — the awaiting_send screen
  // has no time-dependent UI, so leaving the interval running there would
  // just be wasted re-renders.
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!mfa || mfa === 'awaiting_send') return
    const id = setInterval(() => setTick((t) => t + 1), 1000)
    return () => clearInterval(id)
  }, [mfa])

  // If a user lands here already signed in (e.g. MFA window expired mid-session
  // and RequireAuth bounced them, or they navigated to /login by accident),
  // either send them on or kick straight into the OTP step. This avoids
  // forcing them to re-enter the password they just used minutes ago.
  //
  // handledRef short-circuits this effect after it (or onSubmit) has already
  // committed to one of the three possible outcomes (finishLogin / awaiting_send
  // / OTP entry). Without that guard, every AuthProvider state change after
  // sign-in re-runs the effect — session changes, profile changes, a second
  // onAuthStateChange tick from supabase-js, and the StrictMode double-invoke
  // in dev — producing the "auto-prompt fired 257 times" log storm.
  useEffect(() => {
    if (handledRef.current) return
    if (loading || mfa || otpInFlight || !session || !profile) return
    const passedUntil = profile.mfa_passed_until ? new Date(profile.mfa_passed_until) : null
    const stillValid = passedUntil && passedUntil.getTime() > Date.now()
    if (!profile.mfa_enabled || stillValid) {
      console.log('[login] auto-prompt: mfa not required, finishing login')
      finishLogin()
      return
    }
    // Same rationale as onSubmit: surface the "click to send" step instead
    // of firing the OTP automatically. The user explicitly requests the
    // email when they're ready.
    console.log('[login] auto-prompt: mfa required — awaiting user-initiated OTP send')
    handledRef.current = true
    setMfa('awaiting_send')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, session, profile])

  const cooldownSec = mfa?.sentAt
    ? Math.max(0, 60 - Math.floor((Date.now() - mfa.sentAt) / 1000))
    : 0

  // Show the user which inbox the OTP was sent to. We pull from the live
  // session because the form's email field is gone by the time mfa is set.
  const otpRecipient = session?.user?.email ?? 'your inbox'

  return (
    <div className="card auth-card">
      <h1 className="card__title">
        {!mfa
          ? 'Sign in'
          : mfa === 'awaiting_send'
            ? 'One more step'
            : 'Verify your sign-in'}
      </h1>
      <p className="card__subtitle">
        {!mfa
          ? 'Members and staff sign in here.'
          : mfa === 'awaiting_send'
            ? `We'll send a verification code to ${otpRecipient} when you're ready.`
            : `We emailed a 6-digit code to ${otpRecipient}.`}
      </p>

      {error && <ErrorPanel message={error} />}
      {info && !error && <div className="panel panel--success">{info}</div>}

      {mfa === 'awaiting_send' ? (
        <div>
          <p>
            For your security, we'll email a 6-digit verification code to <strong>{otpRecipient}</strong>.
            Click below when you're ready to receive it.
          </p>
          <div className="form-actions">
            <button className="btn" type="button" onClick={sendOtp} disabled={otpInFlight}>
              {otpInFlight ? 'Sending…' : 'Send verification code'}
            </button>
            <button type="button" className="btn btn--secondary" onClick={cancelMfa} disabled={otpInFlight}>
              Cancel
            </button>
          </div>
        </div>
      ) : !mfa ? (
        <form key="signin-form" onSubmit={handleSubmit(onSubmit)} noValidate>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              {...register('email', { required: 'Email is required' })}
            />
            {errors.email && <div className="field__error">{errors.email.message}</div>}
          </div>

          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              {...register('password', { required: 'Password is required' })}
            />
            {errors.password && <div className="field__error">{errors.password.message}</div>}
          </div>

          {turnstileEnabled && (
            <div className="field">
              <TurnstileWidget action="login" onSuccess={setTurnstileToken} onExpire={() => setTurnstileToken('')} />
            </div>
          )}

          <div className="form-actions">
            <button className="btn" type="submit" disabled={isSubmitting}>
              {isSubmitting ? 'Signing in...' : 'Sign in'}
            </button>
            <Link to="/forgot-password" className="btn btn--secondary">Forgot password?</Link>
          </div>

          <p className="mt-2 muted">
            New here? <Link to="/register">Apply for membership</Link>.
          </p>
        </form>
      ) : (
        <form key="mfa-form" onSubmit={submitMfa}>
          <p>
            Enter the 6-digit code we sent to <strong>{otpRecipient}</strong>.
            It expires in 10 minutes. Check your spam folder if it doesn't
            arrive shortly. The code submits automatically once you finish
            typing.
          </p>
          <div className="field">
            <label htmlFor="mfaCode">Verification code</label>
            <input
              id="mfaCode"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              pattern="\d{6}"
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              autoFocus
              required
              disabled={busy}
            />
          </div>
          {busy && (
            <div className="panel">
              Verifying your code, hold on a moment...
            </div>
          )}
          <div className="form-actions">
            <button className="btn" type="submit" disabled={busy || mfaCode.length !== 6}>
              {busy ? 'Verifying...' : 'Verify'}
            </button>
            <button
              type="button"
              className="btn btn--secondary"
              onClick={resendOtp}
              disabled={busy || cooldownSec > 0 || resending}
            >
              {resending
                ? 'Sending…'
                : cooldownSec > 0
                  ? `Resend (${cooldownSec}s)`
                  : 'Resend code'}
            </button>
            <button type="button" className="btn btn--secondary" onClick={cancelMfa} disabled={busy}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
