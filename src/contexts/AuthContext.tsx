/* Auth state for the whole app: the Supabase session, the user's `profiles`
 * row, and the sign-in / sign-up / reset actions LoginPage and SettingsPage
 * call. Hooks read `user.id` from useAuth() to scope queries. The profile
 * load is tracked per user so "signed in, profile not loaded yet" is never
 * mistaken for a brand-new account (ProtectedRoute relies on this). */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Session, User } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'
import type { Profile } from '@/types'

interface AuthContextValue {
  session: Session | null
  user: User | null
  loading: boolean
  profile: Profile | null
  profileLoading: boolean
  /** the profile couldn't be loaded (network or server), as opposed to not existing */
  profileError: boolean
  refreshProfile: () => Promise<void>
  signInWithOtp: (email: string) => Promise<void>
  signInWithPassword: (email: string, password: string) => Promise<void>
  signUpWithPassword: (email: string, password: string) => Promise<{ needsConfirm: boolean }>
  setPassword: (password: string) => Promise<void>
  resetPassword: (email: string) => Promise<void>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [profileLoading, setProfileLoading] = useState(true)
  const [profileError, setProfileError] = useState(false)
  // Whose profile is loaded (or loading). On sign-in this changes from null to
  // the user, and until their profile arrives the app must wait: treating
  // "signed in, no profile yet" as a new user sent people back to bucket setup.
  const profileFor = useRef<string | null>(null)

  async function fetchProfile(userId: string) {
    if (profileFor.current !== userId) {
      profileFor.current = userId
      setProfile(null)
      setProfileLoading(true)
    }
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle()
    if (profileFor.current !== userId) return   // signed out or switched meanwhile
    const p = data ? (data as unknown as Profile) : null
    // Keep a profile we already have if a background refresh fails.
    if (p || !error) setProfile(p)
    setProfileError(!!error && !p)
    setProfileLoading(false)
    if (p) void syncTimezone(p)
  }

  /* The app reads "today" from this device's clock, but anything server-side
     (push timing, the agent API) only knows profiles.timezone — which nothing
     wrote, so it sat at 'UTC'. Keep it in step with the device, quietly. */
  async function syncTimezone(p: Profile) {
    let tz: string | undefined
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return }
    if (!tz || tz === p.timezone) return
    const { error } = await supabase
      .from('profiles')
      .update({ timezone: tz, updated_at: new Date().toISOString() })
      .eq('id', p.id)
    if (!error) setProfile(prev => (prev && prev.id === p.id ? { ...prev, timezone: tz! } : prev))
  }

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setLoading(false)
      if (data.session?.user) {
        void fetchProfile(data.session.user.id)
      } else {
        setProfileLoading(false)
      }
    })

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession)
      if (newSession?.user) {
        void fetchProfile(newSession.user.id)
      } else {
        profileFor.current = null
        setProfile(null)
        setProfileError(false)
        setProfileLoading(false)
      }
    })

    return () => subscription.unsubscribe()
  }, [])

  async function refreshProfile() {
    if (session?.user) await fetchProfile(session.user.id)
  }

  const signInWithOtp = async (email: string) => {
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: `${window.location.origin}/now` },
    })
    if (error) throw error
  }

  const signInWithPassword = async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) throw error
  }

  const signUpWithPassword = async (email: string, password: string) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: `${window.location.origin}/now` },
    })
    if (error) throw error
    // No session means the project requires email confirmation first.
    return { needsConfirm: !data.session }
  }

  // For an existing magic-link account to add a password while logged in.
  const setPassword = async (password: string) => {
    const { error } = await supabase.auth.updateUser({ password })
    if (error) throw error
  }

  const resetPassword = async (email: string) => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/now`,
    })
    if (error) throw error
  }

  const signOut = async () => {
    await supabase.auth.signOut()
  }

  return (
    <AuthContext.Provider value={{
      session, user: session?.user ?? null, loading,
      profile, profileLoading, profileError, refreshProfile,
      signInWithOtp, signInWithPassword, signUpWithPassword, setPassword, resetPassword, signOut,
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
