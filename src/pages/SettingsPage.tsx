/* Settings (/settings). A single column of cards: accountability dial, motion,
 * theme (all via SettingsContext), password, Fitbit (useFitbit), connected
 * assistants / agent API keys (useApiKeys), data export and account deletion
 * (useAccountData), and push notification timing (useNotifications plus the
 * profile's notification_windows and quiet_hours columns). */
import { useEffect, useState, type CSSProperties } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AppShell } from '@/components/layout/AppShell'
import { Button } from '@/components/ui/Button'
import { useSettings } from '@/contexts/SettingsContext'
import { useFitbit } from '@/hooks/useFitbit'
import { useNotifications } from '@/hooks/useNotifications'
import { useApiKeys } from '@/hooks/useApiKeys'
import { useAccountData } from '@/hooks/useAccountData'
import { useAuth } from '@/contexts/AuthContext'
import { supabase } from '@/lib/supabase'
import { NOTIFICATION_TYPES, DAILY_BUDGET } from '@/lib/notifications'
import type { AccountabilityDial, NotificationType } from '@/types'

function fmtSleep(min: number): string {
  return `${Math.floor(min / 60)}h ${min % 60}m`
}

const cardStyle: CSSProperties = {
  background: 'var(--surface)', border: '1px solid var(--line)',
  borderRadius: 14, padding: '20px 22px', marginBottom: 16,
}
const labelStyle: CSSProperties = {
  fontSize: 17, letterSpacing: 0,
  color: 'var(--text)', fontWeight: 600, marginBottom: 12,
}

