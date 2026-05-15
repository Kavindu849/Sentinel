import { Navigate, Outlet } from 'react-router-dom'
import { useAuth } from '../context/AuthProvider.jsx'
import { LoadingPanel } from '../components/LoadingPanel.jsx'
import { ROLES } from '../lib/constants.js'

// Library admins are also implicitly membership officers — they're already
// authorised to manage every member-facing record in their library, so the
// per-row is_membership_officer checkbox shouldn't gate them out of the
// membership-requests tab as well. System admins get the same escape hatch
// because they outrank both library admins and membership officers.
const MEMBERSHIP_OFFICER_BYPASS_ROLES = [ROLES.LIBRARY_ADMIN, ROLES.SYSTEM_ADMIN]

export function RequireRole({ allowed = [], requireMembershipOfficer = false }) {
  const { profile, loading } = useAuth()
  if (loading) return <LoadingPanel label="Checking permissions..." />
  if (!profile) return <Navigate to="/login" replace />
  if (allowed.length > 0 && !allowed.includes(profile.role)) {
    return <Navigate to="/not-authorized" replace />
  }
  if (
    requireMembershipOfficer
    && !profile.is_membership_officer
    && !MEMBERSHIP_OFFICER_BYPASS_ROLES.includes(profile.role)
  ) {
    return <Navigate to="/not-authorized" replace />
  }
  return <Outlet />
}
