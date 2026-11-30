import { describe, it, expect } from 'vitest'
import {
  DETACH_DISTANCE_PX,
  clampOffset,
  isDetachPoint,
  isOverBar,
  movedEnough,
  settleOffset
} from './tab-drag'

const bar = { left: 0, top: 44, right: 1280, bottom: 76 }
// Tres pestañas de 100 px con 2 px de separación.
const spans = [
  { left: 6, right: 106 },
  { left: 108, right: 208 },
  { left: 210, right: 310 }
]

describe('movedEnough', () => {
  it('un temblor al hacer clic no es un arrastre', () => {
    expect(movedEnough(2, 2)).toBe(false)
    expect(movedEnough(4, 3)).toBe(true)
  })
})

describe('isDetachPoint', () => {
  it('dentro de la barra o cerca de ella: sigue en la barra', () => {
    expect(isDetachPoint(300, 60, bar, 1280)).toBe(false)
    expect(isDetachPoint(300, 76 + DETACH_DISTANCE_PX, bar, 1280)).toBe(false)
  })
  it('lejos por arriba o por abajo, o fuera de la ventana por los lados: se separa', () => {
    expect(isDetachPoint(300, 76 + DETACH_DISTANCE_PX + 1, bar, 1280)).toBe(true)
    expect(isDetachPoint(300, 44 - DETACH_DISTANCE_PX - 1, bar, 1280)).toBe(true)
    expect(isDetachPoint(-1, 60, bar, 1280)).toBe(true)
    expect(isDetachPoint(1281, 60, bar, 1280)).toBe(true)
  })
})

describe('isOverBar', () => {
  it('solo dentro de la barra', () => {
    expect(isOverBar(300, 60, bar)).toBe(true)
    expect(isOverBar(300, 80, bar)).toBe(false)
  })
})

describe('clampOffset', () => {
  it('la pestaña no se sale por los extremos de la barra', () => {
    expect(clampOffset(-500, spans[1], spans[0], spans[2])).toBe(-102)
    expect(clampOffset(500, spans[1], spans[0], spans[2])).toBe(102)
    expect(clampOffset(40, spans[1], spans[0], spans[2])).toBe(40)
  })
})

describe('settleOffset', () => {
  it('lo que falta para quedar en el hueco final', () => {
    expect(settleOffset(spans, 0, 2)).toBe(204)
    expect(settleOffset(spans, 2, 0)).toBe(-204)
    expect(settleOffset(spans, 1, 1)).toBe(0)
  })
})
