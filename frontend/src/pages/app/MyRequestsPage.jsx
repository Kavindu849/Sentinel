import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabaseClient.js'
import { LoadingPanel } from '../../components/LoadingPanel.jsx'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { statusBadgeClass, statusLabel } from '../../lib/statusBadge.js'
import { withTimeout } from '../../lib/withTimeout.js'

// Hard upper bound on the parallel data load. Two PostgREST selects
// against a warm project come back in well under a second; 30 s leaves
// generous slack for a free-tier cold start. Without this the page sat
// on a perpetual <LoadingPanel /> if the project was idle (the user
// reported "data doesn't display until I refresh after switching tabs").
const RELOAD_TIMEOUT_MS = 30_000

export function MyRequestsPage() {
  const [borrows, setBorrows] = useState([])
  const [newCatalog, setNewCatalog] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const [busyId, setBusyId] = useState(null)

  const reload = async () => {
    setLoading(true)
    const t0 = performance.now()
    try {
      const [b, n] = await withTimeout(
        Promise.all([
          supabase
            .from('borrow_requests')
            .select(
              `id, status, requested_at, reviewed_at, rejection_reason,
               library_item:library_items(catalog_item:catalog_items(title, author), library:libraries(name))`,
            )
            .order('requested_at', { ascending: false }),
          supabase
            .from('new_catalog_requests')
            .select('id, title, author, status, created_at, rejection_reason')
            .order('created_at', { ascending: false }),
        ]),
        RELOAD_TIMEOUT_MS,
        "Loading your requests is taking longer than expected. Tap Retry below.",
      )
      console.log('[my-requests] reload done', {
        elapsed_ms: Math.round(performance.now() - t0),
      })
      if (b.error) setError(b.error.message)
      else if (n.error) setError(n.error.message)
      else {
        setBorrows(b.data ?? [])
        setNewCatalog(n.data ?? [])
        setError(null)
      }
    } catch (e) {
      console.warn('[my-requests] reload timed out / threw', e?.message ?? e)
      setError(e?.message ?? 'Could not load your requests.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { reload() }, [])

  const cancelBorrow = async (id) => {
    if (!window.confirm('Cancel this borrow request?')) return
    setBusyId(id)
    setFeedback(null)
    const { error: dbErr } = await supabase
      .from('borrow_requests')
      .update({ status: 'cancelled' })
      .eq('id', id)
      .eq('status', 'pending') // RLS-safe defence: cancel only if still pending
    setBusyId(null)
    if (dbErr) {
      setFeedback({ type: 'error', message: dbErr.message })
      return
    }
    setFeedback({ type: 'success', message: 'Request cancelled.' })
    await reload()
  }

  if (loading) return <LoadingPanel />
  if (error) {
    return (
      <>
        <ErrorPanel message={error} />
        <div className="form-actions" style={{ marginTop: '1rem' }}>
          <button type="button" className="btn" onClick={reload}>Retry</button>
        </div>
      </>
    )
  }

  return (
    <>
      <div className="page-header">
        <h1>My requests</h1>
        <Link to="/app/request-new-item" className="btn btn--secondary">Suggest a new title</Link>
      </div>

      {feedback && (
        <div className={`panel ${feedback.type === 'success' ? 'panel--success' : 'panel--error'}`}>
          {feedback.message}
        </div>
      )}

      <section className="card">
        <h2 className="card__title">Borrow requests</h2>
        {borrows.length === 0 ? (
          <p className="muted">No borrow requests yet.</p>
        ) : (
          <div className="table-wrapper">
            <table className="table">
              <thead>
                <tr><th>Title</th><th>Library</th><th>Submitted</th><th>Status</th><th>Action</th></tr>
              </thead>
              <tbody>
                {borrows.map((r) => {
                  const ci = r.library_item?.catalog_item
                  return (
                    <tr key={r.id}>
                      <td>{ci?.title ?? '—'}</td>
                      <td>{r.library_item?.library?.name ?? '—'}</td>
                      <td>{new Date(r.requested_at).toLocaleString()}</td>
                      <td>
                        <span className={statusBadgeClass(r.status)}>{statusLabel(r.status)}</span>
                        {r.status === 'rejected' && r.rejection_reason && (
                          <div className="muted" style={{ fontSize: '0.85rem', marginTop: '0.25rem' }}>
                            Reason: {r.rejection_reason}
                          </div>
                        )}
                      </td>
                      <td>
                        {r.status === 'pending' && (
                          <button
                            className="btn btn--small btn--secondary"
                            onClick={() => cancelBorrow(r.id)}
                            disabled={busyId === r.id}
                          >
                            {busyId === r.id ? '…' : 'Cancel'}
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2 className="card__title">New catalog suggestions</h2>
        <p className="card__subtitle">
          <Link to="/app/request-new-item">Suggest a new title</Link> for your library to consider.
        </p>
        {newCatalog.length === 0 ? (
          <p className="muted">No suggestions yet.</p>
        ) : (
          <div className="table-wrapper">
            <table className="table">
              <thead>
                <tr><th>Title</th><th>Author</th><th>Submitted</th><th>Status</th></tr>
              </thead>
              <tbody>
                {newCatalog.map((r) => (
                  <tr key={r.id}>
                    <td>{r.title}</td>
                    <td>{r.author ?? '—'}</td>
                    <td>{new Date(r.created_at).toLocaleString()}</td>
                    <td>
                      <span className={statusBadgeClass(r.status)}>{statusLabel(r.status)}</span>
                      {r.status === 'rejected' && r.rejection_reason && (
                        <div className="muted" style={{ fontSize: '0.85rem', marginTop: '0.25rem' }}>
                          Reason: {r.rejection_reason}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  )
}
