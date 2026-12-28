// Generated from scripts/theme.ts by npm run generate.
const storageKey = 'typesense-search-theme'
const icons = {
  light:
    'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z',
  dark: 'M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10Z',
  system: 'M4 4h16a2 2 0 0 1 2 2v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a2 2 0 0 1 2-2ZM12 17v4m-4 0h8',
}

// Native radios provide arrow-key navigation and announce the selected mode.
export function mountTheme(container: HTMLElement) {
  const root = document.documentElement
  const system = window.matchMedia('(prefers-color-scheme: dark)')
  const picker = document.createElement('span')
  picker.setAttribute('data-theme-picker', '')
  picker.setAttribute('role', 'radiogroup')
  picker.setAttribute('aria-label', 'Theme')
  let preference = 'system'

  function apply() {
    const theme = preference === 'system' ? (system.matches ? 'dark' : 'light') : preference
    root.setAttribute('data-ts-theme', theme)
  }

  const inputs = Object.entries(icons).map(([mode, path]) => {
    const label = document.createElement('label')
    label.title = mode.charAt(0).toUpperCase() + mode.slice(1)
    const input = document.createElement('input')
    input.type = 'radio'
    input.name = storageKey
    input.value = mode
    input.setAttribute('aria-label', label.title)
    input.onchange = () => {
      preference = mode
      apply()
      try {
        localStorage.setItem(storageKey, mode)
      } catch {
        // The picker still works when storage is disabled.
      }
    }
    const ns = 'http://www.w3.org/2000/svg'
    const icon = document.createElementNS(ns, 'svg')
    icon.setAttribute('viewBox', '0 0 24 24')
    icon.setAttribute('aria-hidden', 'true')
    const stroke = document.createElementNS(ns, 'path')
    stroke.setAttribute('d', path)
    icon.append(stroke)
    label.append(input, icon)
    picker.append(label)
    return input
  })

  function restore() {
    let saved: string | null = null
    try {
      saved = localStorage.getItem(storageKey)
    } catch {
      // Fall back to system preferences.
    }
    preference = saved === 'light' || saved === 'dark' ? saved : 'system'
    for (const input of inputs) input.checked = input.value === preference
    apply()
  }

  container.append(picker)
  restore()
  system.addEventListener('change', apply)
  window.addEventListener('storage', restore)
  return () => {
    system.removeEventListener('change', apply)
    window.removeEventListener('storage', restore)
    picker.remove()
    root.removeAttribute('data-ts-theme')
  }
}
