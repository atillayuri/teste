'use client'

import { useEffect, useState } from 'react'

export type ThemeMode = 'system' | 'light' | 'dark'

const STORAGE_KEY = 'lume-theme'

function systemPrefersDark(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

function applyTheme(mode: ThemeMode) {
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
}

export default function ThemeToggle() {
  const [mode, setMode] = useState<ThemeMode>('system')

  useEffect(() => {
    const saved = window.localStorage.getItem(STORAGE_KEY)
    const initial: ThemeMode =
      saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'system'
    setMode(initial)
    applyTheme(initial)

    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => {
      const current = (window.localStorage.getItem(STORAGE_KEY) as ThemeMode | null) ?? 'system'
      if (current === 'system' || !current) applyTheme('system')
    }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  const choose = (next: ThemeMode) => {
    setMode(next)
    window.localStorage.setItem(STORAGE_KEY, next)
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
