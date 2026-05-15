import { Link } from 'react-router-dom'

export function NotAuthorizedPage() {
  return (
    <div className="card auth-card">
      <h1 className="card__title">Not authorized</h1>
      <p>Your account doesn't have permission to view that page.</p>
      <div className="form-actions">
        <Link to="/" className="btn">Back to home</Link>
        <Link to="/app/profile" className="btn btn--secondary">My profile</Link>
      </div>
    </div>
  )
}
