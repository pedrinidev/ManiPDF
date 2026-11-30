import type { TabSpan } from '@shared/tab-order'

/**
 * Arrastre de pestañas dentro de la ventana (lógica pura): cuándo una pulsación pasa a
 * ser un arrastre, cuándo la pestaña sale de la barra (se separa en otra ventana) o
 * vuelve a ella, y cuánto puede desplazarse dentro de la barra. El orden de la barra
 * está en `@shared/tab-order`; el traspaso entre ventanas lo coordina el main.
 */

/** Px que hay que mover el puntero con el botón pulsado para que empiece el arrastre. */
export const DRAG_THRESHOLD_PX = 5
/** Px por encima o por debajo de la barra a partir de los que la pestaña se separa. */
export const DETACH_DISTANCE_PX = 30
/** Duración (ms) de la animación con la que la pestaña se asienta en su hueco al soltarla. */
export const SETTLE_MS = 140
/** Como mucho, una posición del puntero al main cada tantos ms (~120 por segundo). */
export const MOVE_INTERVAL_MS = 8

/** Caja de la barra de pestañas (coordenadas de la ventana). */
export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

/** ¿Se movió el puntero lo bastante (con el botón pulsado) para empezar a arrastrar? */
export function movedEnough(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX
}

/**
 * ¿El puntero se alejó lo bastante de la barra para separar la pestaña? También si
 * sale de la ventana por los lados.
 */
export function isDetachPoint(x: number, y: number, bar: Box, viewportWidth: number): boolean {
  return y < bar.top - DETACH_DISTANCE_PX || y > bar.bottom + DETACH_DISTANCE_PX || x < 0 || x > viewportWidth
}

/** ¿El puntero está otra vez sobre la barra (para devolver la pestaña separada)? */
export function isOverBar(x: number, y: number, bar: Box): boolean {
  return x >= bar.left && x <= bar.right && y >= bar.top && y <= bar.bottom
}

/** Desplazamiento horizontal de la pestaña arrastrada, sin salirse de las pestañas. */
export function clampOffset(offset: number, tab: TabSpan, first: TabSpan, last: TabSpan): number {
  return Math.min(Math.max(offset, first.left - tab.left), last.right - tab.right)
}

/** Cuánto se mueve la pestaña `from` para quedar en la posición `to` (al soltarla). */
export function settleOffset(spans: readonly TabSpan[], from: number, to: number): number {
  if (to > from) return spans[to].right - spans[from].right
  if (to < from) return spans[to].left - spans[from].left
  return 0
}
