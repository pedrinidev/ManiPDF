import { describe, it, expect } from 'vitest'
import { cascadeBounds, fitInside, isPointInside, keepReachable, stripAt, type StripTarget } from './window-geometry'

const AREA = { x: 0, y: 25, width: 1440, height: 875 } // pantalla con barra de menú arriba

describe('isPointInside', () => {
  const r = { x: 100, y: 100, width: 200, height: 100 }
  it('dentro, en el borde superior izquierdo y fuera', () => {
    expect(isPointInside({ x: 150, y: 150 }, r)).toBe(true)
    expect(isPointInside({ x: 100, y: 100 }, r)).toBe(true)
    expect(isPointInside({ x: 300, y: 150 }, r)).toBe(false)
    expect(isPointInside({ x: 150, y: 99 }, r)).toBe(false)
  })
})

describe('fitInside', () => {
  it('mueve dentro del área lo que se sale', () => {
    expect(fitInside({ x: 1300, y: 800, width: 400, height: 300 }, AREA)).toEqual({ x: 1040, y: 600, width: 400, height: 300 })
    expect(fitInside({ x: -50, y: 0, width: 400, height: 300 }, AREA)).toEqual({ x: 0, y: 25, width: 400, height: 300 })
  })

  it('reduce lo que no cabe', () => {
    expect(fitInside({ x: 0, y: 0, width: 2000, height: 1000 }, AREA)).toEqual({ x: 0, y: 25, width: 1440, height: 875 })
  })
})

describe('stripAt', () => {
  // Ventana A al frente (contenido en 100,100) con su barra a 44 px de arriba y dos
  // pestañas; detrás, B, más grande y sin pestañas.
  const a: StripTarget = {
    id: 1,
    area: { x: 100, y: 100, width: 800, height: 600 },
    bar: { x: 0, y: 44, width: 800, height: 32 },
    tabs: [
      { left: 6, right: 206 },
      { left: 208, right: 408 }
    ]
  }
  const b: StripTarget = { id: 2, area: { x: 0, y: 25, width: 1440, height: 875 }, bar: null, tabs: [] }

  it('sobre la barra: la ventana y el hueco según el centro de las pestañas', () => {
    expect(stripAt({ x: 150, y: 160 }, [a, b])).toEqual({ id: 1, index: 0 })
    expect(stripAt({ x: 450, y: 160 }, [a, b])).toEqual({ id: 1, index: 2 })
  })

  it('acepta unos px por encima y por debajo de la barra', () => {
    expect(stripAt({ x: 450, y: 144 - 6 }, [a, b])).toEqual({ id: 1, index: 2 })
    expect(stripAt({ x: 450, y: 176 + 6 }, [a, b])).toEqual({ id: 1, index: 2 })
  })

  it('sobre la ventana de delante pero fuera de su barra: ninguna (la de detrás no cuenta)', () => {
    expect(stripAt({ x: 450, y: 400 }, [a, b])).toBeNull()
  })

  it('una ventana sin pestañas acepta la pestaña en cualquier sitio', () => {
    expect(stripAt({ x: 1200, y: 400 }, [a, b])).toEqual({ id: 2, index: 0 })
  })

  it('fuera de todas: ninguna', () => {
    expect(stripAt({ x: 1200, y: 400 }, [a])).toBeNull()
  })
})

describe('keepReachable', () => {
  const w = { x: 0, y: 0, width: 600, height: 400 }
  it('dentro del área, no se mueve', () => {
    expect(keepReachable({ ...w, x: 300, y: 200 }, AREA)).toEqual({ ...w, x: 300, y: 200 })
  })
  it('la parte de arriba no queda bajo la barra de menú', () => {
    expect(keepReachable({ ...w, x: 300, y: -40 }, AREA).y).toBe(25)
  })
  it('puede salirse por los lados, pero dejando un trozo a la vista', () => {
    expect(keepReachable({ ...w, x: 1400, y: 200 }, AREA).x).toBe(1440 - 120)
    expect(keepReachable({ ...w, x: -580, y: 200 }, AREA).x).toBe(-600 + 120)
    expect(keepReachable({ ...w, x: 300, y: 2000 }, AREA).y).toBe(25 + 875 - 120)
  })
})

describe('cascadeBounds', () => {
  it('desplaza 30 px abajo a la derecha', () => {
    expect(cascadeBounds({ x: 100, y: 100, width: 600, height: 400 }, AREA)).toEqual({ x: 130, y: 130, width: 600, height: 400 })
  })

  it('si desplazada no cabe, vuelve a la esquina del área', () => {
    expect(cascadeBounds({ x: 830, y: 490, width: 600, height: 400 }, AREA)).toEqual({ x: 0, y: 25, width: 600, height: 400 })
  })
})
