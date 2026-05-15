export function LoadingPanel({ label = 'Loading...' }) {
  return (
    <div className="panel panel--center" role="status" aria-live="polite">
      <div className="spinner" aria-hidden="true" />
      <p className="panel__label">{label}</p>
    </div>
  )
}
