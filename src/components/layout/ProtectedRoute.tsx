/* Route guard used by App.tsx around every route except /login. Waits for the
 * session and profile from AuthContext, sends signed-out users to /login, and
 * routes anyone who hasn't finished onboarding to /onboarding (and back out
 * once they have). */
import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'

interface ProtectedRouteProps { children: ReactNode }

export function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { session, loading, profile, profileLoading, profileError, refreshProfile } = useAuth()
  const { pathname } = useLocation()

  // Render nothing while auth or the profile is still loading, so the
  // onboarding redirect below never fires on a half-loaded profile.
  if (loading) return null
  if (!session) return <Navigate to="/login" replace />
  if (profileLoading) return null

  // Couldn't reach the server: say so and offer a retry. Never treat this as a
  // new account, or the user lands in bucket setup again.
  if (!profile && profileError) {
    return (
      <div style={{ minHeight: '60vh', display: 'grid', placeItems: 'center', padding: 24 }}>
        <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center' }}>
          <p style={{ color: 'var(--text-dim)' }}>Couldn’t load your account just now.</p>
          <button className="btn-ghost" onClick={() => void refreshProfile()}>Try again</button>
        </div>
      </div>
    )
  }

  const onboarded = profile?.onboarding_state === 'complete'
  if (!onboarded && pathname !== '/onboarding') return <Navigate to="/onboarding" replace />
  if (onboarded && pathname === '/onboarding') return <Navigate to="/now" replace />
  return <>{children}</>
}
