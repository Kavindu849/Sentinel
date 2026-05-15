import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { supabase, invokeFunction } from '../../lib/supabaseClient.js'
import { LoadingPanel } from '../../components/LoadingPanel.jsx'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { withTimeout } from '../../lib/withTimeout.js'

export function SysAdminLibrariesPage() {
  const [libraries, setLibraries] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const [editing, setEditing] = useState(null)
  const [creating, setCreating] = useState(false)

  const reload = async () => {
    setLoading(true)
    const { data, error: err } = await supabase.from('libraries').select('*').order('name')
    if (err) setError(err.message)
    else setLibraries(data ?? [])
    setLoading(false)
  }

  useEffect(() => { reload() }, [])

  const remove = async (lib) => {
    if (!window.confirm(
      `Delete "${lib.name}"?\n\nThis will FAIL if the library still has users, items, or audit logs attached. ` +
      'In that case, reassign or remove dependents first.',
    )) return
    setFeedback(null)
    const { error } = await supabase.from('libraries').delete().eq('id', lib.id)
    if (error) setFeedback({ type: 'error', message: error.message })
    else { setFeedback({ type: 'success', message: 'Deleted.' }); reload() }
  }

  if (loading) return <LoadingPanel />
  if (error) return <ErrorPanel message={error} />

  return (
    <>
      <h1>Libraries</h1>
      <p className="muted">Create, edit, or remove libraries.</p>
      {feedback && (
        <div className={`panel ${feedback.type === 'success' ? 'panel--success' : 'panel--error'}`}>
          {feedback.message}
        </div>
      )}
      <div className="flex gap-1 mb-2">
        <button className="btn" onClick={() => setCreating(true)}>Add library</button>
      </div>
      <div className="table-wrapper">
        <table className="table">
          <thead>
            <tr><th>Name</th><th>City</th><th>Email</th><th>Phone</th><th>Action</th></tr>
          </thead>
          <tbody>
            {libraries.map((l) => (
              <tr key={l.id}>
                <td><strong>{l.name}</strong></td>
                <td>{l.city ?? '—'}</td>
                <td>{l.contact_email ?? '—'}</td>
                <td>{l.contact_phone ?? '—'}</td>
                <td className="actions">
                  <button className="btn btn--small btn--secondary" onClick={() => setEditing(l)}>Edit</button>
                  <button className="btn btn--small btn--danger" onClick={() => remove(l)}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {creating && <LibraryModal onClose={() => { setCreating(false); reload() }} />}
      {editing && <LibraryModal library={editing} onClose={() => { setEditing(null); reload() }} />}
    </>
  )
}

// Whitelist of columns the libraries form is allowed to write. Without this
// any other property reset() picks up from the source row (id, created_at,
// updated_at, ...) gets shipped back through update() — at best it produces
// noisy UPDATEs that touch unrelated columns; at worst it errors with
// "cannot update generated column".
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

function LibraryModal({ library, onClose }) {
  const editing = !!library
  const { register, handleSubmit, formState: { isSubmitting } } = useForm({ defaultValues: library ?? {} })
  const [error, setError] = useState(null)

  const onSubmit = async (form) => {
    setError(null)
    const payload = pickLibraryFields(form)
    if (!payload.name || !payload.name.trim()) {
      setError('Name is required.')
      return
    }
    try {
      if (editing) {
        const { error: dbErr } = await supabase
          .from('libraries')
          .update(payload)
          .eq('id', library.id)
        if (dbErr) throw new Error(dbErr.message)
      } else {
        await withTimeout(
          invokeFunction('create-library', { body: payload }),
          30_000,
          "We couldn't reach the library service. Please try again in a moment.",
        )
      }
    } catch (err) {
      setError(err?.message ?? 'Save failed.')
      return
    }
    onClose()
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 720, margin: '2rem auto' }}>
        <h2 className="card__title">{editing ? 'Edit library' : 'Add library'}</h2>
        {error && <ErrorPanel message={error} />}
        <form onSubmit={handleSubmit(onSubmit)}>
          <div className="form-grid form-grid--2">
            <div className="field"><label>Name</label><input {...register('name', { required: true })} /></div>
            <div className="field"><label>City</label><input {...register('city')} /></div>
            <div className="field"><label>Address</label><input {...register('address')} /></div>
            <div className="field"><label>Contact email</label><input type="email" {...register('contact_email')} /></div>
            <div className="field"><label>Contact phone</label><input {...register('contact_phone')} /></div>
            <div className="field"><label>Operating hours</label><input {...register('operating_hours')} /></div>
          </div>
          <div className="field"><label>Description</label><textarea rows={3} {...register('description')} /></div>
          <div className="form-actions">
            <button className="btn" type="submit" disabled={isSubmitting}>{editing ? 'Save' : 'Create'}</button>
            <button type="button" className="btn btn--secondary" onClick={onClose}>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  )
}
