import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { useAuth } from '../../context/AuthProvider.jsx'
import { supabase } from '../../lib/supabaseClient.js'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { withTimeout } from '../../lib/withTimeout.js'

// Hard upper bound on the suggestion-insert round-trip. PostgREST insert
// against a warm Supabase project completes in ~150-400 ms; 30 s leaves
// generous slack for a project that's just woken from idle on the free
// tier without making a genuine hang feel indefinite. Without this the
// "Submit suggestion" button stays disabled forever if the call stalls
// (the user reported exactly this).
const SUBMIT_TIMEOUT_MS = 30_000

export function RequestNewItemPage() {
  const { profile } = useAuth()
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm()
  const [error, setError] = useState(null)
  const navigate = useNavigate()

  const onSubmit = async (form) => {
    setError(null)
    console.log('[suggest] insert start')
    const t0 = performance.now()
    try {
      const { error: err } = await withTimeout(
        supabase.from('new_catalog_requests').insert({
          member_id: profile.id,
          library_id: profile.library_id,
          title: form.title,
          author: form.author || null,
          isbn: form.isbn || null,
          notes: form.notes || null,
        }),
        SUBMIT_TIMEOUT_MS,
        "Submitting your suggestion is taking longer than expected. Please check your connection and try again.",
      )
      console.log('[suggest] insert done', {
        elapsed_ms: Math.round(performance.now() - t0),
        ok: !err,
      })
      if (err) {
        setError(err.message)
        return
      }
    } catch (e) {
      console.warn('[suggest] insert timed out / threw', e?.message ?? e)
      setError(e?.message ?? 'Could not submit your suggestion. Please try again.')
      return
    }
    navigate('/app/my-requests', { replace: true })
  }

  return (
    <div className="card auth-card">
      <h1 className="card__title">Suggest a new title</h1>
      <p className="card__subtitle">
        Recommend a book for your library to consider acquiring. Staff will review your suggestion.
      </p>
      {error && <ErrorPanel message={error} />}
      <form onSubmit={handleSubmit(onSubmit)} noValidate>
        <div className="field">
          <label htmlFor="title">Title</label>
          <input id="title" {...register('title', { required: 'Required' })} disabled={isSubmitting} />
          {errors.title && <div className="field__error">{errors.title.message}</div>}
        </div>
        <div className="field">
          <label htmlFor="author">Author (optional)</label>
          <input id="author" {...register('author')} disabled={isSubmitting} />
        </div>
        <div className="field">
          <label htmlFor="isbn">ISBN (optional)</label>
          <input id="isbn" {...register('isbn')} disabled={isSubmitting} />
        </div>
        <div className="field">
          <label htmlFor="notes">Notes (optional)</label>
          <textarea id="notes" rows={4} {...register('notes')} disabled={isSubmitting} />
        </div>
        <div className="form-actions">
          <button className="btn" type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Submitting…' : 'Submit suggestion'}
          </button>
          <Link to="/app/my-requests" className="btn btn--secondary">Cancel</Link>
        </div>
        {isSubmitting && (
          <p className="muted" style={{ marginTop: '0.5rem' }}>
            Hold on a moment — saving your suggestion…
          </p>
        )}
      </form>
    </div>
  )
}
