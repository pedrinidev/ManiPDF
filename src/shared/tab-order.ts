/**
 * Orden de las pestañas al arrastrarlas (lógica pura, la usan el renderer y el main):
 * en qué hueco cae una pestaña, cómo se reordena la barra en vivo y cómo se aplica.
 */

/** Extensión horizontal de una pestaña en la barra (px). */
export interface TabSpan {
  left: number
  right: number
}

const center = (t: TabSpan): number => (t.left + t.right) / 2

/**
 * Hueco (0..n) en el que caería una pestaña soltada en `x`: antes de la primera
 * pestaña cuyo centro queda a la derecha del puntero.
 */
export function insertionIndex(x: number, tabs: readonly TabSpan[]): number {
  const i = tabs.findIndex((t) => x < center(t))
  return i === -1 ? tabs.length : i
}

/**
 * Mueve el elemento `from` al hueco `gap` (0..n, contado con el elemento aún en su
 * sitio). Devuelve la misma lista si no cambia nada.
 */
export function moveToGap<T>(list: readonly T[], from: number, gap: number): T[] {
  if (from < 0 || from >= list.length) return [...list]
  const to = gap > from ? gap - 1 : gap
  if (to === from) return [...list]
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(Math.min(Math.max(to, 0), next.length), 0, item)
  return next
}

/**
 * Reordenado en vivo: posición final (0..n-1) de la pestaña `from` desplazada
 * `offset` px. Ocupa el sitio de una vecina en cuanto su borde delantero (el izquierdo
 * si va hacia la izquierda, el derecho si va hacia la derecha) pasa la mitad de esa
 * vecina, como en Chrome. Con el centro no bastaba: una pestaña más ancha que la del
 * extremo no llegaba nunca a cruzar su mitad y no podía ponerse la primera.
 */
export function reorderIndex(tabs: readonly TabSpan[], from: number, offset: number): number {
  const tab = tabs[from]
  if (!tab) return from
  let index = from
  if (offset < 0) {
    const left = tab.left + offset
    for (let i = from - 1; i >= 0 && left < center(tabs[i]); i--) index = i
  } else if (offset > 0) {
    const right = tab.right + offset
    for (let i = from + 1; i < tabs.length && right > center(tabs[i]); i++) index = i
  }
  return index
}

/** Hueco de `moveToGap` que deja el elemento `from` en la posición final `to`. */
export function gapForIndex(from: number, to: number): number {
  return to > from ? to + 1 : to
}

/**
 * Cuánto se aparta (px) la pestaña `i` mientras la `from` se arrastra hacia la
 * posición `to`: las que quedan entre ambas ceden el ancho de la arrastrada.
 */
export function reorderShift(i: number, from: number, to: number, width: number): number {
  if (i === from) return 0
  if (from < to && i > from && i <= to) return -width
  if (to < from && i >= to && i < from) return width
  return 0
}
