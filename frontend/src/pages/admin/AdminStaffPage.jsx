import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../context/AuthProvider.jsx'
import { supabase } from '../../lib/supabaseClient.js'
import { LoadingPanel } from '../../components/LoadingPanel.jsx'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { ROLES, PROFILE_STATUS } from '../../lib/constants.js'
import { statusBadgeClass, statusLabel, profileStatusName } from '../../lib/statusBadge.js'

export function AdminStaffPage() {
  const { profile } = useAuth()
  const isSysAdmin = profile?.role === ROLES.SYSTEM_ADMIN
  const [activeLibraryId, setActiveLibraryId] = useState(profile?.library_id ?? '')
  const [libraries, setLibraries] = useState([])
  const [staff, setStaff] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [feedback, setFeedback] = useState(null)

  const reload = async () => {
    setLoading(true)
    let query = supabase
      .from('profiles')
      .select('id, full_name, role, status, is_membership_officer, library_id, library:libraries(name)')
      .in('role', [ROLES.STAFF, ROLES.LIBRARY_ADMIN])
      .order('role')
      .order('full_name')
    if (activeLibraryId) query = query.eq('library_id', activeLibraryId)
    const { data, error: err } = await query
    if (err) setError(err.message)
    else setStaff(data ?? [])
    setLoading(false)
  }

  useEffect(() => {
    if (isSysAdmin) {
      supabase.from('libraries').select('id, name').order('name').then(({ data }) => setLibraries(data ?? []))
    }
    reload()
  }, [activeLibraryId])

  const toggleOfficer = async (target, current) => {
    if (target.id === profile?.id) {
      setFeedback({
        type: 'error',
        message: 'You can\'t change your own membership-officer flag here. Ask another administrator.',
      })
      return
    }
    const { error } = await supabase
      .from('profiles')
      .update({ is_membership_officer: !current })
      .eq('id', target.id)
    if (error) setFeedback({ type: 'error', message: error.message })
    else { setFeedback({ type: 'success', message: 'Updated.' }); reload() }
  }

  const setStatus = async (target, status) => {
    if (target.id === profile?.id && status !== PROFILE_STATUS.ACTIVE) {
      setFeedback({
        type: 'error',
        message: 'You can\'t disable your own account here. Ask another administrator.',
      })
      return
    }
    if (status === PROFILE_STATUS.DISABLED && !window.confirm(
      `Disable ${target.full_name ?? 'this user'}? They won't be able to sign in.`,
    )) return
    const { error } = await supabase.from('profiles').update({ status }).eq('id', target.id)
    if (error) setFeedback({ type: 'error', message: error.message })
    else { setFeedback({ type: 'success', message: 'Updated.' }); reload() }
  }

  if (loading) return <LoadingPanel />
  if (error) return <ErrorPanel message={error} />

  return (
    <>
      <h1>Staff management</h1>
      <p className="muted">
        Manage staff and library administrators. <Link to="/app/admin/invite">Invite a new staff member</Link>.
      </p>
      {feedback && (
        <div className={`panel ${feedback.type === 'success' ? 'panel--success' : 'panel--error'}`}>
          {feedback.message}
        </div>
      )}
      {isSysAdmin && (
        <div className="field">
          <label>Filter by library</label>
          <select value={activeLibraryId} onChange={(e) => setActiveLibraryId(e.target.value)}>
            <option value="">All libraries</option>
            {libraries.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
      )}
      <div className="table-wrapper">
        <table className="table">
          <thead>
            <tr>
              <th>Name</th><th>Role</th><th>Library</th><th>Status</th><th>Membership officer</th><th>Action</th>
            </tr>
          </thead>
          <tbody>
            {staff.map((s) => (
              <tr key={s.id}>
                <td>{s.full_name ?? '—'}</td>
                <td>{s.role}</td>
                <td>{s.library?.name ?? '—'}</td>
                <td>
                  <span className={statusBadgeClass(profileStatusName(s.status))}>
                    {statusLabel(profileStatusName(s.status))}
                  </span>
                </td>
                <td>
                  <input
                    type="checkbox"
                    checked={!!s.is_membership_officer}
                    onChange={() => toggleOfficer(s, s.is_membership_officer)}
                    style={{ width: 'auto' }}
                    aria-label={`Membership officer for ${s.full_name ?? 'user'}`}
                  />
                </td>
                <td className="actions">
                  {s.status === PROFILE_STATUS.ACTIVE ? (
                    <button className="btn btn--small btn--danger" onClick={() => setStatus(s, PROFILE_STATUS.DISABLED)}>Disable</button>
                  ) : (
                    <button className="btn btn--small" onClick={() => setStatus(s, PROFILE_STATUS.ACTIVE)}>Enable</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
