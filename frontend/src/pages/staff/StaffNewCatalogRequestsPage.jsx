import { useEffect, useState } from 'react'
import { supabase, invokeFunction } from '../../lib/supabaseClient.js'
import { LoadingPanel } from '../../components/LoadingPanel.jsx'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { withTimeout } from '../../lib/withTimeout.js'

export function StaffNewCatalogRequestsPage() {
  const [rows, setRows] = useState([])
  const [materials, setMaterials] = useState([])
  const [subjects, setSubjects] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const [approving, setApproving] = useState(null)
  const [rejecting, setRejecting] = useState(null)
  const [busyId, setBusyId] = useState(null)

  const reload = async () => {
    setLoading(true)
    const [r, m, s] = await Promise.all([
      supabase
        .from('new_catalog_requests')
        .select('id, title, author, isbn, notes, status, created_at, member:profiles!member_id(full_name, access_code)')
        .eq('status', 'pending')
        .order('created_at', { ascending: true }),
      supabase.from('materials').select('id, name').order('name'),
      supabase.from('subjects').select('id, name').order('name'),
    ])
    if (r.error) setError(r.error.message)
    else setRows(r.data ?? [])
    setMaterials(m.data ?? [])
    setSubjects(s.data ?? [])
    setLoading(false)
  }

  useEffect(() => { reload() }, [])

  const reject = async ({ requestId, reason }) => {
    setBusyId(requestId)
    setFeedback(null)
    try {
      await withTimeout(
        invokeFunction('reject-new-catalog-request', {
          body: { request_id: requestId, rejection_reason: reason || null },
        }),
        30_000,
        "We couldn't reach the suggestion service. Please try again in a moment.",
      )
      setFeedback({ type: 'success', message: 'Suggestion rejected.' })
      setRejecting(null)
      reload()
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message ?? 'Could not reject suggestion.' })
    } finally {
      setBusyId(null)
    }
  }

  const approve = async (form) => {
    setFeedback(null)
    setBusyId(form.request_id)
    try {
      await withTimeout(
        invokeFunction('approve-new-catalog-request', { body: form }),
        30_000,
        "We couldn't reach the suggestion service. Please try again in a moment.",
      )
      setFeedback({ type: 'success', message: 'Approved and added to catalog.' })
      setApproving(null)
      reload()
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message ?? 'Could not approve suggestion.' })
    } finally {
      setBusyId(null)
    }
  }

  if (loading) return <LoadingPanel />
  if (error) return <ErrorPanel message={error} />

  return (
    <>
      <h1>New catalog suggestions</h1>
      {feedback && (
        <div className={`panel ${feedback.type === 'success' ? 'panel--success' : 'panel--error'}`}>
          {feedback.message}
        </div>
      )}
      {rows.length === 0 ? (
        <p className="muted">No suggestions awaiting review.</p>
      ) : (
        <div className="table-wrapper">
          <table className="table">
            <thead>
              <tr><th>Title</th><th>Author</th><th>ISBN</th><th>Member</th><th>Submitted</th><th>Action</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.title}</td>
                  <td>{r.author ?? '—'}</td>
                  <td>{r.isbn ?? '—'}</td>
                  <td>{r.member?.full_name ?? '—'}</td>
                  <td>{new Date(r.created_at).toLocaleDateString()}</td>
                  <td className="actions">
                    <button className="btn btn--small" onClick={() => setApproving(r)} disabled={busyId === r.id}>Approve</button>
                    <button className="btn btn--small btn--danger" onClick={() => setRejecting(r)} disabled={busyId === r.id}>Reject</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {approving && (
        <ApproveModal
          request={approving}
          materials={materials}
          subjects={subjects}
          submitting={busyId === approving.id}
          onCancel={() => setApproving(null)}
          onApprove={approve}
        />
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
        <h2 className="card__title">Reject catalog suggestion</h2>
        <p className="muted">{request.title}{request.author ? ` — ${request.author}` : ''}</p>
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
            {submitting ? 'Rejecting…' : 'Reject suggestion'}
          </button>
          <button type="button" className="btn btn--secondary" onClick={onCancel} disabled={submitting}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}

function ApproveModal({ request, materials, subjects, submitting, onCancel, onApprove }) {
  const [form, setForm] = useState({
    request_id: request.id,
    title: request.title,
    author: request.author ?? '',
    isbn: request.isbn ?? '',
    language: '',
    publication_year: '',
    material_id: '',
    subject_id: '',
    copies: 1,
  })

  const update = (key, value) => setForm((f) => ({ ...f, [key]: value }))

  return (
    <div className="modal-backdrop" onClick={submitting ? undefined : onCancel}>
      <div className="card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 720, margin: '2rem auto' }}>
        <h2 className="card__title">Approve and add to catalog</h2>
        <p className="muted">This will create the catalog item, add it to your library, and create initial copies.</p>
        <div className="form-grid form-grid--2">
          <div className="field"><label>Title</label><input value={form.title} onChange={(e) => update('title', e.target.value)} disabled={submitting} /></div>
          <div className="field"><label>Author</label><input value={form.author} onChange={(e) => update('author', e.target.value)} disabled={submitting} /></div>
          <div className="field"><label>ISBN</label><input value={form.isbn} onChange={(e) => update('isbn', e.target.value)} disabled={submitting} /></div>
          <div className="field"><label>Language</label><input value={form.language} onChange={(e) => update('language', e.target.value)} disabled={submitting} /></div>
          <div className="field"><label>Publication year</label><input type="number" value={form.publication_year} onChange={(e) => update('publication_year', e.target.value)} disabled={submitting} /></div>
          <div className="field">
            <label>Material</label>
            <select value={form.material_id} onChange={(e) => update('material_id', e.target.value)} disabled={submitting}>
              <option value="">—</option>
              {materials.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label>Subject</label>
            <select value={form.subject_id} onChange={(e) => update('subject_id', e.target.value)} disabled={submitting}>
              <option value="">—</option>
              {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div className="field"><label>Initial copies</label><input type="number" min="1" max="50" value={form.copies} onChange={(e) => update('copies', Number(e.target.value))} disabled={submitting} /></div>
        </div>
        <div className="form-actions">
          <button className="btn" onClick={() => onApprove(form)} disabled={submitting}>
            {submitting ? 'Approving…' : 'Approve'}
          </button>
          <button className="btn btn--secondary" onClick={onCancel} disabled={submitting}>Cancel</button>
        </div>
      </div>
    </div>
  )
}
