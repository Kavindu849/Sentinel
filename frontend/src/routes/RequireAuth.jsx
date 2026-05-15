import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthProvider.jsx'
import { LoadingPanel } from '../components/LoadingPanel.jsx'

/**
 * Gate for /app/* routes. Three checks, in order:
 *   1. There must be a session.
 *   2. If the user has email-MFA enabled, profiles.mfa_passed_until must be
 *      in the future. Otherwise we bounce back to /login, which detects the
 *      AAL1-with-mfa-enabled state and re-issues an OTP. Without this guard
 *      a user could type /app/catalog into the address bar and skip MFA.
 *   3. (Profile loading is handled implicitly via `loading`.)
 */
export function RequireAuth() {
  const { session, profile, loading } = useAuth()
  const location = useLocation()
  if (loading) return <LoadingPanel label="Checking session..." />
  if (!session) return <Navigate to="/login" replace state={{ from: location }} />

  if (profile?.mfa_enabled) {
    const passedUntil = profile.mfa_passed_until ? new Date(profile.mfa_passed_until) : null
    const stillValid = passedUntil && passedUntil.getTime() > Date.now()
    if (!stillValid) {
      return <Navigate to="/login" replace state={{ from: location }} />
    }
  }

  return <Outlet />
}
