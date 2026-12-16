/* App root: the router plus the global providers.
 * Every route except /login sits behind ProtectedRoute (which also sends
 * new users to /onboarding); / and unknown paths land on /now. Provider order
 * matters: everything below Auth can call useAuth(), and Celebration wraps
 * Unlocks so earning a feature can fire a bloom. FocusTimer and ReloadPrompt float
 * above every screen. */
import { createBrowserRouter, RouterProvider, Navigate } from 'react-router-dom'
import { AuthProvider } from '@/contexts/AuthContext'
import { SettingsProvider } from '@/contexts/SettingsContext'
import { CelebrationProvider } from '@/contexts/CelebrationContext'
import { UnlocksProvider } from '@/contexts/UnlocksContext'
import { ProtectedRoute } from '@/components/layout/ProtectedRoute'
import { ReloadPrompt } from '@/components/ui/ReloadPrompt'
import { FocusTimer } from '@/components/ui/FocusTimer'

import { LoginPage }         from '@/pages/LoginPage'
import { OnboardingPage }    from '@/pages/OnboardingPage'
import { NowPage }           from '@/pages/NowPage'
import { DayPage }           from '@/pages/DayPage'
import { WeekPage }          from '@/pages/WeekPage'
import { BucketsPage }       from '@/pages/BucketsPage'
import { BucketDetailPage }  from '@/pages/BucketDetailPage'
import { BucketNotesPage, NoteEditorPage } from '@/pages/BucketNotesPage'
import { EveningMirrorPage } from '@/pages/EveningMirrorPage'
import { WeeklyMirrorPage }  from '@/pages/WeeklyMirrorPage'
import { WorkoutPage }       from '@/pages/WorkoutPage'
import { WorkoutBookPage }   from '@/pages/WorkoutBookPage'
import { SettingsPage }      from '@/pages/SettingsPage'
import { ActivityPage }      from '@/pages/ActivityPage'
import { NutritionPage }     from '@/pages/NutritionPage'

const router = createBrowserRouter([
  /* Public */
  { path: '/login',     element: <LoginPage /> },

  /* Protected */
  {
    path: '/onboarding',
    element: <ProtectedRoute><OnboardingPage /></ProtectedRoute>,
  },
  {
    path: '/now',
    element: <ProtectedRoute><NowPage /></ProtectedRoute>,
  },
  {
    path: '/day',
    element: <ProtectedRoute><DayPage /></ProtectedRoute>,
  },
  {
    path: '/week',
    element: <ProtectedRoute><WeekPage /></ProtectedRoute>,
  },
  {
    path: '/buckets',
    element: <ProtectedRoute><BucketsPage /></ProtectedRoute>,
  },
  {
    path: '/buckets/:id',
    element: <ProtectedRoute><BucketDetailPage /></ProtectedRoute>,
  },
  {
    path: '/buckets/:id/notes',
    element: <ProtectedRoute><BucketNotesPage /></ProtectedRoute>,
  },
  {
    path: '/buckets/:id/notes/:noteId',
    element: <ProtectedRoute><NoteEditorPage /></ProtectedRoute>,
  },
  {
    path: '/mirror/evening',
    element: <ProtectedRoute><EveningMirrorPage /></ProtectedRoute>,
  },
  {
    path: '/mirror/weekly',
    element: <ProtectedRoute><WeeklyMirrorPage /></ProtectedRoute>,
  },
  {
    path: '/workouts',
    element: <ProtectedRoute><WorkoutBookPage /></ProtectedRoute>,
  },
  {
    path: '/workout',
    element: <ProtectedRoute><WorkoutPage /></ProtectedRoute>,
  },
  {
    path: '/workout/session/:sessionId',
    element: <ProtectedRoute><WorkoutPage /></ProtectedRoute>,
  },
  {
    path: '/workout/:blockId',
    element: <ProtectedRoute><WorkoutPage /></ProtectedRoute>,
  },
  {
    path: '/nutrition',
    element: <ProtectedRoute><NutritionPage /></ProtectedRoute>,
  },
  {
    path: '/activity',
    element: <ProtectedRoute><ActivityPage /></ProtectedRoute>,
  },
  {
    path: '/settings',
    element: <ProtectedRoute><SettingsPage /></ProtectedRoute>,
  },

  /* Root: redirect to /now */
  {
    path: '/',
    element: <Navigate to="/now" replace />,
  },

  /* Catch-all */
  {
    path: '*',
    element: <Navigate to="/now" replace />,
  },
])

export function App() {
  return (
    <AuthProvider>
      <SettingsProvider>
        <CelebrationProvider>
          {/* Unlocks sit inside Celebration so earning one can fire a LEVEL-UP bloom */}
          <UnlocksProvider>
            <RouterProvider router={router} />
            <ReloadPrompt />
            <FocusTimer />
          </UnlocksProvider>
        </CelebrationProvider>
      </SettingsProvider>
    </AuthProvider>
  )
}
