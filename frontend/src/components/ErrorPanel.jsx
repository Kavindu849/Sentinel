export function ErrorPanel({ title = 'Something went wrong', message, action }) {
  return (
    <div className="panel panel--error" role="alert">
      <h2 className="panel__title">{title}</h2>
      {message && <p className="panel__message">{message}</p>}
      {action && <div className="panel__action">{action}</div>}
    </div>
  )
}
