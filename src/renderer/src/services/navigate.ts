import { centerDelta, type ViewPosition } from './navigation-math'

/**
 * Acciones de navegación sobre el DOM del visor. Desplazan SOLO el contenedor
 * indicado: `scrollIntoView` también desplaza los contenedores padres (aunque
 * tengan `overflow: hidden`) y movía la interfaz completa.
 */

/** Margen por encima de la página al saltar a ella (px): deja ver su borde. */
export const PAGE_SCROLL_MARGIN = 12

/**
 * Línea de referencia de la «página actual», medida desde el borde superior del
 * área visible (px). Tras saltar a una página (margen 12) cae dentro de ella.
 */
export const CURRENT_PAGE_PROBE = 24

/** Contenedor DOM de una página del visor (1-based), o null si no existe. */
export function pageWrapper(container: HTMLElement, pageNumber: number): HTMLElement | null {
  return container.querySelector<HTMLElement>(`.page-wrapper[data-page="${pageNumber}"]`)
}

/** Desplaza el área del documento hasta la página indicada (1-based). */
export function scrollToPage(container: HTMLElement, pageNumber: number): boolean {
  const wrapper = pageWrapper(container, pageNumber)
  if (!wrapper) return false
  const delta =
    wrapper.getBoundingClientRect().top - container.getBoundingClientRect().top - PAGE_SCROLL_MARGIN
  container.scrollTop += delta
  return true
}

/**
 * Centra un elemento en vertical dentro de su lista desplazable, moviendo solo esa
 * lista (en los extremos queda lo más cerca posible). `smooth` anima el
 * desplazamiento.
 */
export function centerWithin(container: HTMLElement, el: HTMLElement, smooth = false): void {
  const delta = centerDelta(container.getBoundingClientRect(), el.getBoundingClientRect())
  if (Math.abs(delta) < 1) return
  container.scrollTo({ top: container.scrollTop + delta, behavior: smooth ? 'smooth' : 'auto' })
}

/**
 * Vuelve a un punto del documento (página, posición dentro de ella y centro
 * horizontal): lo deja en la línea de referencia de la página actual. false si la
 * página aún no está en el visor.
 */
export function scrollToView(container: HTMLElement, view: ViewPosition): boolean {
  const wrapper = pageWrapper(container, view.page)
  if (!wrapper) return false
  const box = container.getBoundingClientRect()
  const r = wrapper.getBoundingClientRect()
  container.scrollTop += r.top + view.fraction * r.height - (box.top + CURRENT_PAGE_PROBE)
  container.scrollLeft = view.centerX * container.scrollWidth - container.clientWidth / 2
  return true
}

/** Abre una URL externa en el navegador del sistema (filtra esquemas inseguros). */
export function openExternal(url: string): void {
  if (/^https?:\/\//i.test(url)) window.open(url, '_blank')
}
