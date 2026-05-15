import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthProvider.jsx'
import { ROLES, ROLE_LABELS } from '../lib/constants.js'

export function Layout() {
  const { session, profile, signOut } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()

  const isMember = profile?.role === ROLES.MEMBER
  const isStaff =
    profile && [ROLES.STAFF, ROLES.LIBRARY_ADMIN, ROLES.SYSTEM_ADMIN].includes(profile.role)
  const isLibraryAdmin =
    profile && [ROLES.LIBRARY_ADMIN, ROLES.SYSTEM_ADMIN].includes(profile.role)
  const isSysAdmin = profile?.role === ROLES.SYSTEM_ADMIN
  // Mirrors the rule in routes/RequireRole.jsx: library/system admins
  // implicitly count as membership officers so they always see the tab,
  // while plain staff only see it when explicitly flagged.
  const canApproveMembers =
    isStaff && (profile?.is_membership_officer || isLibraryAdmin)

  const handleLogout = async () => {
    await signOut()
    navigate('/', { replace: true })
  }

  const sectionTabs = (() => {
    const path = location.pathname
    if (path.startsWith('/app/staff') && isStaff) {
      const tabs = [
        { to: '/app/staff/catalog', label: 'Catalog' },
        { to: '/app/staff/borrow-requests', label: 'Borrow requests' },
        { to: '/app/staff/borrowed', label: 'Currently borrowed' },
        { to: '/app/staff/new-catalog-requests', label: 'New catalog suggestions' },
      ]
      if (canApproveMembers) {
        tabs.push({ to: '/app/staff/membership-requests', label: 'Membership requests' })
      }
      return { title: 'Staff', tabs }
    }
    if (path.startsWith('/app/admin') && isLibraryAdmin) {
      return {
        title: 'Library administration',
        tabs: [
          { to: '/app/admin/staff', label: 'Staff' },
          { to: '/app/admin/members', label: 'Members' },
          { to: '/app/admin/invite', label: 'Invite' },
          { to: '/app/admin/library', label: 'Library settings' },
          { to: '/app/admin/audit-logs', label: 'Audit logs' },
        ],
      }
    }
    if (path.startsWith('/app/sysadmin') && isSysAdmin) {
      return {
        title: 'System administration',
        tabs: [
          { to: '/app/sysadmin/libraries', label: 'Libraries' },
          { to: '/app/sysadmin/users', label: 'Users' },
          { to: '/app/sysadmin/audit-logs', label: 'Audit logs' },
        ],
      }
    }
    return null
  })()

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar__inner container">
          <Link to="/" className="brand">
            <span className="brand__crest" aria-hidden="true">LIB</span>
            <span className="brand__text">
              <span className="brand__line1">Municipal Library</span>
              <span className="brand__line2">Management System</span>
            </span>
          </Link>
          <nav className="topbar__nav" aria-label="Primary">
            <NavLink to="/" end>Catalog</NavLink>
            {!session && <NavLink to="/login">Login</NavLink>}
            {!session && <NavLink to="/register">Register</NavLink>}
            {session && profile && (
              <>
                {isMember && (
                  <>
                    <NavLink to="/app/catalog">My Catalog</NavLink>
                    <NavLink to="/app/my-borrows">My Borrows</NavLink>
                    <NavLink to="/app/my-requests">My Requests</NavLink>
                  </>
                )}
                {isStaff && <NavLink to="/app/staff/catalog">Staff</NavLink>}
                {isLibraryAdmin && <NavLink to="/app/admin/staff">Admin</NavLink>}
                {isSysAdmin && <NavLink to="/app/sysadmin/libraries">SysAdmin</NavLink>}
                <NavLink to="/app/profile">Profile</NavLink>
                <button type="button" className="link-button" onClick={handleLogout}>Logout</button>
              </>
            )}
          </nav>
        </div>
        {session && profile && (
          <div className="topbar__sub container">
            <span>Signed in as <strong>{profile.full_name ?? session.user.email}</strong></span>
            <span className="topbar__sub-sep">|</span>
            <span>{ROLE_LABELS[profile.role] ?? profile.role}</span>
            {profile.library?.name && (
              <>
                <span className="topbar__sub-sep">|</span>
                <span>{profile.library.name}</span>
              </>
            )}
            {profile.access_code && (
              <>
                <span className="topbar__sub-sep">|</span>
                <span>Card #{profile.access_code}</span>
              </>
            )}
          </div>
        )}
      </header>
      {sectionTabs && (
        <nav className="section-nav" aria-label={sectionTabs.title}>
          <div className="container section-nav__inner">
            <span className="section-nav__title">{sectionTabs.title}</span>
            <div className="section-nav__tabs">
              {sectionTabs.tabs.map((t) => (
                <NavLink key={t.to} to={t.to} end>{t.label}</NavLink>
              ))}
            </div>
          </div>
        </nav>
      )}
      <main className="container content">
        <Outlet />
      </main>
      <footer className="footer">
        <div className="container footer__inner">
          <span>(c) Municipal Library Management System</span>
          <span className="footer__sep">|</span>
          <Link to="/">Public catalog</Link>
          <span className="footer__sep">|</span>
          <a href="https://www.natlib.lk/" target="_blank" rel="noreferrer">National Library</a>
        </div>
      </footer>
    </div>
  )
}
