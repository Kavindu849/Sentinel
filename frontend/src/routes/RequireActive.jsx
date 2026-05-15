import { Outlet } from 'react-router-dom'
import { useAuth } from '../context/AuthProvider.jsx'
import { LoadingPanel } from '../components/LoadingPanel.jsx'
import { ErrorPanel } from '../components/ErrorPanel.jsx'
import { PROFILE_STATUS } from '../lib/constants.js'

export function RequireActive() {
  const { profile, loading, profileError } = useAuth()
  if (loading) return <LoadingPanel label="Loading profile..." />
  if (profileError) return <ErrorPanel message={profileError} />
  if (!profile) {
    return (
      <ErrorPanel
        title="Profile not found"
        message="Your account exists but no profile is attached. Please contact a library administrator."
      />
    )
  }
  if (profile.status === PROFILE_STATUS.PENDING) {
    return (
      <ErrorPanel
        title="Membership pending approval"
        message="Your membership request is awaiting review by a library officer. You'll receive an email once it has been approved."
      />
    )
  }
  if (profile.status === PROFILE_STATUS.DISABLED) {
    return (
      <ErrorPanel
        title="Account disabled"
        message="Your account has been disabled. Please contact a library administrator if you believe this is a mistake."
      />
    )
  }
  return <Outlet />
}
