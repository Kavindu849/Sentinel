import { AuditLogViewer } from '../../components/AuditLogViewer.jsx'
import { useAuth } from '../../context/AuthProvider.jsx'

export function AdminAuditLogsPage() {
  const { profile } = useAuth()
  return (
    <>
      <h1>Audit logs</h1>
      <p className="muted">Library-scoped log of administrative actions.</p>
      <AuditLogViewer scopeLibraryId={profile?.library_id} />
    </>
  )
}
