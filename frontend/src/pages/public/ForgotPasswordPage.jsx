import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { supabase, invokeFunction } from '../../lib/supabaseClient.js'
import { TurnstileWidget } from '../../components/TurnstileWidget.jsx'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { withTimeout } from '../../lib/withTimeout.js'

export function ForgotPasswordPage() {
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm()
  const [token, setToken] = useState('')
  const [error, setError] = useState(null)
  const [sent, setSent] = useState(false)

  const turnstileEnabled = Boolean(import.meta.env.VITE_TURNSTILE_SITE_KEY)

  const onSubmit = async ({ email }) => {
    setError(null)
    if (turnstileEnabled) {
      if (!token) {
        setError('Please complete the bot-protection challenge.')
        return
      }
      try {
        await withTimeout(
          invokeFunction('verify-turnstile', { body: { token, action: 'forgot-password' } }),
          15_000,
          'Bot-protection check timed out. Please try again.',
        )
      } catch (err) {
        setError(err?.message ?? 'Bot-protection check failed.')
        return
      }
    }
    const redirectTo = `${import.meta.env.VITE_APP_BASE_URL ?? window.location.origin}/reset-password`
    const { error: rErr } = await supabase.auth.resetPasswordForEmail(email, { redirectTo })
    if (rErr) {
      setError(rErr.message)
      return
    }
    setSent(true)
  }

  if (sent) {
    return (
      <div className="card auth-card">
        <h1 className="card__title">Check your email</h1>
        <p>We've sent a reset link if that email is registered. The link expires in one hour.</p>
        <Link to="/login" className="btn">Back to sign in</Link>
      </div>
    )
  }

  return (
    <div className="card auth-card">
      <h1 className="card__title">Forgot password</h1>
      <p className="card__subtitle">Enter your email and we'll send you a reset link.</p>
      {error && <ErrorPanel message={error} />}
      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" type="email" autoComplete="email" {...register('email', { required: 'Required' })} />
          {errors.email && <div className="field__error">{errors.email.message}</div>}
        </div>
        {turnstileEnabled && (
          <div className="field">
            <TurnstileWidget action="forgot-password" onSuccess={setToken} onExpire={() => setToken('')} />
          </div>
        )}
        <div className="form-actions">
          <button className="btn" type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Sending...' : 'Send reset link'}
          </button>
          <Link to="/login" className="btn btn--secondary">Back</Link>
        </div>
      </form>
    </div>
  )
}
