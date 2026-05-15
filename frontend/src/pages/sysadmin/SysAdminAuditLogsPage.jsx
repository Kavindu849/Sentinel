import { AuditLogViewer } from '../../components/AuditLogViewer.jsx'

export function SysAdminAuditLogsPage() {
  return (
    <>
      <h1>Audit logs (global)</h1>
      <p className="muted">All administrative actions across every library.</p>
      <AuditLogViewer />
    </>
  )
}
