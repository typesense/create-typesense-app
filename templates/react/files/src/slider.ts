// Generated from scripts/slider.ts by npm run generate.
import { displayBound, isYear, yearCounts } from './floatStats'

type Bounds = [number | undefined, number | undefined]
export interface SliderState {
  range: { min?: number; max?: number }
  start: Bounds
  refine: (bounds: Bounds) => void
  canRefine: boolean
}

function handle(caption: string) {
  const slider = document.createElement('input')
  slider.type = 'range'
  const value = document.createElement('input')
  value.type = 'number'
  const box = document.createElement('label')
  box.append(caption, value)
  return { slider, value, box }
}

function mount(container: HTMLElement) {
  const left = handle('From')
  const right = handle('To')
  const values = document.createElement('div')
  values.append(left.box, '–', right.box)
  const reset = document.createElement('button')
  reset.type = 'button'
  reset.textContent = 'Reset'
  const track = document.createElement('div')
  track.append(left.slider, right.slider)
  const summary = document.createElement('small')
  container.replaceChildren(values, reset, track, summary)
  return { track, reset, summary, handles: [left, right] as const }
}

const controls = new WeakMap<HTMLElement, ReturnType<typeof mount>>()

export function renderSlider(
  container: HTMLElement,
  label: string,
  type: string,
  state: SliderState,
  field: string,
) {
  const control = controls.get(container) ?? mount(container)
  controls.set(container, control)
  const { handles, track, reset, summary } = control
  const min = displayBound(state.range.min) ?? 0
  const max = displayBound(state.range.max) ?? min
  const limits = [min, max]
  const step = type === 'float' ? 'any' : '1'
  const year = type.startsWith('int') && isYear(field)
  const counts = year ? yearCounts.get(field) : undefined
  const format = (n: number) => (year && n < 0 ? `${-n} BCE` : String(n))
  const selected = state.start.map((v, i) =>
    Number.isFinite(v) ? Number(displayBound(v)) : limits[i],
  )
  // Keep an exact typed year selectable even when it falls in a gap.
  const years = counts
    ? [...new Set([...counts.keys(), ...limits, ...selected])].sort((a, b) => a - b)
    : []
  const discrete = years.length > 1 && years.length < max - min + 1
  const fromTrack = (v: number) => (discrete ? years[v] : v)
  const toTrack = (v: number) => String(discrete ? years.indexOf(v) : v)
  reset.setAttribute('aria-label', `Reset ${label}`)
  reset.disabled = !state.start.some(Number.isFinite)
  reset.onclick = () => state.refine([undefined, undefined])

  function paint() {
    const [low, high] = handles.map(({ slider }) => {
      const span = Number(slider.max) - Number(slider.min)
      return span ? (slider.valueAsNumber - Number(slider.min)) / span : 0
    })
    track.style.setProperty('--low', String(low))
    track.style.setProperty('--high', String(high))
    summary.hidden = !counts?.size
    if (counts?.size) {
      let total = 0
      let matches = 0
      for (const [n, count] of counts) {
        total += count
        if (n >= selected[0] && n <= selected[1]) matches += count
      }
      summary.textContent = `${matches.toLocaleString()} of ${total.toLocaleString()} results`
    }
  }

  handles.forEach(({ slider, value }, i) => {
    const name = (i === 0 ? 'Minimum ' : 'Maximum ') + label
    slider.setAttribute('aria-label', name)
    value.setAttribute('aria-label', `${name} value`)
    value.min = String(min)
    value.max = String(max)
    slider.min = toTrack(min)
    slider.max = toTrack(max)
    slider.step = value.step = step
    slider.disabled = !state.canRefine
    function show(n: number) {
      slider.value = toTrack(n)
      slider.setAttribute('aria-valuetext', format(n))
      if (document.activeElement !== value) {
        value.placeholder = format(n)
        value.value = year && n < 0 ? '' : String(n)
      }
    }
    show(selected[i])
    function update(commit: boolean, exact?: number) {
      let n = exact ?? fromTrack(slider.valueAsNumber)
      if (exact === undefined && step === 'any' && n > min && n < max) {
        const digits = Math.min(100, Math.max(2, 3 - Math.ceil(Math.log10(max - min))))
        n = Number(n.toFixed(digits))
      }
      n =
        i === 0 ? Math.max(min, Math.min(n, selected[1])) : Math.min(max, Math.max(n, selected[0]))
      if (discrete && !years.includes(n))
        years.splice(
          years.findIndex((y) => y > n),
          0,
          n,
        )
      selected[i] = n
      for (const handle of handles) handle.slider.max = toTrack(max)
      handles.forEach((handle, j) => {
        handle.slider.value = toTrack(selected[j])
      })
      show(n)
      paint()
      if (!commit) return
      const bounds: Bounds = [
        Number.isFinite(state.start[0]) ? state.start[0] : undefined,
        Number.isFinite(state.start[1]) ? state.start[1] : undefined,
      ]
      bounds[i] = n === limits[i] ? undefined : n
      state.refine(bounds)
    }
    slider.oninput = () => update(false)
    slider.onchange = () => update(true)
    value.onfocus = () => {
      if (!value.value) {
        value.value = String(selected[i])
        value.select()
      }
    }
    value.onblur = () => show(selected[i])
    value.onkeydown = (event) => {
      if (event.key === 'Enter') value.blur()
    }
    value.onchange = () => {
      const n = value.value ? value.valueAsNumber : limits[i]
      update(true, step === '1' ? Math.round(n) : n)
    }
  })
  paint()
}
