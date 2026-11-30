import { describe, it, expect } from 'vitest'
import {
  MAX_CANVAS_SIDE,
  MAX_VIEWER_CANVAS_PIXELS,
  usableScale,
  viewerCanvasScale
} from './canvas-limits'

const LETTER = { width: 612, height: 792 }
const A3 = { width: 842, height: 1191 }

describe('usableScale', () => {
  it('no toca escalas que caben', () => {
    expect(usableScale(LETTER, 2)).toBe(2)
  })

  it('reduce para que ningún lado pase del máximo de Chromium', () => {
    const tall = { width: 612, height: 50000 }
    expect(tall.height * usableScale(tall, 2)).toBeLessThanOrEqual(MAX_CANVAS_SIDE)
  })
})

describe('viewerCanvasScale', () => {
  it('Carta al 400 % en Retina se pinta a resolución completa', () => {
    const css = 4 * (96 / 72)
    const scale = viewerCanvasScale(LETTER, css, 2)
    expect(scale).toBeCloseTo(css * 2)
    expect(LETTER.width * scale * LETTER.height * scale).toBeLessThanOrEqual(MAX_VIEWER_CANVAS_PIXELS)
  })

  it('una A3 al 400 % en Retina se limita a MAX_VIEWER_CANVAS_PIXELS', () => {
    const css = 4 * (96 / 72)
    const scale = viewerCanvasScale(A3, css, 2)
    expect(scale).toBeLessThan(css * 2)
    expect(A3.width * scale * A3.height * scale).toBeCloseTo(MAX_VIEWER_CANVAS_PIXELS, -3)
  })

  it('al 100 % sin Retina, la escala es la del zoom', () => {
    expect(viewerCanvasScale(LETTER, 96 / 72, 1)).toBeCloseTo(96 / 72)
  })
})
