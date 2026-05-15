import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { supabase, invokeFunction } from '../../lib/supabaseClient.js'
import { TurnstileWidget } from '../../components/TurnstileWidget.jsx'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { withTimeout } from '../../lib/withTimeout.js'

export function RegisterPage() {
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm()
  const [libraries, setLibraries] = useState([])
  const [turnstileToken, setTurnstileToken] = useState('')
  const [error, setError] = useState(null)
  const [success, setSuccess] = useState(false)

  useEffect(() => {
    let cancelled = false
    supabase
      .from('libraries')
      .select('id, name')
      .order('name')
      .then(({ data, error: listErr }) => {
        if (cancelled) return
        if (listErr) {
          setError('Could not load the list of libraries. Please refresh the page.')
          return
        }
        setLibraries(data ?? [])
      })
    return () => {
      cancelled = true
    }
  }, [])

  const turnstileEnabled = Boolean(import.meta.env.VITE_TURNSTILE_SITE_KEY)

  const onSubmit = async (form) => {
    setError(null)
    if (turnstileEnabled && !turnstileToken) {
      setError('Please complete the bot-protection challenge before submitting.')
      return
    }
    try {
      await withTimeout(
        invokeFunction('submit-membership-request', {
          body: { ...form, turnstileToken: turnstileToken || 'dev-bypass' },
        }),
        30_000,
        "We couldn't reach the application service. Please try again in a moment.",
      )
      setSuccess(true)
    } catch (err) {
      setError(err?.message ?? 'Submission failed. Please try again.')
    }
  }

  if (success) {
    return (
      <div className="card auth-card">
        <h1 className="card__title">Application submitted</h1>
        <p>
          Thanks for applying. A library officer will review your request and email you when your
          membership is approved. You can sign in once you receive that confirmation.
        </p>
        <Link to="/" className="btn">Return to catalog</Link>
      </div>
    )
  }

  return (
    <div className="card auth-card">
      <h1 className="card__title">Apply for membership</h1>
      <p className="card__subtitle">
        Choose a library, complete the form below, and a membership officer will review your request.
      </p>

      {error && <ErrorPanel message={error} />}

      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        <div className="form-grid form-grid--2">
          <div className="field">
            <label htmlFor="full_name">Full name</label>
            <input id="full_name" {...register('full_name', { required: 'Required' })} />
            {errors.full_name && <div className="field__error">{errors.full_name.message}</div>}
          </div>

          <div className="field">
            <label htmlFor="library_id">Library</label>
            <select id="library_id" {...register('library_id', { required: 'Required' })}>
              <option value="">Select a library</option>
              {libraries.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
            {errors.library_id && <div className="field__error">{errors.library_id.message}</div>}
          </div>

          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" type="email" autoComplete="email" {...register('email', { required: 'Required' })} />
            {errors.email && <div className="field__error">{errors.email.message}</div>}
          </div>

          <div className="field">
            <label htmlFor="phone">Phone (optional)</label>
            <input id="phone" type="tel" autoComplete="tel" {...register('phone')} />
          </div>

          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              type="password"
              autoComplete="new-password"
              {...register('password', { required: 'Required', minLength: { value: 8, message: 'At least 8 characters' } })}
            />
            {errors.password && <div className="field__error">{errors.password.message}</div>}
            <div className="field__hint">At least 8 characters. Mix in numbers and symbols for safety.</div>
          </div>

          <div className="field">
            <label htmlFor="address">Address (optional)</label>
            <input id="address" {...register('address')} />
          </div>
        </div>

        {turnstileEnabled && (
          <div className="field">
            <TurnstileWidget action="register" onSuccess={setTurnstileToken} onExpire={() => setTurnstileToken('')} />
          </div>
        )}

        <div className="form-actions">
          <button className="btn" type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Submitting...' : 'Submit application'}
          </button>
          <Link to="/login" className="btn btn--secondary">I already have an account</Link>
        </div>
      </form>
    </div>
  )
}
