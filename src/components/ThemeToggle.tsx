'use client'

import { useEffect, useState } from 'react'
import { readStorage, writeStorage } from '../lib/safeStorage'

export type ThemeMode = 'system' | 'light' | 'dark'

const STORAGE_KEY = 'lume-theme'

function systemPrefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  } catch {
    return false
  }
}

function applyTheme(mode: ThemeMode) {
  try {
    const root = document.documentElement
    if (mode === 'system') {
      root.removeAttribute('data-theme')
    } else {
      root.setAttribute('data-theme', mode)
    }

    const resolvedDark = mode === 'dark' || (mode === 'system' && systemPrefersDark())
    const color = resolvedDark ? '#0b1617' : '#0f3d3e'
    root.style.colorScheme = resolvedDark ? 'dark' : 'light'

    let meta = document.querySelector('meta[name="theme-color"]')
    if (!meta) {
      meta = document.createElement('meta')
      meta.setAttribute('name', 'theme-color')
      document.head.appendChild(meta)
    }
    meta.setAttribute('content', color)
  } catch {
    // Theme is cosmetic — never crash the app shell.
  }
}

function subscribeMedia(
  media: MediaQueryList,
  onChange: () => void,
): () => void {
  // Safari < 14 used addListener/removeListener instead of addEventListener.
  const modern = media as MediaQueryList & {
    addEventListener?: (
      type: 'change',
      listener: (event: MediaQueryListEvent) => void,
    ) => void
    removeEventListener?: (
      type: 'change',
      listener: (event: MediaQueryListEvent) => void,
    ) => void
    addListener?: (listener: (event: MediaQueryListEvent) => void) => void
    removeListener?: (listener: (event: MediaQueryListEvent) => void) => void
  }

  if (typeof modern.addEventListener === 'function') {
    modern.addEventListener('change', onChange)
    return () => modern.removeEventListener?.('change', onChange)
  }
  if (typeof modern.addListener === 'function') {
    modern.addListener(onChange)
    return () => modern.removeListener?.(onChange)
  }
  return () => undefined
}

export default function ThemeToggle() {
  const [mode, setMode] = useState<ThemeMode>('system')

  useEffect(() => {
    try {
      const saved = readStorage(STORAGE_KEY)
      const initial: ThemeMode =
        saved === 'light' || saved === 'dark' || saved === 'system'
          ? saved
          : 'system'
      setMode(initial)
      applyTheme(initial)

      const media = window.matchMedia('(prefers-color-scheme: dark)')
      const onChange = () => {
        const current = (readStorage(STORAGE_KEY) as ThemeMode | null) ?? 'system'
        if (current === 'system' || !current) applyTheme('system')
      }
      return subscribeMedia(media, onChange)
    } catch {
      return () => undefined
    }
  }, [])

  const choose = (next: ThemeMode) => {
    setMode(next)
    writeStorage(STORAGE_KEY, next)
    applyTheme(next)
  }

  return (
    <div className="theme-toggle" role="group" aria-label="Tema claro ou escuro">
      <button
        type="button"
        aria-pressed={mode === 'system'}
        onClick={() => choose('system')}
        title="Seguir o dispositivo"
      >
        Auto
      </button>
      <button
        type="button"
        aria-pressed={mode === 'light'}
        onClick={() => choose('light')}
        title="Claro"
      >
        Claro
      </button>
      <button
        type="button"
        aria-pressed={mode === 'dark'}
        onClick={() => choose('dark')}
        title="Escuro"
      >
        Escuro
      </button>
    </div>
  )
}
