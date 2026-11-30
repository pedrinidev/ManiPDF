import { describe, it, expect } from 'vitest'
import { gapForIndex, insertionIndex, moveToGap, reorderIndex, reorderShift, type TabSpan } from './tab-order'

// Tres pestañas de 100 px con 2 px de separación: centros en 50, 152 y 254.
const tabs: TabSpan[] = [
  { left: 0, right: 100 },
  { left: 102, right: 202 },
  { left: 204, right: 304 }
]

describe('insertionIndex', () => {
  it('antes de la pestaña cuyo centro queda a la derecha del puntero', () => {
    expect(insertionIndex(10, tabs)).toBe(0)
    expect(insertionIndex(60, tabs)).toBe(1)
    expect(insertionIndex(200, tabs)).toBe(2)
    expect(insertionIndex(400, tabs)).toBe(3)
  })

  it('barra vacía → hueco 0', () => {
    expect(insertionIndex(50, [])).toBe(0)
  })
})

describe('moveToGap', () => {
  const list = ['a', 'b', 'c', 'd']

  it('hacia la derecha: el hueco cuenta con el elemento aún en su sitio', () => {
    expect(moveToGap(list, 0, 2)).toEqual(['b', 'a', 'c', 'd'])
    expect(moveToGap(list, 0, 4)).toEqual(['b', 'c', 'd', 'a'])
  })

  it('hacia la izquierda', () => {
    expect(moveToGap(list, 3, 0)).toEqual(['d', 'a', 'b', 'c'])
    expect(moveToGap(list, 2, 1)).toEqual(['a', 'c', 'b', 'd'])
  })

  it('soltar en su propio hueco (a un lado u otro) no cambia nada', () => {
    expect(moveToGap(list, 1, 1)).toEqual(list)
    expect(moveToGap(list, 1, 2)).toEqual(list)
  })

  it('índice fuera de rango: sin cambios', () => {
    expect(moveToGap(list, 9, 0)).toEqual(list)
  })
})

describe('reorderIndex', () => {
  it('sin pasar su borde por la mitad de la vecina, sigue en su sitio', () => {
    expect(reorderIndex(tabs, 0, 50)).toBe(0) // borde derecho en 150 < 152
    expect(reorderIndex(tabs, 2, -50)).toBe(2) // borde izquierdo en 154 > 152
  })

  it('al pasar su borde delantero por la mitad de una vecina, ocupa su sitio', () => {
    expect(reorderIndex(tabs, 0, 60)).toBe(1)
    expect(reorderIndex(tabs, 0, 160)).toBe(2)
    expect(reorderIndex(tabs, 2, -60)).toBe(1)
    expect(reorderIndex(tabs, 2, -160)).toBe(0)
  })

  it('una pestaña más ancha que la del extremo también llega al primer puesto', () => {
    // a estrecha (60 px) y b ancha (120 px): b, pegada al borde izquierdo de la barra.
    const uneven: TabSpan[] = [
      { left: 0, right: 60 },
      { left: 62, right: 182 }
    ]
    expect(reorderIndex(uneven, 1, -62)).toBe(0)
  })

  it('sin moverse, en su sitio', () => {
    expect(reorderIndex(tabs, 1, 0)).toBe(1)
  })
})

describe('gapForIndex', () => {
  it('equivale a la posición final con moveToGap', () => {
    const list = ['a', 'b', 'c', 'd']
    for (let from = 0; from < list.length; from++) {
      for (let to = 0; to < list.length; to++) {
        const moved = moveToGap(list, from, gapForIndex(from, to))
        expect(moved.indexOf(list[from])).toBe(to)
      }
    }
  })
})

describe('reorderShift', () => {
  it('hacia la derecha, las de en medio se apartan a la izquierda', () => {
    expect([0, 1, 2, 3].map((i) => reorderShift(i, 0, 2, 102))).toEqual([0, -102, -102, 0])
  })

  it('hacia la izquierda, se apartan a la derecha', () => {
    expect([0, 1, 2, 3].map((i) => reorderShift(i, 3, 1, 102))).toEqual([0, 102, 102, 0])
  })

  it('en su sitio, nadie se mueve', () => {
    expect([0, 1, 2].map((i) => reorderShift(i, 1, 1, 102))).toEqual([0, 0, 0])
  })
})
