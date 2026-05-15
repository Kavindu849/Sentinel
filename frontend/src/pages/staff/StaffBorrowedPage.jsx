import { useEffect, useState } from 'react'
import { supabase, invokeFunction } from '../../lib/supabaseClient.js'
import { LoadingPanel } from '../../components/LoadingPanel.jsx'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { withTimeout } from '../../lib/withTimeout.js'

export function StaffBorrowedPage() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const [busyId, setBusyId] = useState(null)

  const reload = async () => {
    setLoading(true)
    // Include 'overdue' as well — a separate cron / future migration may
    // promote rows from 'issued' to 'overdue' once their due date passes,
    // and those still need to appear on the desk so staff can chase them.
    // return-copy already accepts both states, so showing them here keeps
    // the workflows aligned.
    const { data, error: err } = await supabase
      .from('borrow_transactions')
      .select(
        `id, issued_at, due_at, status,
         copy:copies(id, barcode, library_item:library_items(catalog_item:catalog_items(title, author))),
         member:profiles!member_id(full_name, access_code)`,
      )
      .in('status', ['issued', 'overdue'])
      .order('due_at', { ascending: true })
    if (err) setError(err.message)
    else setRows(data ?? [])
    setLoading(false)
  }

  useEffect(() => { reload() }, [])

  const markReturned = async (id) => {
    setFeedback(null)
    setBusyId(id)
    try {
      await withTimeout(
        invokeFunction('return-copy', { body: { transaction_id: id } }),
        30_000,
        "We couldn't reach the return service. Please try again in a moment.",
      )
      setFeedback({ type: 'success', message: 'Marked returned.' })
      reload()
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message ?? 'Could not mark returned.' })
    } finally {
      setBusyId(null)
    }
  }

  const markLost = async (id) => {
    if (!window.confirm('Mark this copy as lost? The copy will be flagged as lost and the member may be liable for a replacement fee.')) return
    setFeedback(null)
    setBusyId(id)
    try {
      await withTimeout(
        invokeFunction('return-copy', { body: { transaction_id: id, lost: true } }),
        30_000,
        "We couldn't reach the return service. Please try again in a moment.",
      )
      setFeedback({ type: 'success', message: 'Marked lost.' })
      reload()
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message ?? 'Could not mark lost.' })
    } finally {
      setBusyId(null)
    }
  }

  if (loading) return <LoadingPanel />
  if (error) return <ErrorPanel message={error} />

  return (
    <>
      <h1>Currently borrowed</h1>
      {feedback && (
        <div className={`panel ${feedback.type === 'success' ? 'panel--success' : 'panel--error'}`}>
          {feedback.message}
        </div>
      )}
      {rows.length === 0 ? (
        <p className="muted">Nothing is currently checked out.</p>
      ) : (
        <div className="table-wrapper">
          <table className="table">
            <thead>
              <tr>
                <th>Title</th>
                <th>Member</th>
                <th>Card #</th>
                <th>Barcode</th>
                <th>Issued</th>
                <th>Due</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const overdue = new Date(r.due_at) < new Date()
                return (
                  <tr key={r.id}>
                    <td>{r.copy?.library_item?.catalog_item?.title ?? '—'}</td>
                    <td>{r.member?.full_name ?? '—'}</td>
                    <td>{r.member?.access_code ?? '—'}</td>
                    <td>{r.copy?.barcode ?? '—'}</td>
                    <td>{new Date(r.issued_at).toLocaleDateString()}</td>
                    <td>
                      <span className={overdue ? 'badge badge--red' : 'badge badge--amber'}>
                        {new Date(r.due_at).toLocaleDateString()}{overdue ? ' (overdue)' : ''}
                      </span>
                    </td>
                    <td className="actions">
                      <button
                        className="btn btn--small"
                        onClick={() => markReturned(r.id)}
                        disabled={busyId === r.id}
                      >
                        {busyId === r.id ? '…' : 'Return'}
                      </button>
                      <button
                        className="btn btn--small btn--danger"
                        onClick={() => markLost(r.id)}
                        disabled={busyId === r.id}
                      >
                        {busyId === r.id ? '…' : 'Lost'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
