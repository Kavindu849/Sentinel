import { useEffect, useState } from 'react'
import { useAuth } from '../../context/AuthProvider.jsx'
import { supabase } from '../../lib/supabaseClient.js'
import { LoadingPanel } from '../../components/LoadingPanel.jsx'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { PROFILE_STATUS, ROLES, PAGE_SIZE } from '../../lib/constants.js'
import { statusBadgeClass, statusLabel, profileStatusName } from '../../lib/statusBadge.js'

export function AdminMembersPage() {
  const { profile } = useAuth()
  const isSysAdmin = profile?.role === ROLES.SYSTEM_ADMIN
  const [activeLibraryId, setActiveLibraryId] = useState(profile?.library_id ?? '')
  const [libraries, setLibraries] = useState([])
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [members, setMembers] = useState([])
  const [count, setCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [feedback, setFeedback] = useState(null)

  useEffect(() => {
    if (isSysAdmin) {
      supabase.from('libraries').select('id, name').order('name').then(({ data }) => setLibraries(data ?? []))
    }
  }, [isSysAdmin])

  const reload = async () => {
    setLoading(true)
    const from = page * PAGE_SIZE
    const to = from + PAGE_SIZE - 1
    let query = supabase
      .from('profiles')
      .select('id, full_name, status, access_code, library_id, library:libraries(name)', { count: 'exact' })
      .eq('role', ROLES.MEMBER)
      .order('full_name')
      .range(from, to)
    if (activeLibraryId) query = query.eq('library_id', activeLibraryId)
    if (search.trim()) {
      // Sanitize the search term: PostgREST's `.or()` parser splits on
      // commas / parens / asterisks, and an unescaped `%` lets a member
      // bring back rows they didn't intend to match. Strip those out and
      // wrap the remainder with `*` so it stays a substring search.
      const safeTerm = search.trim().replace(/[,()*%]/g, ' ').replace(/\s+/g, ' ').trim()
      if (safeTerm) {
        const term = `*${safeTerm}*`
        query = query.or(`full_name.ilike.${term},access_code.ilike.${term}`)
      }
    }
    const { data, count: total, error: err } = await query
    if (err) setError(err.message)
    else { setMembers(data ?? []); setCount(total ?? 0); setError(null) }
    setLoading(false)
  }

  // Reload when filters change. Debounce search-by-name so we don't fire
  // a request on every keystroke.
  useEffect(() => {
    const t = setTimeout(() => { reload() }, search ? 250 : 0)
    return () => clearTimeout(t)
  }, [activeLibraryId, page, search])

  const setStatus = async (member, status) => {
    setFeedback(null)
    if (status === PROFILE_STATUS.DISABLED && !window.confirm(
      `Disable ${member.full_name ?? 'this member'}? They won't be able to sign in or borrow.`,
    )) return
    const { error } = await supabase.from('profiles').update({ status }).eq('id', member.id)
    if (error) setFeedback({ type: 'error', message: error.message })
    else { setFeedback({ type: 'success', message: 'Updated.' }); reload() }
  }

  const totalPages = Math.max(1, Math.ceil(count / PAGE_SIZE))

  return (
    <>
      <h1>Member management</h1>
      <p className="muted">View, search, enable or disable members of your library.</p>
      {feedback && (
        <div className={`panel ${feedback.type === 'success' ? 'panel--success' : 'panel--error'}`}>
          {feedback.message}
        </div>
      )}

      <div className="filter-bar">
        <div className="field">
          <label>Search</label>
          <input
            type="search"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(0) }}
            placeholder="Name or access code"
          />
        </div>
        {isSysAdmin && (
          <div className="field">
            <label>Library</label>
            <select value={activeLibraryId} onChange={(e) => { setActiveLibraryId(e.target.value); setPage(0) }}>
              <option value="">All libraries</option>
              {libraries.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </div>
        )}
      </div>

      {loading && <LoadingPanel />}
      {error && <ErrorPanel message={error} />}

      {!loading && !error && (
        <>
          <p className="muted">{count.toLocaleString()} member{count === 1 ? '' : 's'}</p>
          <div className="table-wrapper">
            <table className="table">
              <thead>
                <tr><th>Name</th><th>Card #</th><th>Library</th><th>Status</th><th>Action</th></tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.id}>
                    <td>{m.full_name ?? '—'}</td>
                    <td>{m.access_code ?? '—'}</td>
                    <td>{m.library?.name ?? '—'}</td>
                    <td>
                      <span className={statusBadgeClass(profileStatusName(m.status))}>
                        {statusLabel(profileStatusName(m.status))}
                      </span>
                    </td>
                    <td className="actions">
                      {m.status === PROFILE_STATUS.ACTIVE
                        ? <button className="btn btn--small btn--danger" onClick={() => setStatus(m, PROFILE_STATUS.DISABLED)}>Disable</button>
                        : <button className="btn btn--small" onClick={() => setStatus(m, PROFILE_STATUS.ACTIVE)}>Enable</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div className="pagination">
              <button className="btn btn--small btn--secondary" onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0}>Prev</button>
              <span className="muted">Page {page + 1} of {totalPages}</span>
              <button className="btn btn--small btn--secondary" onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))} disabled={page + 1 >= totalPages}>Next</button>
            </div>
          )}
        </>
      )}
    </>
  )
}
