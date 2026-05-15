import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { supabase, invokeFunction } from '../../lib/supabaseClient.js'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { LoadingPanel } from '../../components/LoadingPanel.jsx'
import { withTimeout } from '../../lib/withTimeout.js'

export function AcceptInvitePage() {
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const { register, handleSubmit, formState: { errors, isSubmitting }, watch } = useForm()

  const [invite, setInvite] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [done, setDone] = useState(false)
  const navigate = useNavigate()

  useEffect(() => {
    if (!token) {
      setError('Missing invitation token.')
      setLoading(false)
      return
    }
    let cancel = false
    // Clear any leftover local session before talking to accept-invitation.
    // A previous botched invite click can leave broken tokens in localStorage,
    // which then fire "Invalid Refresh Token" 400s on the next auto-refresh
    // tick and attach a stale Authorization header to our function calls.
    // Local-scope signOut is non-networking and safe to fire-and-forget.
    supabase.auth
      .signOut({ scope: 'local' })
      .catch(() => { /* nothing useful to do if it fails */ })
      .then(() => withTimeout(
        invokeFunction('accept-invitation', {
          body: { token, action: 'preview' },
        }),
        30_000,
        "We couldn't reach the invitation service. Please refresh and try again.",
      ))
      .then((data) => {
        if (cancel) return
        setInvite(data.invite)
        setLoading(false)
      })
      .catch((err) => {
        if (cancel) return
        setError(err?.message ?? 'Invitation invalid or expired.')
        setLoading(false)
      })
    return () => { cancel = true }
  }, [token])

  const onSubmit = async ({ full_name, password }) => {
    setError(null)
    try {
      await withTimeout(
        invokeFunction('accept-invitation', {
          body: { token, action: 'accept', full_name, password },
        }),
        30_000,
        "We couldn't reach the invitation service. Please try again in a moment.",
      )
    } catch (err) {
      setError(err?.message ?? 'Acceptance failed.')
      return
    }
    // Make sure no stale anonymous / recovery session lingers — the invitee
    // should land cleanly on /login and authenticate with the password they
    // just chose. Local-scope so we don't kick anyone out elsewhere.
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {})
    setDone(true)
    setTimeout(() => navigate('/login', { replace: true }), 1500)
  }

  if (loading) return <LoadingPanel label="Verifying invitation..." />
  if (error) return <ErrorPanel title="Invitation problem" message={error} />
  if (done) {
    return (
      <div className="card auth-card">
        <h1 className="card__title">Invitation accepted</h1>
        <p>Redirecting you to sign in...</p>
      </div>
    )
  }

  return (
    <div className="card auth-card">
      <h1 className="card__title">Accept staff invitation</h1>
      <p className="card__subtitle">
        You've been invited to join <strong>{invite?.library_name}</strong> as <strong>{invite?.role}</strong>.
      </p>
      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" type="email" value={invite?.email ?? ''} readOnly />
        </div>
        <div className="field">
          <label htmlFor="full_name">Full name</label>
          <input id="full_name" {...register('full_name', { required: 'Required' })} />
          {errors.full_name && <div className="field__error">{errors.full_name.message}</div>}
        </div>
        <div className="field">
          <label htmlFor="password">Choose a password</label>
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
            {isSubmitting ? 'Accepting...' : 'Accept invitation'}
          </button>
          <Link to="/" className="btn btn--secondary">Cancel</Link>
        </div>
      </form>
    </div>
  )
}
