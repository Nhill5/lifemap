/* The app frame every signed-in page renders inside: left nav rail on desktop,
 * bottom tab bar on phones, the shared page header, and the QuickLog sheet.
 * Detail pages skip the header (no entry in TITLES) and use BackBar instead. */
import { useState, type ReactNode } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { Icon } from '@/components/ui/Icon'
import { ScreenWrap } from './ScreenWrap'
import { QuickLog } from '@/components/today/QuickLog'
import { BrandMark } from '@/components/ui/BrandMark'

/* Primary destinations. Desktop shows them in the left rail; phones show
   them in the bottom tab bar (iOS layout). */
interface Dest {
  to: string
  label: string
  icon: string
  match: (path: string) => boolean
}

const DESTS: Dest[] = [
  { to: '/now',      label: 'Today',    icon: 'home',     match: p => p === '/now' },
  { to: '/day',      label: 'Calendar', icon: 'calendar', match: p => p.startsWith('/day') || p.startsWith('/week') },
  { to: '/buckets',  label: 'Goals',    icon: 'drop',     match: p => p.startsWith('/buckets') },
  { to: '/workouts', label: 'Training', icon: 'dumbbell', match: p => p.startsWith('/workout') },
  { to: '/settings', label: 'Settings', icon: 'settings', match: p => p.startsWith('/settings') },
]

/* Pages that get the shared page header. Detail pages (a bucket, a note, a
   workout session) bring their own back bar instead. */
const TITLES: Record<string, string> = {
  '/now': 'Today',
  '/day': 'Calendar',
  '/week': 'Calendar',
  '/buckets': 'Goals',
  '/workouts': 'Training',
  '/settings': 'Settings',
  '/activity': 'Activity',
  '/nutrition': 'Nutrition',
  '/mirror/weekly': 'Weekly mirror',
  '/mirror/evening': 'Evening mirror',
}

/* Routes that read better in a narrower centered column (forms and lists). */
const NARROW_ROUTES = ['/settings', '/mirror', '/onboarding', '/activity']

function todayLabel() {
  return new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
}

interface AppShellProps {
  children: ReactNode
  /** Extra controls for the right side of the page header. */
  actions?: ReactNode
}

export function AppShell({ children, actions }: AppShellProps) {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const title = TITLES[pathname]
  const narrow = NARROW_ROUTES.some(r => pathname.startsWith(r))
  const isCalendar = pathname === '/day' || pathname === '/week'
  const [logOpen, setLogOpen] = useState(false)

  return (
    <div className={`shell ${narrow ? 'narrow' : ''}`}>
      <nav className="navrail" aria-label="Main">
        <button className="logo" aria-label="LifeHub, go to Today" onClick={() => navigate('/now')}>
          <BrandMark size={30} />
        </button>
        {/* The rail shows the first four tabs, then extra destinations the tab bar
            has no room for, with Settings pinned to the bottom. */}
        {DESTS.slice(0, 4).map(d => (
          <NavLink key={d.to} to={d.to} title={d.label} aria-label={d.label} className={d.match(pathname) ? 'on' : ''}>
            <Icon name={d.icon} size={20} stroke={1.75} />
          </NavLink>
        ))}
        <NavLink to="/nutrition" title="Nutrition" aria-label="Nutrition" className={pathname.startsWith('/nutrition') ? 'on' : ''}>
          <Icon name="food" size={20} stroke={1.75} />
        </NavLink>
        <NavLink to="/activity" title="Activity" aria-label="Activity" className={pathname.startsWith('/activity') ? 'on' : ''}>
          <Icon name="history" size={20} stroke={1.75} />
        </NavLink>
        <NavLink to="/mirror/weekly" title="Weekly mirror" aria-label="Weekly mirror" className={pathname.startsWith('/mirror') ? 'on' : ''}>
          <Icon name="moon" size={20} stroke={1.75} />
        </NavLink>
        <span className="spacer" />
        <NavLink to="/settings" title="Settings" aria-label="Settings" className={pathname.startsWith('/settings') ? 'on' : ''}>
          <Icon name="settings" size={20} stroke={1.75} />
        </NavLink>
      </nav>

      <main className="main">
        {title && (
          <header className="page-head">
            <div className="titles">
              {pathname === '/now' && <span className="eyebrow-date">{todayLabel()}</span>}
              <h1>{title}</h1>
            </div>
            <div className="actions">
              {isCalendar && (
                <nav className="seg" aria-label="Calendar view">
                  <NavLink to="/day" className={pathname === '/day' ? 'on' : ''}>Day</NavLink>
                  <NavLink to="/week" className={pathname === '/week' ? 'on' : ''}>Week</NavLink>
                </nav>
              )}
              {pathname === '/now' && (
                <button className="icon-btn icon-btn-accent" aria-label="Log something" title="Log something" onClick={() => setLogOpen(true)}>
                  <Icon name="plus" size={18} stroke={2.2} />
                </button>
              )}
              {pathname === '/now' && (
                <button className="icon-btn" aria-label="Activity" title="Activity" onClick={() => navigate('/activity')}>
                  <Icon name="history" size={18} />
                </button>
              )}
              {pathname === '/now' && (
                <button className="icon-btn" aria-label="Evening mirror" title="Evening mirror" onClick={() => navigate('/mirror/evening')}>
                  <Icon name="moon" size={18} />
                </button>
              )}
              {actions}
            </div>
          </header>
        )}
        <ScreenWrap routeKey={pathname}>{children}</ScreenWrap>
      </main>

      <QuickLog open={logOpen} onClose={() => setLogOpen(false)} />

      <nav className="tabbar" aria-label="Tabs">
        {DESTS.map(d => (
          <NavLink key={d.to} to={d.to} className={d.match(pathname) ? 'on' : ''}>
            <Icon name={d.icon} size={25} stroke={1.7} />
            <span>{d.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  )
}