export function SettingsPage() {
  const { settings, setSetting } = useSettings()
  const fitbit = useFitbit()
  const [params, setParams] = useSearchParams()

  // Returning from the Fitbit OAuth callback (?fitbit=connected|error)
  useEffect(() => {
    const f = params.get('fitbit')
    if (f === 'connected') { fitbit.refetch() }
    if (f) { params.delete('fitbit'); setParams(params, { replace: true }) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const metricRows: { key: keyof typeof fitbit.metrics; label: string; fmt: (v: number) => string }[] = [
    { key: 'steps', label: 'Steps', fmt: v => v.toLocaleString() },
    { key: 'resting_hr', label: 'Resting HR', fmt: v => `${v} bpm` },
    { key: 'sleep', label: 'Sleep', fmt: fmtSleep },
    { key: 'active_minutes', label: 'Active', fmt: v => `${v} min` },
  ]

  // Account / password
  const { user, setPassword } = useAuth()
  const [pwd, setPwd] = useState('')
  const [pwdBusy, setPwdBusy] = useState(false)
  const [pwdMsg, setPwdMsg] = useState<string | null>(null)
  const [pwdErr, setPwdErr] = useState<string | null>(null)

  async function savePassword() {
    if (pwd.length < 6) { setPwdErr('At least 6 characters'); return }
    setPwdBusy(true); setPwdErr(null); setPwdMsg(null)
    try {
      await setPassword(pwd)
      setPwd('')
      setPwdMsg('Password saved. You can sign in with email + password next time.')
    } catch (e) {
      setPwdErr(e instanceof Error ? e.message : 'Could not set password')
    } finally { setPwdBusy(false) }
  }

  // Notifications. The time fields start at these defaults and are replaced by
  // whatever the profile row holds once it loads.
  const notif = useNotifications()
  const [morning, setMorning] = useState('07:30')
  const [evening, setEvening] = useState('21:00')
  const [quietStart, setQuietStart] = useState('22:00')
  const [quietEnd, setQuietEnd] = useState('07:00')
  const [savedPrefs, setSavedPrefs] = useState(false)

  useEffect(() => {
    if (!user) return
    supabase.from('profiles').select('notification_windows, quiet_hours').eq('id', user.id).maybeSingle()
      .then(({ data }) => {
        const nw = (data?.notification_windows ?? null) as { morning_kickoff?: string; evening_mirror?: string } | null
        const qh = (data?.quiet_hours ?? null) as { start?: string; end?: string } | null
        if (nw?.morning_kickoff) setMorning(nw.morning_kickoff)
        if (nw?.evening_mirror) setEvening(nw.evening_mirror)
        if (qh?.start) setQuietStart(qh.start)
        if (qh?.end) setQuietEnd(qh.end)
      })
  }, [user])

  async function savePrefs() {
    if (!user) return
    await supabase.from('profiles').update({
      notification_windows: { morning_kickoff: morning, evening_mirror: evening },
      quiet_hours: { start: quietStart, end: quietEnd },
    }).eq('id', user.id)
    setSavedPrefs(true)
    setTimeout(() => setSavedPrefs(false), 2000)
  }

  const timeInput: CSSProperties = {
    background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: 'var(--r-sm)',
    padding: '7px 10px', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit',
    outline: 'none',
  }

  return (
    <AppShell>
      <div style={{ maxWidth: 640 }}>
        {/* Accountability dial */}
        <div style={cardStyle}>
          <div style={labelStyle}>
            Accountability dial
          </div>
          <p style={{ fontSize: 13.5, color: 'var(--text-dim)', marginBottom: 16, lineHeight: 1.5 }}>
            Controls how hard the mirror pushes when you're on-track and drifting.
            Slip &amp; recovery moments stay warm no matter what.
          </p>
          <div className="seg-pills">
            {(['gentle', 'balanced', 'drill'] as AccountabilityDial[]).map(opt => (
              <div
                key={opt}
                className={`seg-pill ${settings.dial === opt ? 'on' : ''}`}
                data-v={opt}
                onClick={() => setSetting('dial', opt)}
                style={settings.dial === opt ? { background: 'var(--text)', color: 'var(--bg)', borderColor: 'var(--text)' } : {}}
              >
                {opt.charAt(0).toUpperCase() + opt.slice(1)}
              </div>
            ))}
          </div>
        </div>

        {/* Motion */}
        <div style={cardStyle}>
          <div style={labelStyle}>
            Motion
          </div>
          <div className="seg-pills">
            {(['off', 'calm', 'full'] as const).map(opt => (
              <div
                key={opt}
                className={`seg-pill ${settings.motion === opt ? 'on' : ''}`}
                data-v={opt}
                onClick={() => setSetting('motion', opt)}
                style={settings.motion === opt ? { background: 'var(--text)', color: 'var(--bg)', borderColor: 'var(--text)' } : {}}
              >
                {opt.charAt(0).toUpperCase() + opt.slice(1)}
              </div>
            ))}
          </div>
        </div>

        {/* Appearance: theme */}
        <div style={cardStyle}>
          <div style={labelStyle}>Theme</div>
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="sr-only">Theme</legend>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
              {([['light', 'Light'], ['dark', 'Dark'], ['system', 'Match system']] as const).map(([v, label]) => {
                const on = settings.theme === v
                return (
                  <label
                    key={v}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 10, minHeight: 48, padding: '0 14px',
                      borderRadius: 'var(--r-md)', cursor: 'pointer', fontSize: 14, fontWeight: 500,
                      border: on ? '2px solid var(--text)' : '1px solid var(--line-strong)',
                      margin: on ? 0 : 1,
                    }}
                  >
                    <input
                      type="radio" name="theme" value={v} checked={on}
                      onChange={() => setSetting('theme', v)}
                      style={{ width: 18, height: 18, margin: 0, accentColor: 'var(--text)' }}
                    />
                    {label}
                  </label>
                )
              })}
            </div>
          </fieldset>
        </div>

        {/* Account — set a password */}
        <div style={cardStyle}>
          <div style={labelStyle}>Account</div>
          <p style={{ fontSize: 13.5, color: 'var(--text-dim)', marginBottom: 14, lineHeight: 1.5 }}>
            {user?.email && <>Signed in as <strong>{user.email}</strong>. </>}
            Set a password to sign in instantly next time — no magic-link email.
          </p>
          {pwdErr && <p style={{ fontSize: 13, color: 'var(--warm)', marginBottom: 10 }}>{pwdErr}</p>}
          {pwdMsg && <p style={{ fontSize: 13, color: 'var(--fitness)', marginBottom: 10 }}>{pwdMsg}</p>}
          <div style={{ display: 'flex', gap: 8, maxWidth: 360 }}>
            <input
              type="password" value={pwd} onChange={e => setPwd(e.target.value)}
              placeholder="New password (min 6)" minLength={6} autoComplete="new-password"
              style={{ flex: 1, background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: 'var(--r-sm)', padding: '9px 12px', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
              onKeyDown={e => e.key === 'Enter' && savePassword()}
            />
            <Button variant="primary" onClick={savePassword} disabled={pwd.length < 6 || pwdBusy}>
              {pwdBusy ? 'Saving…' : 'Set password'}
            </Button>
          </div>
        </div>

        {/* Fitbit */}
        <div style={cardStyle}>
          <div style={labelStyle}>Fitbit</div>
          <p style={{ fontSize: 13.5, color: 'var(--text-dim)', marginBottom: 16, lineHeight: 1.5 }}>
            Auto-flows steps, sleep, resting HR, and active minutes. Weight feeds your
            fitness chief-goal needle. Tokens are stored encrypted, server-side only.
          </p>

          {fitbit.error && (
            <p style={{ fontSize: 13, color: 'var(--warm)', marginBottom: 12 }}>{fitbit.error}</p>
          )}

          {!fitbit.connected ? (
            <Button variant="primary" onClick={fitbit.connect}>Connect Fitbit</Button>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 14, color: 'var(--fitness)', fontWeight: 600 }}>✓ Connected</span>
                {fitbit.connection?.last_sync_at && (
                  <span style={{ fontSize: 12, color: 'var(--text-faint)' }}>
                    last synced {new Date(fitbit.connection.last_sync_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                  </span>
                )}
              </div>

              <div className="rail" style={{ marginBottom: 16 }}>
                {metricRows.map(m => (
                  <div key={m.key} className="meter" style={{ minWidth: 120 }}>
                    <div className="info">
                      <span className="v">{fitbit.metrics[m.key] != null ? m.fmt(fitbit.metrics[m.key]!) : '—'}</span>
                      <span className="k">{m.label}</span>
                    </div>
                  </div>
                ))}
              </div>

              <Button onClick={fitbit.sync} disabled={fitbit.syncing}>
                {fitbit.syncing ? 'Syncing…' : 'Sync now'}
              </Button>
            </>
          )}
        </div>

        <ConnectedAssistants />

        {/* Export everything / delete everything (§22b) */}
        <YourData />
        <Link to="/activity" style={{ ...cardStyle, display: 'flex', alignItems: 'center', justifyContent: 'space-between', color: 'var(--text)', textDecoration: 'none', minHeight: 44 }}>
          <span style={labelStyle as CSSProperties}>Assistant activity</span>
          <span style={{ color: 'var(--text-dim)', fontSize: 14 }}>Open ›</span>
        </Link>

        {/* Notifications */}
        <div style={cardStyle}>
          <div style={labelStyle}>Notifications</div>
          <p style={{ fontSize: 13.5, color: 'var(--text-dim)', marginBottom: 16, lineHeight: 1.5 }}>
            At most {DAILY_BUDGET} a day — the app rations itself so it can't nag.
            Install to your Home Screen for push on iOS.
          </p>

          {notif.error && <p style={{ fontSize: 13, color: 'var(--warm)', marginBottom: 12 }}>{notif.error}</p>}

          {!notif.supported ? (
            <p style={{ fontSize: 13, color: 'var(--text-faint)', marginBottom: 16 }}>
              This browser doesn't support web push.
            </p>
          ) : notif.subscribed ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 18, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 14, color: 'var(--fitness)', fontWeight: 600 }}>✓ Push enabled</span>
              <Button onClick={notif.disable} disabled={notif.busy}>Turn off</Button>
            </div>
          ) : (
            <div style={{ marginBottom: 18 }}>
              <Button variant="primary" onClick={notif.enable} disabled={notif.busy}>
                {notif.busy ? 'Enabling…' : 'Enable notifications'}
              </Button>
            </div>
          )}

          {/* Timing windows */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 14 }}>
            <label style={{ fontSize: 13, color: 'var(--text-dim)' }}>
              Morning kickoff
              <input type="time" value={morning} onChange={e => setMorning(e.target.value)} style={{ ...timeInput, display: 'block', marginTop: 5, width: '100%', boxSizing: 'border-box' }} />
            </label>
            <label style={{ fontSize: 13, color: 'var(--text-dim)' }}>
              Evening mirror
              <input type="time" value={evening} onChange={e => setEvening(e.target.value)} style={{ ...timeInput, display: 'block', marginTop: 5, width: '100%', boxSizing: 'border-box' }} />
            </label>
            <label style={{ fontSize: 13, color: 'var(--text-dim)' }}>
              Quiet hours start
              <input type="time" value={quietStart} onChange={e => setQuietStart(e.target.value)} style={{ ...timeInput, display: 'block', marginTop: 5, width: '100%', boxSizing: 'border-box' }} />
            </label>
            <label style={{ fontSize: 13, color: 'var(--text-dim)' }}>
              Quiet hours end
              <input type="time" value={quietEnd} onChange={e => setQuietEnd(e.target.value)} style={{ ...timeInput, display: 'block', marginTop: 5, width: '100%', boxSizing: 'border-box' }} />
            </label>
          </div>
          <Button onClick={savePrefs}>{savedPrefs ? 'Saved ✓' : 'Save timing'}</Button>

          {/* What it spends the budget on */}
          <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {(Object.keys(NOTIFICATION_TYPES) as NotificationType[]).map(t => (
              <div key={t} style={{ fontSize: 12.5, color: 'var(--text-faint)' }}>
                <span style={{ color: 'var(--text-dim)', fontWeight: 600 }}>{NOTIFICATION_TYPES[t].label}</span>
                {' · '}<span>{NOTIFICATION_TYPES[t].tone}</span>
                {' — '}{NOTIFICATION_TYPES[t].desc}
              </div>
            ))}
          </div>
        </div>
      </div>
    </AppShell>
  )
}

