import { Link } from 'react-router-dom'

export function NotFoundPage() {
  return (
    <div className="card auth-card">
      <h1 className="card__title">Page not found</h1>
      <p>The page you requested doesn't exist or has been moved.</p>
      <Link to="/" className="btn">Back to home</Link>
    </div>
  )
}
