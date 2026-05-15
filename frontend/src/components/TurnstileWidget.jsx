import { Turnstile } from '@marsidev/react-turnstile'

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY

export function TurnstileWidget({ onSuccess, onError, onExpire, action }) {
  if (!SITE_KEY) {
    return (
      <div className="turnstile-warning" role="alert">
        Turnstile not configured. Set <code>VITE_TURNSTILE_SITE_KEY</code> in <code>frontend/.env</code>.
      </div>
    )
  }
  return (
    <Turnstile
      siteKey={SITE_KEY}
      onSuccess={onSuccess}
      onError={onError}
      onExpire={onExpire}
      options={{ action, theme: 'light' }}
    />
  )
}