/* ------------------------------------------------------------------ */
/*  Connected assistants — agent API keys (Muse, Claude, …).            */
/*  The plaintext key lives only in this component's state, only until */
/*  "Done"; after that the UI knows the prefix and nothing more.        */
/* ------------------------------------------------------------------ */

// Formatting helpers for the key list ("last used 3h ago", "Revoked Jun 4")
function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/**
 * Your data: export it all as JSON, or delete the account. Deleting asks you
 * to type DELETE first, because there is no undo.
 */
function YourData() {
  const data = useAccountData()
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState('')

  return (
    <div style={cardStyle}>
      <div style={labelStyle}>Your data</div>
      <p style={{ fontSize: 13.5, color: 'var(--text-dim)', marginBottom: 14, lineHeight: 1.5 }}>
        It's yours. Never sold, never used to train AI. Take a full copy any time, or delete it for good.
      </p>
      {data.error && <p style={{ fontSize: 13, color: 'var(--warm)', marginBottom: 10 }}>{data.error}</p>}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button onClick={data.exportAll} disabled={data.exporting}>
          {data.exporting ? 'Preparing…' : 'Export my data (JSON)'}
        </Button>
        {!confirming && (
          <Button onClick={() => setConfirming(true)} style={{ color: 'var(--warm)' }}>
            Delete my account
          </Button>
        )}
      </div>

      {confirming && (
        <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--line)' }}>
          <p style={{ fontSize: 13.5, lineHeight: 1.5, marginBottom: 10 }}>
            This deletes your account and everything in it: buckets, goals, days, workouts, journal.
            There's no undo. Export first if you want a copy. Type <strong>DELETE</strong> to confirm.
          </p>
          <div style={{ display: 'flex', gap: 8, maxWidth: 360 }}>
            <input
              value={typed} onChange={e => setTyped(e.target.value)} placeholder="DELETE"
              aria-label="Type DELETE to confirm"
              style={{ flex: 1, background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: 'var(--r-sm)', padding: '9px 12px', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
            />
            <Button
              onClick={data.deleteAccount}
              disabled={typed !== 'DELETE' || data.deleting}
              style={{ color: 'var(--warm)', borderColor: 'var(--warm)' }}
            >
              {data.deleting ? 'Deleting…' : 'Delete forever'}
            </Button>
          </div>
          <button
            onClick={() => { setConfirming(false); setTyped('') }}
            style={{ background: 'none', border: 'none', color: 'var(--text-faint)', fontSize: 13, marginTop: 10, cursor: 'pointer', padding: 0, fontFamily: 'inherit' }}
          >
            Keep my account
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * Create and revoke agent API keys (lm_live_…) for the agent API. Keys are
 * read-only unless "Allow changes" adds the write scope. Revoke takes two taps.
 */
function ConnectedAssistants() {
  const api = useApiKeys()
  const [name, setName] = useState('Muse')
  const [allowWrite, setAllowWrite] = useState(false)
  const [fresh, setFresh] = useState<string | null>(null)   // plaintext, shown once
  const [copied, setCopied] = useState(false)
  const [armed, setArmed] = useState<string | null>(null)   // key id awaiting 2nd tap

  // Second tap must come within 3s, or Revoke un-arms itself.
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(null), 3000)
    return () => clearTimeout(t)
  }, [armed])

  async function create() {
    const key = await api.create(name, allowWrite)
    if (key) { setFresh(key); setCopied(false) }
  }

  async function copy() {
    if (!fresh) return
    try {
      await navigator.clipboard.writeText(fresh)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      /* clipboard blocked — the key is still selectable in the box */
    }
  }

  async function revoke(id: string) {
    if (armed !== id) { setArmed(id); return }
    setArmed(null)
    await api.revoke(id)
  }

  const inputStyle: CSSProperties = {
    flex: 1, background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: 'var(--r-sm)',
    padding: '9px 12px', color: 'var(--text)', fontSize: 14, fontFamily: 'inherit', outline: 'none',
    boxSizing: 'border-box', minWidth: 0,
  }
  const pillOn: CSSProperties = { background: 'var(--text)', color: 'var(--bg)', borderColor: 'var(--text)' }

  return (
    <div style={cardStyle}>
      <div style={labelStyle}>Connected assistants</div>
      <p style={{ fontSize: 13.5, color: 'var(--text-dim)', marginBottom: 16, lineHeight: 1.5 }}>
        Let an assistant like Muse read your day — and, if you allow it, make changes.
        Each key works until you revoke it.
      </p>

      {api.error && <p style={{ fontSize: 13, color: 'var(--warm)', marginBottom: 12 }}>{api.error}</p>}

      {fresh ? (
        /* The one and only time the plaintext is on screen */
        <div style={{ marginBottom: 18 }}>
          <div
            style={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5,
              background: 'var(--bg)', border: '1px solid var(--line-strong)', borderRadius: 'var(--r-sm)',
              padding: '10px 12px', wordBreak: 'break-all', userSelect: 'all', marginBottom: 10,
            }}
          >
            {fresh}
          </div>
          <p style={{ fontSize: 13, color: 'var(--warm)', marginBottom: 12 }}>
            Copy it now — you won't see it again.
          </p>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button variant="primary" onClick={copy}>{copied ? 'Copied ✓' : 'Copy key'}</Button>
            <Button onClick={() => { setFresh(null); setCopied(false) }}>Done</Button>
          </div>
        </div>
      ) : (
        <div style={{ marginBottom: 18 }}>
          <div style={{ display: 'flex', gap: 8, maxWidth: 420, marginBottom: 12 }}>
            <input
              value={name} onChange={e => setName(e.target.value)} maxLength={60}
              placeholder="Assistant name" style={inputStyle}
              onKeyDown={e => e.key === 'Enter' && name.trim() && !api.busy && create()}
            />
            <Button variant="primary" onClick={create} disabled={!name.trim() || api.busy}>
              {api.busy ? 'Creating…' : 'Create key'}
            </Button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>Allow changes</span>
            <div className="seg-pills">
              {([false, true] as const).map(v => (
                <div
                  key={String(v)}
                  className={`seg-pill ${allowWrite === v ? 'on' : ''}`}
                  onClick={() => setAllowWrite(v)}
                  style={allowWrite === v ? pillOn : {}}
                >
                  {v ? 'On' : 'Off'}
                </div>
              ))}
            </div>
            <span style={{ fontSize: 12, color: 'var(--text-faint)' }}>
              {allowWrite ? 'It can move blocks, finish tasks, log workouts.' : 'Read-only: it can look, not touch.'}
            </span>
          </div>
        </div>
      )}

      {api.keys.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {api.keys.map(k => {
            const revoked = !!k.revoked_at
            return (
              <div
                key={k.id}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
                  padding: '10px 12px', border: '1px solid var(--line)', borderRadius: 'var(--r-sm)',
                  opacity: revoked ? 0.45 : 1,
                }}
              >
                <div style={{ flex: 1, minWidth: 160 }}>
                  <div><span className="agent-tag" style={{ fontSize: 13 }}>{k.name}</span></div>
                  <div style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 2 }}>
                    <span style={{ fontFamily: 'var(--font-mono)' }}>{k.prefix}…</span>
                    {' · '}{k.scopes.includes('write') ? 'Read + changes' : 'Read'}
                    {' · '}{revoked
                      ? `Revoked ${shortDate(k.revoked_at!)}`
                      : k.last_used_at ? `last used ${timeAgo(k.last_used_at)}` : 'never used'}
                  </div>
                </div>
                {!revoked && (
                  <Button size="sm" onClick={() => revoke(k.id)} disabled={api.busy}>
                    {armed === k.id ? 'Tap again to revoke' : 'Revoke'}
                  </Button>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */

