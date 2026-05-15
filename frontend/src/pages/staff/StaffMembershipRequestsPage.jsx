import { useEffect, useState } from 'react'
import { supabase, invokeFunction } from '../../lib/supabaseClient.js'
import { LoadingPanel } from '../../components/LoadingPanel.jsx'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { withTimeout } from '../../lib/withTimeout.js'

export function StaffMembershipRequestsPage() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const [rejecting, setRejecting] = useState(null) // membership_request row

  const reload = async () => {
    setLoading(true)
    const { data, error: err } = await supabase
      .from('membership_requests')
      .select(
        `id, status, requested_at, applicant_email, applicant_full_name, applicant_phone, applicant_address,
         library:libraries(id, name)`,
      )
      .eq('status', 'pending')
      .order('requested_at', { ascending: true })
    if (err) setError(err.message)
    else setRows(data ?? [])
    setLoading(false)
  }

  useEffect(() => { reload() }, [])

  const approve = async (id) => {
    setBusyId(id)
    setFeedback(null)
    try {
      await withTimeout(
        invokeFunction('approve-membership', { body: { request_id: id } }),
        30_000,
        "We couldn't reach the membership service. Please try again in a moment.",
      )
      setFeedback({ type: 'success', message: 'Member approved.' })
      reload()
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message ?? 'Could not approve.' })
    } finally {
      setBusyId(null)
    }
  }

  const reject = async ({ requestId, reason }) => {
    setBusyId(requestId)
    setFeedback(null)
    try {
      await withTimeout(
        invokeFunction('reject-membership', {
          body: { request_id: requestId, rejection_reason: reason || null },
        }),
        30_000,
        "We couldn't reach the membership service. Please try again in a moment.",
      )
      setFeedback({ type: 'success', message: 'Request rejected.' })
      setRejecting(null)
      reload()
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message ?? 'Could not reject.' })
    } finally {
      setBusyId(null)
    }
  }

  if (loading) return <LoadingPanel />
  if (error) return <ErrorPanel message={error} />

  return (
    <>
      <h1>Membership requests</h1>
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
              <tr>
                <th>Name</th><th>Email</th><th>Phone</th><th>Library</th><th>Submitted</th><th>Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.applicant_full_name}</td>
                  <td>{r.applicant_email}</td>
                  <td>{r.applicant_phone ?? '—'}</td>
                  <td>{r.library?.name ?? '—'}</td>
                  <td>{new Date(r.requested_at).toLocaleString()}</td>
                  <td className="actions">
                    <button className="btn btn--small" disabled={busyId === r.id} onClick={() => approve(r.id)}>
                      {busyId === r.id ? '…' : 'Approve'}
                    </button>
                    <button className="btn btn--small btn--danger" disabled={busyId === r.id} onClick={() => setRejecting(r)}>
                      Reject
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {rejecting && (
        <RejectModal
          request={rejecting}
          submitting={busyId === rejecting.id}
          onCancel={() => setRejecting(null)}
          onReject={(reason) => reject({ requestId: rejecting.id, reason })}
        />
      )}
    </>
  )
}

function RejectModal({ request, submitting, onCancel, onReject }) {
  const [reason, setReason] = useState('')
  return (
    <div className="modal-backdrop" onClick={submitting ? undefined : onCancel}>
      <div className="card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 480, margin: '2rem auto' }}>
        <h2 className="card__title">Reject membership request</h2>
        <p className="muted">
          {request.applicant_full_name} — {request.applicant_email}
        </p>
        <div className="field">
          <label htmlFor="reject-reason">Reason (optional)</label>
          <textarea
            id="reject-reason"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="The applicant will see this in the rejection email."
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
            {submitting ? 'Rejecting…' : 'Reject application'}
          </button>
          <button type="button" className="btn btn--secondary" onClick={onCancel} disabled={submitting}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
