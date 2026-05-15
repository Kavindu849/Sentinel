import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabaseClient.js'

const AuthContext = createContext(null)

// ---------------------------------------------------------------------------
// Persisted profile cache
//
// The supabase JWT is already kept in localStorage by supabase-js itself
// (persistSession: true, default storage). The *profile* row, however, was
// previously held only in React state — which meant every page reload, every
// tab-focus return, and every onAuthStateChange event had to wait for a
// fresh profiles round-trip before RequireAuth could decide where to
// route, the topbar could render the user's name, etc.
//
// When the network is healthy that round-trip is ~200 ms and nobody
// notices. When the underlying TCP socket to Supabase is in a half-open
// state after the tab has been idle for a while (Cloudflare proxy timeout),
// the round-trip hangs for the full 12 s timedFetch ceiling and the user
// sees the entire app stuck on a loading panel.
//
// Caching the profile under a versioned key in localStorage lets us
// rehydrate it synchronously on mount, so the UI is responsive immediately
// and the fresh fetch can run quietly in the background. If the fresh
// fetch returns a different payload we update; if it fails we keep showing
// the cached one rather than wiping the screen.
//
// The key is bumped (v1, v2, ...) when the cached shape changes so old
// browsers don't try to read an incompatible payload after a deploy.
// ---------------------------------------------------------------------------
const PROFILE_STORAGE_KEY = 'lms.profile.v1'

function readPersistedProfile() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || !parsed.user_id) return null
    return parsed
  } catch {
    return null
  }
}

function writePersistedProfile(profile) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    if (profile && profile.user_id) {
      window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile))
    } else {
      window.localStorage.removeItem(PROFILE_STORAGE_KEY)
    }
  } catch {
    // localStorage can be full or disabled (private mode on Safari etc.).
    // Cache miss is fine; we'll just refetch.
  }
}

// Fields RequireAuth, the topbar, and the role-based redirect chain
// actually read. Used to decide whether a freshly fetched profile is
// meaningfully different from the cached one — if not, skip the setState
// to avoid spurious re-renders that re-trigger child useEffect deps.
const PROFILE_COMPARE_FIELDS = [
  'id',
  'user_id',
  'role',
  'library_id',
  'status',
  'full_name',
  'access_code',
  'is_membership_officer',
  'mfa_enabled',
  'mfa_passed_until',
]

