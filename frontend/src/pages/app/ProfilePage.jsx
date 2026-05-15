import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { useAuth } from '../../context/AuthProvider.jsx'
import { supabase } from '../../lib/supabaseClient.js'
import { ErrorPanel } from '../../components/ErrorPanel.jsx'
import { ROLE_LABELS, PROFILE_STATUS } from '../../lib/constants.js'

const STATUS_LABELS = {
  [PROFILE_STATUS.PENDING]: 'Pending approval',
  [PROFILE_STATUS.ACTIVE]: 'Active',
  [PROFILE_STATUS.DISABLED]: 'Disabled',
}

export function ProfilePage() {
  const { user, profile, refreshProfile } = useAuth()
  const { register, handleSubmit, reset, formState: { isSubmitting } } = useForm({
    defaultValues: { full_name: profile?.full_name ?? '' },
  })
  const [savedMsg, setSavedMsg] = useState(null)
  const [pwError, setPwError] = useState(null)
  const [pwSuccess, setPwSuccess] = useState(false)

  // Email-OTP MFA state. The flag itself lives on profiles.mfa_enabled; we
  // mirror it locally so the toggle reflects the latest write without a full
  // refreshProfile round-trip.
  const [mfaEnabled, setMfaEnabled] = useState(profile?.mfa_enabled ?? false)
  const [mfaError, setMfaError] = useState(null)
  const [mfaInfo, setMfaInfo] = useState(null)
  const [mfaBusy, setMfaBusy] = useState(false)

  useEffect(() => {
    setMfaEnabled(profile?.mfa_enabled ?? false)
  }, [profile?.mfa_enabled])

  // useForm() picks up defaultValues exactly once, on mount. If the profile
  // arrives later (because AuthProvider was still loading when this page
  // first rendered) the Full name input would otherwise stay blank until
  // the user clicked into it. Re-seeding via reset() once profile.full_name
  // is known fixes that without losing in-progress edits — the dependency
  // is on profile?.full_name only, so re-renders that don't change the
  // saved name don't clobber the field while the user is editing.
  useEffect(() => {
    if (profile?.full_name) reset({ full_name: profile.full_name })
  }, [profile?.full_name, reset])

  const saveProfile = async ({ full_name }) => {
    setSavedMsg(null)
    const { error } = await supabase
      .from('profiles')
      .update({ full_name })
      .eq('id', profile.id)
    if (error) {
      setSavedMsg({ type: 'error', message: error.message })
    } else {
      setSavedMsg({ type: 'success', message: 'Profile updated.' })
      await refreshProfile()
    }
  }

  const changePassword = async (e) => {
    e.preventDefault()
    setPwError(null); setPwSuccess(false)
    const form = new FormData(e.currentTarget)
    const password = form.get('newPassword')
    if (!password || password.length < 8) {
      setPwError('Password must be at least 8 characters.')
      return
    }
    const { error } = await supabase.auth.updateUser({ password })
    if (error) setPwError(error.message)
    else {
      setPwSuccess(true)
      e.currentTarget.reset()
    }
  }

  const setMfaPreference = async (next) => {
    if (mfaBusy) return
    setMfaBusy(true)
    setMfaError(null)
    setMfaInfo(null)
    try {
      const update = { mfa_enabled: next }
      const { error } = await supabase
        .from('profiles')
        .update(update)
        .eq('id', profile.id)
      if (error) {
        setMfaError(error.message)
        return
      }
      setMfaEnabled(next)
      setMfaInfo(
        next
          ? 'Email MFA is on. The next time you sign in, a 6-digit code will be sent to your email.'
          : 'Email MFA is off. Future sign-ins will only require your password.',
      )
      await refreshProfile()
    } finally {
      setMfaBusy(false)
    }
  }

  if (!profile) return <ErrorPanel title="Profile not loaded" message="Try refreshing the page." />

  return (
    <>
      <h1>My profile</h1>

      <section className="card">
        <h2 className="card__title">Account</h2>
        <dl className="kv-list">
          <dt>Email</dt><dd>{user?.email}</dd>
          <dt>Role</dt><dd>{ROLE_LABELS[profile.role] ?? profile.role}</dd>
          <dt>Library</dt><dd>{profile.library?.name ?? '—'}</dd>
          <dt>Library card #</dt><dd>{profile.access_code ?? '—'}</dd>
          <dt>Status</dt><dd>{STATUS_LABELS[profile.status] ?? profile.status}</dd>
        </dl>
      </section>

      <section className="card">
        <h2 className="card__title">Personal details</h2>
        <form onSubmit={handleSubmit(saveProfile)}>
          <div className="field">
            <label htmlFor="full_name">Full name</label>
            <input id="full_name" {...register('full_name', { required: true })} />
          </div>
          {savedMsg && (
            <div className={`panel ${savedMsg.type === 'success' ? 'panel--success' : 'panel--error'}`}>
              {savedMsg.message}
            </div>
          )}
          <div className="form-actions">
            <button className="btn" type="submit" disabled={isSubmitting}>Save</button>
          </div>
        </form>
      </section>

      <section className="card">
        <h2 className="card__title">Change password</h2>
        <form onSubmit={changePassword}>
          <div className="field">
            <label htmlFor="newPassword">New password</label>
            <input id="newPassword" name="newPassword" type="password" autoComplete="new-password" required />
          </div>
          {pwError && <ErrorPanel message={pwError} />}
          {pwSuccess && <div className="panel panel--success">Password updated.</div>}
          <div className="form-actions">
            <button className="btn" type="submit">Update password</button>
          </div>
        </form>
      </section>

      <section className="card">
        <h2 className="card__title">Multi-factor authentication (email)</h2>
        <p className="card__subtitle">
          When enabled, every sign-in requires a 6-digit code sent to{' '}
          <strong>{user?.email}</strong>. The code expires in 10 minutes and the
          MFA window lasts 2 hours per device.
        </p>
        {mfaError && <ErrorPanel message={mfaError} />}
        {mfaInfo && !mfaError && <div className="panel panel--success">{mfaInfo}</div>}

        <div className="flex gap-2 mb-1" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <span className={mfaEnabled ? 'badge badge--green' : 'badge badge--gray'}>
            {mfaEnabled ? 'Enabled' : 'Disabled'}
          </span>
          {mfaEnabled ? (
            <button
              type="button"
              className="btn btn--danger"
              onClick={() => setMfaPreference(false)}
              disabled={mfaBusy}
            >
              {mfaBusy ? 'Saving…' : 'Disable email MFA'}
            </button>
          ) : (
            <button
              type="button"
              className="btn"
              onClick={() => setMfaPreference(true)}
              disabled={mfaBusy}
            >
              {mfaBusy ? 'Saving…' : 'Enable email MFA'}
            </button>
          )}
        </div>
      </section>
    </>
  )
}
