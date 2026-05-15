import { useState } from 'react'
import { Link } from 'react-router-dom'
import { CatalogBrowser } from '../../components/CatalogBrowser.jsx'
import { useAuth } from '../../context/AuthProvider.jsx'
import { invokeFunction } from '../../lib/supabaseClient.js'
import { ROLES } from '../../lib/constants.js'
import { withTimeout } from '../../lib/withTimeout.js'

export function AuthCatalogPage() {
  const { profile } = useAuth()
  const isMember = profile?.role === ROLES.MEMBER
  const [busyId, setBusyId] = useState(null)
  const [feedback, setFeedback] = useState(null)

  const requestBorrow = async (libraryItemId) => {
    setBusyId(libraryItemId)
    setFeedback(null)
    try {
      await withTimeout(
        invokeFunction('borrow-request', { body: { library_item_id: libraryItemId } }),
        30_000,
        "We couldn't reach the borrow service. Please try again in a moment.",
      )
      setFeedback({ type: 'success', message: 'Borrow request submitted. Track it under My Requests.' })
    } catch (err) {
      setFeedback({ type: 'error', message: err?.message ?? 'Could not submit request.' })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Catalog</h1>
          <p className="muted">
            {isMember
              ? <>Browse all participating libraries. Click <strong>Request to borrow</strong> on any item with available copies.</>
              : <>Browse all participating libraries. Borrowing is reserved for members.</>}
          </p>
        </div>
        {isMember && (
          <Link to="/app/request-new-item" className="btn btn--secondary">Suggest a new title</Link>
        )}
      </div>
      {feedback && (
        <div className={`panel ${feedback.type === 'success' ? 'panel--success' : 'panel--error'}`}>
          {feedback.message}
        </div>
      )}
      <CatalogBrowser
        defaultLibraryId={profile?.library_id ?? ''}
        onItemAction={
          isMember
            ? (row) => {
                const available = (row.copies ?? []).some((c) => c.status === 'available')
                if (!available) return <span className="muted">No copies</span>
                return (
                  <button
                    type="button"
                    className="btn btn--small btn--secondary"
                    disabled={busyId === row.id}
                    onClick={() => requestBorrow(row.id)}
                  >
                    {busyId === row.id ? '...' : 'Request to borrow'}
                  </button>
                )
              }
            : null
        }
      />
    </>
  )
}
