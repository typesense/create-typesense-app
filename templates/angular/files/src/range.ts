// Generated from scripts/range.ts by npm run generate.
import { renderSlider } from './slider.js'
import { connectNumericMenu, connectRange } from 'instantsearch.js/es/connectors'

// Keep the same controls mounted while search results update, including during keyboard input.
export function numericRange(
  container: HTMLElement,
  option: { field: string; label: string; type: string; stars?: boolean },
) {
  if (option.stars) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'ratingToggle'
    button.setAttribute('aria-label', '4 stars & Up')
    button.textContent = '& Up'
    container.append(button)
    return connectNumericMenu(
      ({ items, refine }) => {
        const [all, rated] = items
        if (!all || !rated) return
        button.setAttribute('aria-pressed', String(rated.isRefined))
        button.onclick = () => refine(rated.isRefined ? all.value : rated.value)
      },
      () => button.remove(),
    )({
      attribute: option.field,
      items: [{ label: 'All' }, { label: '4 stars & Up', start: 4 }],
    })
  }
  container.classList.add('dualRange')
  return connectRange(
    (state) => renderSlider(container, option.label, option.type, state, option.field),
    () => container.replaceChildren(),
  )({ attribute: option.field, precision: option.type === 'float' ? 18 : 0 })
}
