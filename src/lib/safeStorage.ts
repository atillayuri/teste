/** Safari private / “Block All Cookies” / Lockdown Mode can throw on storage. */

export function readStorage(key: string): string | null {
  try {
    if (typeof window === 'undefined') return null
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

export function writeStorage(key: string, value: string): void {
  try {
    if (typeof window === 'undefined') return
    window.localStorage.setItem(key, value)
  } catch {
    // Ignore quota / security errors.
  }
}

export function readSession(key: string): string | null {
  try {
    if (typeof window === 'undefined' || typeof sessionStorage === 'undefined') {
      return null
    }
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}

export function writeSession(key: string, value: string): void {
  try {
    if (typeof window === 'undefined' || typeof sessionStorage === 'undefined') {
      return
    }
    sessionStorage.setItem(key, value)
  } catch {
    // Ignore.
  }
}
