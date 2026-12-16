/* Device-local display preferences (motion, atmosphere, breathing, theme,
 * dial), kept in localStorage under `lm.settings` rather than the database so
 * they apply before sign-in and differ per device. The provider applies them
 * as CSS variables, body classes and <html data-theme>. Edited on /settings. */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { AppSettings } from '@/types'

const STORAGE_KEY = 'lm.settings'

const DEFAULTS: AppSettings = {
  dial: 'balanced',
  motion: 'full',
  atmos: true,
  breathe: true,
  theme: 'dark',
}

function load(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) }
  } catch {
    /* ignore */
  }
  return DEFAULTS
}

interface SettingsContextValue {
  settings: AppSettings
  setSetting: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void
}

const SettingsContext = createContext<SettingsContextValue | null>(null)

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<AppSettings>(load)

  const setSetting = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    setSettings(prev => {
      const next = { ...prev, [key]: value }
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)) } catch { /* ignore */ }
      return next
    })
  }

  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--motion', settings.motion === 'calm' ? '0.7' : settings.motion === 'off' ? '0' : '1')
    document.body.classList.toggle('no-motion', settings.motion === 'off')
    document.body.classList.toggle('no-atmos', !settings.atmos)
    document.body.classList.toggle('no-breathe', !settings.breathe)
  }, [settings.motion, settings.atmos, settings.breathe])

  // Theme: write data-theme on <html>. "system" follows the OS and keeps
  // following it while the app is open.
  useEffect(() => {
    const root = document.documentElement
    const mq = window.matchMedia('(prefers-color-scheme: light)')
    const apply = () => {
      const light = settings.theme === 'light' || (settings.theme === 'system' && mq.matches)
      root.dataset.theme = light ? 'light' : 'dark'
    }
    apply()
    if (settings.theme !== 'system') return
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [settings.theme])

  return (
    <SettingsContext.Provider value={{ settings, setSetting }}>
      {children}
    </SettingsContext.Provider>
  )
}

export function useSettings() {
  const ctx = useContext(SettingsContext)
  if (!ctx) throw new Error('useSettings must be inside SettingsProvider')
  return ctx
}
