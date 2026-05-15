import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useAuth } from '../../context/AuthProvider.jsx'
import { supabase, invokeFunction } from '../../lib/supabaseClient.js'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { ROLES } from '../../lib/constants.js'
import { withTimeout } from '../../lib/withTimeout.js'

export function AdminInvitePage() {
  const { profile } = useAuth()
  const isSysAdmin = profile?.role === ROLES.SYSTEM_ADMIN
  const { register, handleSubmit, formState: { isSubmitting }, reset } = useForm({
    defaultValues: { role: 'staff' },
  })
  const [libraries, setLibraries] = useState([])
  const [error, setError] = useState(null)
  const [success, setSuccess] = useState(null)

  useEffect(() => {
    if (isSysAdmin) {
      supabase.from('libraries').select('id, name').order('name').then(({ data }) => setLibraries(data ?? []))
    }
  }, [isSysAdmin])

  const onSubmit = async (form) => {
    setError(null); setSuccess(null)
    const body = {
      email: form.email,
      role: form.role,
      library_id: isSysAdmin ? form.library_id : profile.library_id,
    }
    try {
      await withTimeout(
        invokeFunction('invite-staff', { body }),
        30_000,
        "We couldn't reach the invitation service. Please try again in a moment.",
      )
      setSuccess(`Invitation sent to ${form.email}.`)
      reset({ role: 'staff' })
    } catch (err) {
      setError(err?.message ?? 'Failed to send invitation.')
    }
  }

  return (
    <>
      <h1>Invite staff</h1>
      <p className="muted">
        The recipient will receive an email with a one-time link to set their password and finish creating their account.
      </p>

      <div className="card auth-card">
        {error && <ErrorPanel message={error} />}
        {success && <div className="panel panel--success">{success}</div>}
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" type="email" autoComplete="off" {...register('email', { required: true })} />
          </div>
          <div className="field">
            <label htmlFor="role">Role</label>
            <select id="role" {...register('role', { required: true })}>
              <option value="staff">Staff</option>
              <option value="library_admin">Library administrator</option>
              {isSysAdmin && <option value="system_admin">System administrator</option>}
            </select>
          </div>
          {isSysAdmin && (
            <div className="field">
              <label htmlFor="library_id">Library</label>
              <select id="library_id" {...register('library_id')}>
                <option value="">— (system admin only)</option>
                {libraries.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
              <div className="field__hint">System admins do not need a library; staff and library admins do.</div>
            </div>
          )}
          <div className="form-actions">
            <button className="btn" type="submit" disabled={isSubmitting}>
              {isSubmitting ? 'Sending...' : 'Send invitation'}
            </button>
          </div>
        </form>
      </div>
    </>
  )
}
