import { useEffect, useState } from 'react'
import { useAuth } from '../../context/AuthProvider.jsx'
import { supabase } from '../../lib/supabaseClient.js'
import { LoadingPanel } from '../../components/LoadingPanel.jsx'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { ROLES, ROLE_LABELS, PROFILE_STATUS, PAGE_SIZE } from '../../lib/constants.js'
import { statusBadgeClass, statusLabel, profileStatusName } from '../../lib/statusBadge.js'

export function SysAdminUsersPage() {
  const { profile: me } = useAuth()
  const [users, setUsers] = useState([])
  const [count, setCount] = useState(0)
  const [page, setPage] = useState(0)
  const [search, setSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState('')
  const [libraryFilter, setLibraryFilter] = useState('')
  const [libraries, setLibraries] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const [busyId, setBusyId] = useState(null)

  useEffect(() => {
    supabase.from('libraries').select('id, name').order('name').then(({ data }) => setLibraries(data ?? []))
  }, [])

  const reload = async () => {
    setLoading(true)
    const from = page * PAGE_SIZE
    const to = from + PAGE_SIZE - 1
    let query = supabase
      .from('profiles')
      .select('id, full_name, role, status, library_id, access_code, library:libraries(name)', { count: 'exact' })
      .order('full_name')
      .range(from, to)
    if (roleFilter) query = query.eq('role', roleFilter)
    if (libraryFilter) query = query.eq('library_id', libraryFilter)
    if (search.trim()) {
      // PostgREST's `.or()` parses on commas / parens / dots, so a user
      // typing `,` or `*` (or PostgREST operator syntax like `.eq.`) into
      // the search box could break the query out of its ilike clause and
      // pull rows it shouldn't. Strip the dangerous characters and escape
      // PostgREST's wildcards so a literal `%` matches a literal percent.
      const safeTerm = search.trim().replace(/[,()*%]/g, ' ').replace(/\s+/g, ' ').trim()
      if (safeTerm) {
        const term = `*${safeTerm}*`
        query = query.or(`full_name.ilike.${term},access_code.ilike.${term}`)
      }
    }
    const { data, count: total, error: err } = await query
    if (err) setError(err.message)
    else { setUsers(data ?? []); setCount(total ?? 0); setError(null) }
    setLoading(false)
  }

  // Reload on filter changes. Search is debounced (250 ms) so a fast typist
  // doesn't fire one PostgREST query per keystroke; an empty query reloads
  // immediately. Without this, the search input did nothing until the user
  // also clicked "Apply".
  useEffect(() => {
    const t = setTimeout(() => { reload() }, search ? 250 : 0)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, roleFilter, libraryFilter, search])

  // Wrapper that:
  //   - prevents the sysadmin from accidentally demoting / disabling themselves
  //     (the only path back from those mistakes is direct DB access)
  //   - confirms destructive role / status changes before sending the write
  //   - tracks a per-row busy state so the dropdowns can disable while the
  //     write is in flight (without blocking the rest of the table)
  const updateUser = async (target, patch, { confirmMessage } = {}) => {
    if (target.id === me?.id) {
      const safe =
        ('role' in patch && patch.role !== ROLES.SYSTEM_ADMIN) ||
        ('status' in patch && patch.status !== PROFILE_STATUS.ACTIVE)
      if (safe) {
        setFeedback({
          type: 'error',
          message: 'You can\'t demote or disable your own account here. Ask another system administrator to do it.',
        })
        return
      }
    }
    if (confirmMessage && !window.confirm(confirmMessage)) return
    setFeedback(null)
    setBusyId(target.id)
    const { error: dbErr } = await supabase.from('profiles').update(patch).eq('id', target.id)
    setBusyId(null)
    if (dbErr) setFeedback({ type: 'error', message: dbErr.message })
    else { setFeedback({ type: 'success', message: 'Updated.' }); reload() }
  }

  const onRoleChange = (user, role) => {
    if (role === user.role) return
    return updateUser(user, { role }, {
      confirmMessage: `Change ${user.full_name ?? 'this user'}'s role from "${ROLE_LABELS[user.role] ?? user.role}" to "${ROLE_LABELS[role] ?? role}"?`,
    })
  }

  const onLibraryChange = (user, libraryId) => {
    const next = libraryId || null
    if (next === (user.library_id ?? null)) return
    const libName = libraries.find((l) => l.id === next)?.name ?? '(none)'
    return updateUser(user, { library_id: next }, {
      confirmMessage: `Reassign ${user.full_name ?? 'this user'} to library "${libName}"?`,
    })
  }

  const totalPages = Math.max(1, Math.ceil(count / PAGE_SIZE))

  return (
    <>
      <h1>Users</h1>
      <p className="muted">Global user list. Reassign roles or libraries when needed.</p>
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
            placeholder="Name or card #"
          />
        </div>
        <div className="field">
          <label>Role</label>
          <select value={roleFilter} onChange={(e) => { setRoleFilter(e.target.value); setPage(0) }}>
            <option value="">All</option>
            {Object.values(ROLES).map((r) => <option key={r} value={r}>{ROLE_LABELS[r] ?? r}</option>)}
          </select>
        </div>
        <div className="field">
          <label>Library</label>
          <select value={libraryFilter} onChange={(e) => { setLibraryFilter(e.target.value); setPage(0) }}>
            <option value="">All</option>
            {libraries.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
      </div>

      {loading && <LoadingPanel />}
      {error && <ErrorPanel message={error} />}

      {!loading && !error && (
        <>
          <p className="muted">{count.toLocaleString()} user{count === 1 ? '' : 's'}</p>
          <div className="table-wrapper">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th><th>Role</th><th>Library</th><th>Status</th><th>Card #</th><th>Action</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const isSelf = u.id === me?.id
                  const rowBusy = busyId === u.id
                  return (
                    <tr key={u.id}>
                      <td>
                        {u.full_name ?? '—'}
                        {isSelf && <span className="muted" style={{ marginLeft: 6 }}>(you)</span>}
                      </td>
                      <td>
                        <select value={u.role} onChange={(e) => onRoleChange(u, e.target.value)} disabled={rowBusy}>
                          {Object.values(ROLES).map((r) => <option key={r} value={r}>{ROLE_LABELS[r] ?? r}</option>)}
                        </select>
                      </td>
                      <td>
                        <select value={u.library_id ?? ''} onChange={(e) => onLibraryChange(u, e.target.value)} disabled={rowBusy}>
                          <option value="">— (system admin)</option>
                          {libraries.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                        </select>
                      </td>
                      <td>
                        <span className={statusBadgeClass(profileStatusName(u.status))}>
                          {statusLabel(profileStatusName(u.status))}
                        </span>
                      </td>
                      <td>{u.access_code ?? '—'}</td>
                      <td className="actions">
                        {u.status === PROFILE_STATUS.ACTIVE
                          ? <button
                              className="btn btn--small btn--danger"
                              disabled={rowBusy}
                              onClick={() => updateUser(u, { status: PROFILE_STATUS.DISABLED }, {
                                confirmMessage: `Disable ${u.full_name ?? 'this user'}? They won't be able to sign in.`,
                              })}
                            >
                              {rowBusy ? '…' : 'Disable'}
                            </button>
                          : <button
                              className="btn btn--small"
                              disabled={rowBusy}
                              onClick={() => updateUser(u, { status: PROFILE_STATUS.ACTIVE })}
                            >
                              {rowBusy ? '…' : 'Enable'}
                            </button>}
                      </td>
                    </tr>
                  )
                })}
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
