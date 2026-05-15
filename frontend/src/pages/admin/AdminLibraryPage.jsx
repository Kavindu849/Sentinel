import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useAuth } from '../../context/AuthProvider.jsx'
import { supabase } from '../../lib/supabaseClient.js'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { LoadingPanel } from '../../components/LoadingPanel.jsx'

// Whitelist the columns the form is allowed to write. Without this, the
// `reset(data)` call below seeds the form with every column from the row
// (id, created_at, updated_at, ...) which then gets blasted back to the
// server through update() — generating noisy writes and risking errors on
// generated/locked columns.
const LIBRARY_FORM_FIELDS = [
  'name',
  'city',
  'address',
  'contact_email',
  'contact_phone',
  'operating_hours',
  'description',
]

function pickLibraryFields(form) {
  const out = {}
  for (const key of LIBRARY_FORM_FIELDS) {
    if (key in form) out[key] = form[key] === '' ? null : form[key]
  }
  return out
}

export function AdminLibraryPage() {
  const { profile } = useAuth()
  const [library, setLibrary] = useState(null)
  const [error, setError] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const { register, handleSubmit, reset, formState: { isSubmitting } } = useForm()

  useEffect(() => {
    if (!profile?.library_id) return
    supabase.from('libraries').select('*').eq('id', profile.library_id).single().then(({ data, error: err }) => {
      if (err) setError(err.message)
      else { setLibrary(data); reset(data) }
    })
  }, [profile, reset])

  if (!profile?.library_id) {
    return <p className="muted">System admins are not bound to a single library. Use the System Admin -&gt; Libraries page instead.</p>
  }
  if (error) return <ErrorPanel message={error} />
  if (!library) return <LoadingPanel />

  const onSubmit = async (form) => {
    setFeedback(null)
    const payload = pickLibraryFields(form)
    if (!payload.name || !payload.name.trim()) {
      setFeedback({ type: 'error', message: 'Name is required.' })
      return
    }
    const { error } = await supabase.from('libraries').update(payload).eq('id', library.id)
    if (error) setFeedback({ type: 'error', message: error.message })
    else setFeedback({ type: 'success', message: 'Library updated.' })
  }

  return (
    <>
      <h1>Library settings</h1>
      <div className="card">
        {feedback && (
          <div className={`panel ${feedback.type === 'success' ? 'panel--success' : 'panel--error'}`}>
            {feedback.message}
          </div>
        )}
        <form onSubmit={handleSubmit(onSubmit)}>
          <div className="form-grid form-grid--2">
            <div className="field"><label>Name</label><input {...register('name', { required: true })} /></div>
            <div className="field"><label>City</label><input {...register('city')} /></div>
            <div className="field"><label>Address</label><input {...register('address')} /></div>
            <div className="field"><label>Contact email</label><input type="email" {...register('contact_email')} /></div>
            <div className="field"><label>Contact phone</label><input {...register('contact_phone')} /></div>
            <div className="field"><label>Operating hours</label><input {...register('operating_hours')} placeholder="Mon-Fri 09:00-17:00" /></div>
          </div>
          <div className="field"><label>Description</label><textarea rows={3} {...register('description')} /></div>
          <div className="form-actions">
            <button className="btn" type="submit" disabled={isSubmitting}>Save</button>
          </div>
        </form>
      </div>
    </>
  )
}
