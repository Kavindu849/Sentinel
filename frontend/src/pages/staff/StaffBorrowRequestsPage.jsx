import { useEffect, useState } from 'react'
import { supabase, invokeFunction } from '../../lib/supabaseClient.js'
import { LoadingPanel } from '../../components/LoadingPanel.jsx'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { withTimeout } from '../../lib/withTimeout.js'

export function StaffBorrowRequestsPage() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const [issuing, setIssuing] = useState(null) // borrow_request row
  const [rejecting, setRejecting] = useState(null) // borrow_request row
  const [busyId, setBusyId] = useState(null)

  const reload = async () => {
    setLoading(true)
    const { data, error: err } = await supabase
      .from('borrow_requests')
      .select(
        `id, status, requested_at, library_item:library_items(id, library_id, catalog_item:catalog_items(title, author), copies(id, barcode, status)),
         member:profiles!member_id(full_name, access_code, library_id)`,
      )
      .eq('status', 'pending')
      .order('requested_at', { ascending: true })
    if (err) setError(err.message)
    else setRows(data ?? [])
    setLoading(false)
  }

  useEffect(() => { reload() }, [])

  const reject = async ({ requestId, reason }) => {
    setBusyId(requestId)
    setFeedback(null)
    try {
      await withTimeout(
        invokeFunction('approve-borrow-request', {
          body: { request_id: requestId, action: 'reject', rejection_reason: reason || null },
        }),
        30_000,
        "We couldn't reach the borrow service. Please try again in a moment.",
      )
      setFeedback({ type: 'success', message: 'Request rejected.' })
      setRejecting(null)
      reload()
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message ?? 'Could not reject request.' })
    } finally {
      setBusyId(null)
    }
  }

  const issue = async ({ requestId, copyId, dueDays }) => {
    setFeedback(null)
    try {
      await withTimeout(
        invokeFunction('issue-copy', {
          body: { request_id: requestId, copy_id: copyId, due_days: Number(dueDays) || 14 },
        }),
        30_000,
        "We couldn't reach the issue service. Please try again in a moment.",
      )
      setFeedback({ type: 'success', message: 'Copy issued.' })
      setIssuing(null)
      reload()
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message ?? 'Could not issue copy.' })
    }
  }

  if (loading) return <LoadingPanel />
  if (error) return <ErrorPanel message={error} />

  return (
    <>
      <h1>Pending borrow requests</h1>
      {feedback && (
        <div className={`panel ${feedback.type === 'success' ? 'panel--success' : 'panel--error'}`}>
          {feedback.message}
        </div>
      )}
      {rows.length === 0 ? (
        <p className="muted">No pending requests.</p>
      ) : (
        <div className="table-wrapper">
          <table className="table">
            <thead>
              <tr><th>Member</th><th>Card #</th><th>Title</th><th>Submitted</th><th>Action</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.member?.full_name ?? '—'}</td>
                  <td>{r.member?.access_code ?? '—'}</td>
                  <td>{r.library_item?.catalog_item?.title ?? '—'}</td>
                  <td>{new Date(r.requested_at).toLocaleString()}</td>
                  <td className="actions">
                    <button
                      className="btn btn--small"
                      onClick={() => setIssuing(r)}
                      disabled={busyId === r.id}
                    >
                      Issue
                    </button>
                    <button
                      className="btn btn--small btn--danger"
                      onClick={() => setRejecting(r)}
                      disabled={busyId === r.id}
                    >
                      Reject
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {issuing && (
        <IssueModal request={issuing} onCancel={() => setIssuing(null)} onIssue={issue} />
      )}
      {rejecting && (
        <RejectModal
          request={rejecting}
          onCancel={() => setRejecting(null)}
          onReject={(reason) => reject({ requestId: rejecting.id, reason })}
          submitting={busyId === rejecting.id}
        />
      )}
    </>
  )
}

function RejectModal({ request, onCancel, onReject, submitting }) {
  const [reason, setReason] = useState('')
  return (
    <div className="modal-backdrop" onClick={submitting ? undefined : onCancel}>
      <div className="card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480, margin: '2rem auto' }}>
        <h2 className="card__title">Reject borrow request</h2>
        <p className="muted">
          {request.library_item?.catalog_item?.title} — {request.member?.full_name}
        </p>
        <div className="field">
          <label htmlFor="reject-reason">Reason (optional)</label>
          <textarea
            id="reject-reason"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="The member will see this in the rejection email."
            disabled={submitting}
          />
        </div>
        <div className="form-actions">
          <button
            type="button"
            className="btn btn--danger"
            onClick={() => onReject(reason.trim())}
            disabled={submitting}
          >
            {submitting ? 'Rejecting…' : 'Reject request'}
          </button>
          <button type="button" className="btn btn--secondary" onClick={onCancel} disabled={submitting}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}

function IssueModal({ request, onCancel, onIssue }) {
  const copies = (request.library_item?.copies ?? []).filter((c) => c.status === 'available')
  const [copyId, setCopyId] = useState(copies[0]?.id ?? '')
  const [dueDays, setDueDays] = useState(14)
  const [submitting, setSubmitting] = useState(false)

  const handleIssue = async () => {
    if (submitting || !copyId) return
    setSubmitting(true)
    try {
      await onIssue({ requestId: request.id, copyId, dueDays })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={submitting ? undefined : onCancel}>
      <div className="card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480, margin: '2rem auto' }}>
        <h2 className="card__title">Issue copy</h2>
        <p>{request.library_item?.catalog_item?.title} — {request.member?.full_name}</p>
        {copies.length === 0 ? (
          <ErrorPanel title="No available copies" message="All copies are currently checked out." />
        ) : (
          <>
            <div className="field">
              <label>Choose copy</label>
              <select value={copyId} onChange={(e) => setCopyId(e.target.value)} disabled={submitting}>
                {copies.map((c) => <option key={c.id} value={c.id}>{c.barcode ?? `Copy ${c.id.slice(0, 8)}`}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Due in (days)</label>
              <input type="number" min="1" max="90" value={dueDays} onChange={(e) => setDueDays(e.target.value)} disabled={submitting} />
            </div>
          </>
        )}
        <div className="form-actions">
          {copies.length > 0 && (
            <button className="btn" onClick={handleIssue} disabled={submitting}>
              {submitting ? 'Issuing…' : 'Issue'}
            </button>
          )}
          <button className="btn btn--secondary" onClick={onCancel} disabled={submitting}>Cancel</button>
        </div>
      </div>
    </div>
  )
}
