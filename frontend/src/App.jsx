import { Navigate, Route, Routes } from 'react-router-dom'
import { Layout } from './components/Layout.jsx'
import { RequireAuth } from './routes/RequireAuth.jsx'
import { RequireActive } from './routes/RequireActive.jsx'
import { RequireRole } from './routes/RequireRole.jsx'
import { ROLES } from './lib/constants.js'

import { LandingPage } from './pages/public/LandingPage.jsx'
import { LoginPage } from './pages/public/LoginPage.jsx'
import { RegisterPage } from './pages/public/RegisterPage.jsx'
import { ForgotPasswordPage } from './pages/public/ForgotPasswordPage.jsx'
import { ResetPasswordPage } from './pages/public/ResetPasswordPage.jsx'
import { AcceptInvitePage } from './pages/public/AcceptInvitePage.jsx'

import { AuthCatalogPage } from './pages/app/AuthCatalogPage.jsx'
import { ProfilePage } from './pages/app/ProfilePage.jsx'
import { MyBorrowsPage } from './pages/app/MyBorrowsPage.jsx'
import { MyRequestsPage } from './pages/app/MyRequestsPage.jsx'
import { RequestNewItemPage } from './pages/app/RequestNewItemPage.jsx'

import { StaffCatalogPage } from './pages/staff/StaffCatalogPage.jsx'
import { StaffBorrowRequestsPage } from './pages/staff/StaffBorrowRequestsPage.jsx'
import { StaffBorrowedPage } from './pages/staff/StaffBorrowedPage.jsx'
import { StaffNewCatalogRequestsPage } from './pages/staff/StaffNewCatalogRequestsPage.jsx'
import { StaffMembershipRequestsPage } from './pages/staff/StaffMembershipRequestsPage.jsx'

import { AdminStaffPage } from './pages/admin/AdminStaffPage.jsx'
import { AdminMembersPage } from './pages/admin/AdminMembersPage.jsx'
import { AdminInvitePage } from './pages/admin/AdminInvitePage.jsx'
import { AdminLibraryPage } from './pages/admin/AdminLibraryPage.jsx'
import { AdminAuditLogsPage } from './pages/admin/AdminAuditLogsPage.jsx'

import { SysAdminLibrariesPage } from './pages/sysadmin/SysAdminLibrariesPage.jsx'
import { SysAdminUsersPage } from './pages/sysadmin/SysAdminUsersPage.jsx'
import { SysAdminAuditLogsPage } from './pages/sysadmin/SysAdminAuditLogsPage.jsx'

import { NotFoundPage } from './pages/NotFoundPage.jsx'
import { NotAuthorizedPage } from './pages/NotAuthorizedPage.jsx'

const STAFF = [ROLES.STAFF, ROLES.LIBRARY_ADMIN, ROLES.SYSTEM_ADMIN]
const ADMIN = [ROLES.LIBRARY_ADMIN, ROLES.SYSTEM_ADMIN]
const SYS = [ROLES.SYSTEM_ADMIN]

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        {/* Public */}
        <Route index element={<LandingPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/accept-invite" element={<AcceptInvitePage />} />
        <Route path="/not-authorized" element={<NotAuthorizedPage />} />

        {/* Authenticated */}
        <Route element={<RequireAuth />}>
          {/* /app on its own should send the user to a sensible default
              instead of falling through to NotFoundPage. Members can't see
              the staff/admin trees, so /app/catalog is the safest target —
              other roles get tab-redirected by their first nested index. */}
          <Route path="/app" element={<Navigate to="/app/catalog" replace />} />
          <Route path="/app/profile" element={<ProfilePage />} />
          <Route element={<RequireActive />}>
            <Route path="/app/catalog" element={<AuthCatalogPage />} />
            <Route path="/app/my-borrows" element={<MyBorrowsPage />} />
            <Route path="/app/my-requests" element={<MyRequestsPage />} />
            <Route path="/app/request-new-item" element={<RequestNewItemPage />} />

            {/* Staff */}
            <Route element={<RequireRole allowed={STAFF} />}>
              <Route path="/app/staff" element={<Navigate to="/app/staff/catalog" replace />} />
              <Route path="/app/staff/catalog" element={<StaffCatalogPage />} />
              <Route path="/app/staff/borrow-requests" element={<StaffBorrowRequestsPage />} />
              <Route path="/app/staff/borrowed" element={<StaffBorrowedPage />} />
              <Route path="/app/staff/new-catalog-requests" element={<StaffNewCatalogRequestsPage />} />
            </Route>

            <Route element={<RequireRole allowed={STAFF} requireMembershipOfficer />}>
              <Route path="/app/staff/membership-requests" element={<StaffMembershipRequestsPage />} />
            </Route>

            {/* Library admin */}
            <Route element={<RequireRole allowed={ADMIN} />}>
              <Route path="/app/admin" element={<Navigate to="/app/admin/staff" replace />} />
              <Route path="/app/admin/staff" element={<AdminStaffPage />} />
              <Route path="/app/admin/members" element={<AdminMembersPage />} />
              <Route path="/app/admin/invite" element={<AdminInvitePage />} />
              <Route path="/app/admin/library" element={<AdminLibraryPage />} />
              <Route path="/app/admin/audit-logs" element={<AdminAuditLogsPage />} />
            </Route>

            {/* System admin */}
            <Route element={<RequireRole allowed={SYS} />}>
              <Route path="/app/sysadmin" element={<Navigate to="/app/sysadmin/libraries" replace />} />
              <Route path="/app/sysadmin/libraries" element={<SysAdminLibrariesPage />} />
              <Route path="/app/sysadmin/users" element={<SysAdminUsersPage />} />
              <Route path="/app/sysadmin/audit-logs" element={<SysAdminAuditLogsPage />} />
            </Route>
          </Route>
        </Route>

        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  )
}
