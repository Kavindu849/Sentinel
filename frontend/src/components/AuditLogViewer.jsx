import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabaseClient.js'
import { LoadingPanel } from './LoadingPanel.jsx'
import { ErrorPanel } from './ErrorPanel.jsx'
import { PAGE_SIZE } from '../lib/constants.js'

export function AuditLogViewer({ scopeLibraryId = null }) {
  const [rows, setRows] = useState([])
  const [count, setCount] = useState(0)
  const [page, setPage] = useState(0)
  const [actionFilter, setActionFilter] = useState('')
  const [tableFilter, setTableFilter] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  useEffect(() => {
    setLoading(true)
    const from = page * PAGE_SIZE
    const to = from + PAGE_SIZE - 1
    let query = supabase
      .from('audit_logs')
      .select('id, action, table_name, record_id, metadata, created_at, library_id, actor:profiles(full_name, role)', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(from, to)
    if (scopeLibraryId) query = query.eq('library_id', scopeLibraryId)
    if (actionFilter) query = query.eq('action', actionFilter)
    if (tableFilter) query = query.eq('table_name', tableFilter)
    query.then(({ data, count: total, error: err }) => {
      if (err) setError(err.message)
      else { setRows(data ?? []); setCount(total ?? 0); setError(null) }
      setLoading(false)
    })
  }, [page, actionFilter, tableFilter, scopeLibraryId])

  const totalPages = Math.max(1, Math.ceil(count / PAGE_SIZE))

  return (
    <>
      <div className="filter-bar">
        <div className="field">
          <label>Action</label>
          <input value={actionFilter} onChange={(e) => { setActionFilter(e.target.value); setPage(0) }} placeholder="e.g. approve_membership" />
        </div>
        <div className="field">
          <label>Table</label>
          <input value={tableFilter} onChange={(e) => { setTableFilter(e.target.value); setPage(0) }} placeholder="e.g. profiles" />
        </div>
      </div>
      {loading && <LoadingPanel />}
      {error && <ErrorPanel message={error} />}
      {!loading && !error && (
        <>
          <p className="muted">{count.toLocaleString()} entr{count === 1 ? 'y' : 'ies'}</p>
          <div className="table-wrapper">
            <table className="table">
              <thead>
                <tr>
                  <th>When</th><th>Actor</th><th>Action</th><th>Table</th><th>Record</th><th>Metadata</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>{new Date(r.created_at).toLocaleString()}</td>
                    <td>
                      {r.actor?.full_name ?? '(system)'}
                      {r.actor?.role && <div className="muted" style={{ fontSize: '0.8rem' }}>{r.actor.role}</div>}
                    </td>
                    <td><code>{r.action}</code></td>
                    <td><code>{r.table_name}</code></td>
                    <td style={{ fontSize: '0.85rem' }}>{r.record_id?.slice?.(0, 8) ?? '—'}</td>
                    <td style={{ fontSize: '0.8rem', maxWidth: 320, overflow: 'auto' }}>
                      {r.metadata ? <code>{JSON.stringify(r.metadata)}</code> : '—'}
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
