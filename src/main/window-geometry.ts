import { insertionIndex, type TabSpan } from '@shared/tab-order'

/**
 * Geometría de las ventanas (lógica pura, sin Electron): sobre qué barra de pestañas
 * está el puntero al arrastrar una pestaña, dónde queda una ventana soltada y dónde
 * abrir una ventana nueva.
 */

export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export interface Rect extends Point, Size {}

/** ¿El punto está dentro del rectángulo? */
export function isPointInside(point: Point, rect: Rect): boolean {
  return (
    point.x >= rect.x &&
    point.x < rect.x + rect.width &&
    point.y >= rect.y &&
    point.y < rect.y + rect.height
  )
}

/** El rectángulo movido (y, si no cabe, reducido) para quedar entero dentro del área. */
export function fitInside(rect: Rect, area: Rect): Rect {
  const width = Math.min(rect.width, area.width)
  const height = Math.min(rect.height, area.height)
  return {
    x: Math.round(Math.min(Math.max(rect.x, area.x), area.x + area.width - width)),
    y: Math.round(Math.min(Math.max(rect.y, area.y), area.y + area.height - height)),
    width: Math.round(width),
    height: Math.round(height)
  }
}

/** Margen vertical (px) con el que la barra de pestañas de otra ventana acepta la pestaña. */
export const STRIP_SLOP_PX = 8

/** Una ventana que puede recibir la pestaña arrastrada. */
export interface StripTarget {
  id: number
  /** Contenido de la ventana en la pantalla. */
  area: Rect
  /** Su barra de pestañas (coordenadas de la ventana); null = ventana sin pestañas. */
  bar: Rect | null
  tabs: readonly TabSpan[]
}

/**
 * Barra de pestañas (y hueco) bajo `point`. `targets` va de la ventana más al frente a
 * la más al fondo: cuenta la primera que está bajo el punto, y solo si el punto está en
 * su barra (o si no tiene pestañas, en cualquier sitio de ella).
 */
export function stripAt(point: Point, targets: readonly StripTarget[]): { id: number; index: number } | null {
  for (const t of targets) {
    if (!isPointInside(point, t.area)) continue
    if (!t.bar) return { id: t.id, index: 0 }
    const bar: Rect = {
      x: t.area.x + t.bar.x,
      y: t.area.y + t.bar.y - STRIP_SLOP_PX,
      width: t.bar.width,
      height: t.bar.height + 2 * STRIP_SLOP_PX
    }
    if (!isPointInside(point, bar)) return null // sobre la ventana, pero fuera de su barra
    return { id: t.id, index: insertionIndex(point.x - t.area.x, t.tabs) }
  }
  return null
}

/**
 * Al soltar una ventana arrastrada: que su parte de arriba quede dentro del área de
 * trabajo y al menos `minVisible` px a la vista, para poder volver a cogerla.
 */
export function keepReachable(rect: Rect, area: Rect, minVisible = 120): Rect {
  const x = Math.min(Math.max(rect.x, area.x - rect.width + minVisible), area.x + area.width - minVisible)
  const y = Math.min(Math.max(rect.y, area.y), area.y + area.height - minVisible)
  return { ...rect, x: Math.round(x), y: Math.round(y) }
}

/** Ventana nueva un poco desplazada respecto a otra (en cascada), dentro del área. */
export function cascadeBounds(from: Rect, area: Rect, step = 30): Rect {
  const moved = { ...from, x: from.x + step, y: from.y + step }
  // Si ya no cabe desplazada, vuelve a la esquina del área.
  const fits =
    moved.x + moved.width <= area.x + area.width && moved.y + moved.height <= area.y + area.height
  return fitInside(fits ? moved : { ...from, x: area.x, y: area.y }, area)
}
