import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabaseClient.js'
import { LoadingPanel } from '../../components/LoadingPanel.jsx'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { statusBadgeClass, statusLabel } from '../../lib/statusBadge.js'

export function MyBorrowsPage() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  useEffect(() => {
    supabase
      .from('borrow_transactions')
      .select(
        `id, status, issued_at, due_at, returned_at,
         copy:copies(id, barcode, library_item:library_items(catalog_item:catalog_items(title, author), library:libraries(name)))`,
      )
      .order('issued_at', { ascending: false })
      .then(({ data, error: err }) => {
        if (err) setError(err.message)
        else setRows(data ?? [])
        setLoading(false)
      })
  }, [])

  if (loading) return <LoadingPanel />
  if (error) return <ErrorPanel message={error} />

  return (
    <>
      <h1>My borrows</h1>
      {rows.length === 0 ? (
        <p className="muted">You haven't borrowed anything yet.</p>
      ) : (
        <div className="table-wrapper">
          <table className="table">
            <thead>
              <tr>
                <th>Title</th>
                <th>Author</th>
                <th>Library</th>
                <th>Issued</th>
                <th>Due</th>
                <th>Returned</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const ci = r.copy?.library_item?.catalog_item
                const lib = r.copy?.library_item?.library
                const overdue = r.status === 'issued' && new Date(r.due_at) < new Date()
                return (
                  <tr key={r.id}>
                    <td>{ci?.title ?? '—'}</td>
                    <td>{ci?.author ?? '—'}</td>
                    <td>{lib?.name ?? '—'}</td>
                    <td>{new Date(r.issued_at).toLocaleDateString()}</td>
                    <td>{new Date(r.due_at).toLocaleDateString()}</td>
                    <td>{r.returned_at ? new Date(r.returned_at).toLocaleDateString() : '—'}</td>
                    <td>
                      <span className={statusBadgeClass(overdue ? 'overdue' : r.status)}>
                        {statusLabel(overdue ? 'overdue' : r.status)}
                      </span>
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
