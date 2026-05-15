import { Link } from 'react-router-dom'
import { CatalogBrowser } from '../../components/CatalogBrowser.jsx'
import { useAuth } from '../../context/AuthProvider.jsx'

export function LandingPage() {
  const { session } = useAuth()
  return (
    <>
      <section className="hero">
        <h1>Public Library Catalog</h1>
        <p>
          Search across every participating municipal library. Discover books, find availability,
          and request items you'd like to borrow once you become a member.
        </p>
        {!session && (
          <div className="flex gap-1 flex-wrap">
            <Link to="/register" className="btn">Become a member</Link>
            <Link to="/login" className="btn btn--secondary">Login</Link>
          </div>
        )}
      </section>
      <CatalogBrowser />
    </>
  )
}
