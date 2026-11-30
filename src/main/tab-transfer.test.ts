import { describe, it, expect } from 'vitest'
import {
  parseTabDetach,
  parseTabDragEnd,
  parseTabPoint,
  parseTabState,
  parseTabStrip,
  parseWindowDocuments
} from './tab-transfer'

const state = {
  undo: [new Uint8Array([1, 2]), new Uint8Array([3])],
  redo: [],
  zoom: 1.5,
  view: { page: 17, fraction: 0.4, centerX: 0.5 },
  firstRunManual: false
}

describe('parseTabState', () => {
  it('acepta un estado válido (también sin posición)', () => {
    expect(parseTabState(state)).toEqual(state)
    expect(parseTabState({ ...state, view: null })?.view).toBeNull()
  })

  it('ajusta la posición a su rango', () => {
    const parsed = parseTabState({ ...state, view: { page: 0.4, fraction: 3, centerX: -1 } })
    expect(parsed?.view).toEqual({ page: 1, fraction: 1, centerX: 0 })
  })

  it('rechaza formas inválidas', () => {
    expect(parseTabState(null)).toBeNull()
    expect(parseTabState({ ...state, undo: ['no'] })).toBeNull()
    expect(parseTabState({ ...state, undo: Array.from({ length: 101 }, () => new Uint8Array(1)) })).toBeNull()
    expect(parseTabState({ ...state, zoom: Number.NaN })).toBeNull()
    expect(parseTabState({ ...state, zoom: 0 })).toBeNull()
    expect(parseTabState({ ...state, view: { page: 'x' } })).toBeNull()
    expect(parseTabState({ ...state, firstRunManual: 'sí' })).toBeNull()
  })
})

describe('parseTabPoint', () => {
  it('acepta coordenadas numéricas (también negativas: otra pantalla a la izquierda)', () => {
    expect(parseTabPoint({ screenX: -300, screenY: 40 })).toEqual({ screenX: -300, screenY: 40 })
  })
  it('rechaza lo que no son números finitos', () => {
    expect(parseTabPoint(null)).toBeNull()
    expect(parseTabPoint({ screenX: '1', screenY: 2 })).toBeNull()
    expect(parseTabPoint({ screenX: Number.POSITIVE_INFINITY, screenY: 2 })).toBeNull()
  })
})

describe('parseTabDetach', () => {
  const detach = { docId: 'abc', grabX: 130, grabY: 52, pressX: 340, pressY: 52, screenX: 900, screenY: 500 }
  it('acepta una salida de la barra válida', () => {
    expect(parseTabDetach(detach)).toEqual(detach)
  })
  it('el punto de agarre queda dentro de la ventana', () => {
    expect(parseTabDetach({ ...detach, grabX: -5, grabY: 1e9, pressX: -1 })).toMatchObject({
      grabX: 0,
      grabY: 10_000,
      pressX: 0
    })
  })
  it('rechaza ids vacíos o coordenadas no numéricas', () => {
    expect(parseTabDetach({ ...detach, docId: '' })).toBeNull()
    expect(parseTabDetach({ ...detach, grabX: 'x' })).toBeNull()
    expect(parseTabDetach({ ...detach, screenY: undefined })).toBeNull()
    expect(parseTabDetach({ ...detach, pressX: undefined })).toBeNull()
  })
})

describe('parseTabDragEnd', () => {
  it('acepta un fin de arrastre (soltado o cancelado)', () => {
    expect(parseTabDragEnd({ cancelled: false, screenX: 1, screenY: 2 })).toEqual({
      cancelled: false,
      screenX: 1,
      screenY: 2
    })
    expect(parseTabDragEnd({ cancelled: true, screenX: 1, screenY: 2 })?.cancelled).toBe(true)
  })
  it('rechaza sin cancelled o sin coordenadas', () => {
    expect(parseTabDragEnd({ screenX: 1, screenY: 2 })).toBeNull()
    expect(parseTabDragEnd({ cancelled: 'no', screenX: 1, screenY: 2 })).toBeNull()
    expect(parseTabDragEnd({ cancelled: false })).toBeNull()
  })
})

describe('parseTabStrip', () => {
  const strip = { bar: { x: 0, y: 44, width: 1280, height: 32 }, tabs: [{ left: 6, right: 206 }] }
  it('acepta una barra con sus pestañas, o sin barra (ventana vacía)', () => {
    expect(parseTabStrip(strip)).toEqual(strip)
    expect(parseTabStrip({ bar: null, tabs: [] })).toEqual({ bar: null, tabs: [] })
  })
  it('rechaza rectángulos o pestañas mal formados', () => {
    expect(parseTabStrip({ ...strip, bar: { x: 0, y: 0, width: -1, height: 2 } })).toBeNull()
    expect(parseTabStrip({ ...strip, bar: 'barra' })).toBeNull()
    expect(parseTabStrip({ ...strip, tabs: [{ left: 10, right: 5 }] })).toBeNull()
    expect(parseTabStrip({ ...strip, tabs: Array.from({ length: 501 }, () => ({ left: 0, right: 1 })) })).toBeNull()
    expect(parseTabStrip({ bar: null })).toBeNull()
  })
})

describe('parseWindowDocuments', () => {
  it('acepta id + ruta (o null en documentos sin guardar) + nombre', () => {
    const docs = [
      { id: 'a', filePath: '/tmp/a.pdf', fileName: 'a.pdf' },
      { id: 'b', filePath: null, fileName: 'Sin título.pdf' }
    ]
    expect(parseWindowDocuments(docs)).toEqual(docs)
  })
  it('rechaza listas mal formadas', () => {
    expect(parseWindowDocuments('a')).toBeNull()
    expect(parseWindowDocuments([{ id: 3, filePath: null, fileName: 'x' }])).toBeNull()
    expect(parseWindowDocuments([{ id: 'a', filePath: 7, fileName: 'x' }])).toBeNull()
    expect(parseWindowDocuments([{ id: 'a', filePath: null }])).toBeNull()
  })
})
