/**
 * Límites de tamaño de los lienzos (canvas) en los que se pintan las páginas
 * (lógica pura, sin DOM).
 */

/** Tamaño de una página en puntos PDF (o en cualquier unidad, a escala 1). */
export interface PageDims {
  width: number
  height: number
}

/** Lado y área máximos de canvas fiables en Chromium: por encima, la imagen sale vacía. */
export const MAX_CANVAS_SIDE = 16384
export const MAX_CANVAS_AREA = (16384 * 16384) / 2

/**
 * Píxeles máximos del lienzo de una página en el visor (~256 MB en RGBA). Al 400 %
 * en una pantalla Retina, una página Carta o A4 cabe entera (~57 Mpx); una A3 o
 * mayor se pinta con algo menos de resolución en vez de agotar la memoria.
 */
export const MAX_VIEWER_CANVAS_PIXELS = 64 * 1024 * 1024

/** La escala pedida, reducida lo justo para que el canvas no supere los límites de Chromium. */
export function usableScale(base: PageDims, scale: number): number {
  return Math.min(
    scale,
    MAX_CANVAS_SIDE / base.width,
    MAX_CANVAS_SIDE / base.height,
    Math.sqrt(MAX_CANVAS_AREA / (base.width * base.height))
  )
}

/**
 * Escala a la que se pinta una página en el visor: la del zoom (px CSS por punto)
 * por la densidad de la pantalla, sin pasar de los límites de Chromium ni de
 * MAX_VIEWER_CANVAS_PIXELS. Si se reduce, el canvas se estira por CSS al tamaño de
 * la página (se ve algo menos nítido, pero se ve).
 */
export function viewerCanvasScale(base: PageDims, cssScale: number, dpr: number): number {
  return Math.min(
    usableScale(base, cssScale * dpr),
    Math.sqrt(MAX_VIEWER_CANVAS_PIXELS / (base.width * base.height))
  )
}