function profilesEqual(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  for (const f of PROFILE_COMPARE_FIELDS) {
    if (a[f] !== b[f]) return false
  }
  // library is a nested object — compare its id only (name rarely changes).
  const aLib = a.library?.id ?? null
  const bLib = b.library?.id ?? null
  return aLib === bLib
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null)
  const [profile, setProfileState] = useState(() => readPersistedProfile())
  const [loading, setLoading] = useState(true)
  const [profileError, setProfileError] = useState(null)

  // Mirror the latest profile so callbacks can read it without recreating
  // when it changes. Keeps onAuthStateChange's early-return cheap.
  const profileRef = useRef(profile)
  useEffect(() => {
    profileRef.current = profile
  }, [profile])

  const setProfile = useCallback((next) => {
    setProfileState((prev) => {
      const value = typeof next === 'function' ? next(prev) : next
      writePersistedProfile(value)
      return value
    })
  }, [])

  const loadProfile = useCallback(async (userId) => {
    if (!userId) {
      setProfile(null)
      return null
    }
    const { data, error } = await supabase
      .from('profiles')
      .select(
        'id, user_id, role, library_id, status, full_name, access_code, is_membership_officer, mfa_enabled, mfa_passed_until, library:libraries(id, name)',
      )
      .eq('user_id', userId)
      .maybeSingle()
    if (error) {
      setProfileError(error.message)
      // Deliberately do NOT clear the cached profile on transient fetch
      // errors — keeping the stale value visible is better UX than wiping
      // the topbar/role state every time a tab-focus refetch fails.
      return null
    }
    setProfileError(null)
    if (!profilesEqual(profileRef.current, data)) {
      setProfile(data)
    } else if (data && profileRef.current !== data) {
      // Same content, but ensure persisted copy is in sync (e.g. after
      // rehydration from an older shape that happened to match).
      writePersistedProfile(data)
    }
    return data
  }, [setProfile])

  useEffect(() => {
    let isMounted = true
    supabase.auth.getSession().then(async ({ data }) => {
      if (!isMounted) return
      setSession(data.session)
      if (data.session?.user) {
        // If the cached profile already matches this user, the UI is
        // already rendering correctly. Do the network reload anyway so
        // any server-side changes (role bump, library reassignment) get
        // picked up — but the cached values stay visible while it runs.
        await loadProfile(data.session.user.id)
      } else {
        // No session — clear any leftover cached profile from a previous
        // user so the next login starts clean.
        setProfile(null)
      }
      setLoading(false)
    })

    const { data: sub } = supabase.auth.onAuthStateChange(async (event, newSession) => {
      setSession(newSession)
      if (!newSession?.user) {
        setProfile(null)
        return
      }
      // Only re-fetch the profile when the identity itself might have
      // changed. supabase-js fires onAuthStateChange for a bunch of events
      // — INITIAL_SESSION (also fired right after createClient and again on
      // every storage rehydration), TOKEN_REFRESHED (every visibility-change
      // tick on a foregrounded tab, plus every ~50 minutes by the auto-
      // refresh interval), PASSWORD_RECOVERY, SIGNED_IN, USER_UPDATED,
      // MFA_CHALLENGE_VERIFIED, SIGNED_OUT.
      //
      // Re-running loadProfile() on every TOKEN_REFRESHED costs a full
      // PostgREST round-trip and replaces the `profile` state reference —
      // which causes every component that has profile in a useEffect dep
      // (or derives anything from it) to re-render and re-fire its own
      // queries. After tab-focus return that pile-up was a major
      // contributor to "all my internal tabs are stuck refreshing".
      // INITIAL_SESSION is also redundant because the explicit
      // getSession() path above has already populated the profile.
      //
      // role / library_id / status / mfa_enabled all change via either an
      // explicit user action (USER_UPDATED) or a sign-in. So restricting
      // the reload to those events loses no correctness while removing
      // the per-tab-switch churn.
      if (
        event === 'SIGNED_IN' ||
        event === 'USER_UPDATED' ||
        event === 'MFA_CHALLENGE_VERIFIED'
      ) {
        // SIGNED_IN also fires on every tab focus when supabase-js
        // re-hydrates from storage. If we already have the profile for
        // this exact user with a non-null role, skip the fetch — the
        // cached profile is good enough until USER_UPDATED says
        // otherwise. (Mirrors Unicsal-Store's pattern.)
        if (
          event === 'SIGNED_IN' &&
          profileRef.current?.user_id === newSession.user.id &&
          profileRef.current?.role
        ) {
          return
        }
        await loadProfile(newSession.user.id)
      }
    })

    return () => {
      isMounted = false
      sub.subscription.unsubscribe()
    }
  }, [loadProfile, setProfile])

  // -------------------------------------------------------------------------
  // Visibility-change recovery
  //
  // Browsers (and intermediate proxies like Cloudflare in front of Supabase)
  // silently drop idle TCP connections. When a tab regains focus after >~30 s
  // of being hidden, the next fetch hits a half-open socket that the
  // browser still believes is alive, and that fetch hangs until either
  // HTTP/2 PING reaps the connection (15-60 s) or our timedFetch ceiling
  // fires. Either way, the user sees an unresponsive UI on every internal
  // tab they navigate to.
  //
  // Layered recovery (mirrors Unicsal-Store's Layout.tsx pattern):
  //
  //   <  5 s hidden  -> quick app-switch, do nothing.
  //   5 s - 5 min   -> validate the session is still alive via a fast
  //                    getSession() (which is local-only when the JWT
  //                    hasn't expired, or refresh-via-network when it
  //                    has) and refresh the profile in the background
  //                    if it has been >60 s since the last load.
  //   > 5 min       -> hard window.location.reload(). At this point the
  //                    cost of one clean reload is much lower than the
  //                    probability that EVERY downstream socket will
  //                    survive, and the user would have refreshed
  //                    manually anyway.
  // -------------------------------------------------------------------------
  const lastVisibleAtRef = useRef(Date.now())
  const lastProfileLoadedAtRef = useRef(profile ? Date.now() : 0)

  // Keep lastProfileLoadedAtRef in sync any time profile actually changes.
  useEffect(() => {
    if (profile) lastProfileLoadedAtRef.current = Date.now()
  }, [profile])

  useEffect(() => {
    if (typeof document === 'undefined') return

    const HIDDEN_GRACE_MS = 5_000
    const HARD_RELOAD_AFTER_MS = 5 * 60 * 1000
    const PROFILE_STALE_AFTER_MS = 60_000

    let hiddenAt = document.visibilityState === 'hidden' ? Date.now() : 0

    const handleVisibility = async () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now()
        return
      }

      // Visible
      const now = Date.now()
      const hiddenFor = hiddenAt > 0 ? now - hiddenAt : 0
      hiddenAt = 0
      lastVisibleAtRef.current = now

      if (hiddenFor < HIDDEN_GRACE_MS) return

      if (hiddenFor > HARD_RELOAD_AFTER_MS) {
        // Best-effort clean slate. Anything in-flight (forms, optimistic
        // updates) is lost, but the alternative is 60 s of hung spinners.
        window.location.reload()
        return
      }

      // 5 s .. 5 min hidden — try a soft recovery.
      try {
        const sessionResult = await Promise.race([
          supabase.auth.getSession(),
          new Promise((resolve) => setTimeout(() => resolve(null), 8_000)),
        ])
        if (!sessionResult) {
          // getSession() did not resolve within 8 s — auth client is
          // wedged on a dead socket. Reload is the only reliable cure.
          window.location.reload()
          return
        }
        const live = sessionResult?.data?.session ?? null
        if (!live?.user) {
          // Session genuinely gone (signed out in another tab, expired
          // beyond refresh window). Let RequireAuth bounce to /login.
          setSession(null)
          setProfile(null)
          return
        }

        // Session is good. Refresh the profile in the background if it
        // is stale OR if it belongs to a different user (account switch
        // in another tab).
        const stale = now - lastProfileLoadedAtRef.current > PROFILE_STALE_AFTER_MS
        const userChanged = profileRef.current?.user_id !== live.user.id
        if (stale || userChanged) {
          // Fire-and-forget. loadProfile() will surface its own error
          // via profileError without blocking the UI; the cached
          // profile stays visible in the meantime.
          loadProfile(live.user.id).catch(() => {
            // Swallow — error already pushed to profileError state.
          })
        }
      } catch {
        // Any unexpected throw from getSession() means the auth client
        // is in a bad state. Reload is the safe escape.
        window.location.reload()
      }
    }

    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [loadProfile, setProfile])

  const refreshProfile = useCallback(async () => {
    // Prefer the in-scope session over supabase.auth.getSession().
    // getSession() acquires supabase-js's internal Web Lock, which has
    // been observed to stay held after a slow supabase.functions.invoke()
    // call (specifically, request-email-otp's 5+ s cold start) and
    // would otherwise hang every subsequent caller indefinitely. The
    // in-scope session is updated synchronously by the
    // onAuthStateChange listener and is current by the time we need it.
    if (session?.user?.id) {
      return await loadProfile(session.user.id)
    }
    // Fallback for the rare race where refreshProfile is called
    // immediately after signInWithPassword and onAuthStateChange
    // hasn't run setSession yet. A hard 1.5 s cap means this can
    // never reproduce the original "verify succeeds but page never
    // navigates" hang even if the lock is contested.
    const live = await Promise.race([
      supabase.auth.getSession().then((r) => r?.data?.session ?? null),
      new Promise((resolve) => setTimeout(() => resolve(null), 1500)),
    ])
    if (live?.user?.id) {
      setSession(live)
      return await loadProfile(live.user.id)
    }
    return null
  }, [loadProfile, session])

  // Apply a partial patch to the locally-cached profile without making a DB
  // round-trip. Used by the email-OTP verify flow to set mfa_passed_until
  // straight from the server response so RequireAuth sees the fresh value
  // before the immediately-following navigate(), avoiding a brief redirect
  // loop back to /login. Returns the updated profile (or null if there is no
  // profile yet).
  const patchProfile = useCallback((patch) => {
    let next = null
    setProfile((prev) => {
      if (!prev) return prev
      next = { ...prev, ...patch }
      return next
    })
    return next
  }, [setProfile])

  const signOut = useCallback(async () => {
    await supabase.auth.signOut()
    setProfile(null)
    setSession(null)
  }, [setProfile])

  const value = {
    session,
    user: session?.user ?? null,
    profile,
    loading,
    profileError,
    refreshProfile,
    patchProfile,
    signOut,
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
  return ctx
}
