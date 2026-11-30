import { useCallback, useEffect, useLayoutEffect, useRef, useState, type JSX, type MouseEvent } from 'react'
import type { TabStripDTO } from '@shared/ipc-contract'
import { reorderShift } from '@shared/tab-order'
import { useDocument } from '../state/document.store'
import { useTabPreview } from '../state/tab-preview.context'
import { useTabDrag } from './tab-drag-controller'
import { Icon } from './Icon'

/** Ancho aproximado del menú de la pestaña (para que no se salga de la ventana). */
const TAB_MENU_WIDTH = 230
/** Ancho de la pestaña fantasma si la barra no tiene pestañas con las que medirla. */
const PHANTOM_WIDTH_PX = 160
/** Margen izquierdo de la barra (el del CSS), para la pestaña fantasma en una barra vacía. */
const BAR_PADDING_PX = 6

/** Dónde se pinta la pestaña fantasma y cuánto se apartan las de su derecha. */
interface PhantomBox {
  left: number
  width: number
  shift: number
}

/**
 * Barra de pestañas: un documento por pestaña, estilo navegador. Las pestañas se
 * arrastran como en Chrome (ver `useTabDrag`): dentro de la barra se reordenan en vivo;
 * fuera, se separan en otra ventana que sigue al puntero; sobre la barra de otra
 * ventana, se unen a ella (aquí se ve la pestaña fantasma cuando la que llega es de
 * otra ventana). El menú de la pestaña (clic derecho) también la mueve a otra ventana.
 */
export function TabBar(): JSX.Element | null {
  const { state, closeDoc, openDialog, hasUnsavedEdits, moveToNewWindow } = useDocument()
  const { preview, dropPreview } = useTabPreview()
  const barRef = useRef<HTMLDivElement>(null)
  const { view, onPointerDown } = useTabDrag(barRef)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [phantom, setPhantom] = useState<PhantomBox | null>(null)

  // Esc cierra el menú de la pestaña.
  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenu(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menu])

  const docs = state.docs
  // La que se arrastra fuera de la ventana no se pinta aquí (hasta que vuelva o se vaya).
  const tabs = view?.detached ? docs.filter((d) => d.id !== view.id) : docs
  const showBar = tabs.length > 0 || !!preview || !!dropPreview

  // Geometría de la barra para el main, que la usa al soltar aquí pestañas de otras
  // ventanas: posiciones sin las transformaciones del arrastre (offsetLeft) y sin barra
  // si la ventana no tiene pestañas (entonces la acepta en toda la ventana). Solo se
  // envía si cambia.
  const lastStrip = useRef('')
  const reportStrip = useCallback(() => {
    const bar = barRef.current
    let strip: TabStripDTO = { bar: null, tabs: [] }
    const real = bar ? Array.from(bar.querySelectorAll<HTMLElement>('.tab[data-doc-id]')) : []
    if (bar && real.length > 0) {
      const r = bar.getBoundingClientRect()
      strip = {
        bar: { x: r.left, y: r.top, width: r.width, height: r.height },
        tabs: real.map((t) => {
          const left = r.left + t.offsetLeft - bar.scrollLeft
          return { left, right: left + t.offsetWidth }
        })
      }
    }
    const key = JSON.stringify(strip)
    if (key === lastStrip.current) return
    lastStrip.current = key
    window.api.tabs.reportStrip(strip)
  }, [])
  useLayoutEffect(reportStrip)
  useEffect(() => {
    const bar = barRef.current
    const observer = bar ? new ResizeObserver(reportStrip) : null
    if (bar && observer) observer.observe(bar)
    bar?.addEventListener('scroll', reportStrip)
    window.addEventListener('resize', reportStrip)
    return () => {
      observer?.disconnect()
      bar?.removeEventListener('scroll', reportStrip)
      window.removeEventListener('resize', reportStrip)
    }
  }, [showBar, reportStrip])

  // Pestaña fantasma: en el hueco que dice el main, del ancho de las de esta barra.
  useLayoutEffect(() => {
    const bar = barRef.current
    if (!dropPreview || !bar) {
      setPhantom(null)
      return
    }
    const real = Array.from(bar.querySelectorAll<HTMLElement>('.tab[data-doc-id]'))
    const width = real[0]?.offsetWidth ?? PHANTOM_WIDTH_PX
    const gap = real.length > 1 ? real[1].offsetLeft - (real[0].offsetLeft + real[0].offsetWidth) : 2
    const at = real[dropPreview.index]
    const lastTab = real[real.length - 1]
    const left = at ? at.offsetLeft : lastTab ? lastTab.offsetLeft + lastTab.offsetWidth + gap : BAR_PADDING_PX
    setPhantom({ left, width, shift: width + gap })
  }, [dropPreview, docs])

  if (!showBar) return null

  const onClose = (e: MouseEvent, id: string): void => {
    e.stopPropagation()
    closeDoc(id)
  }

  const onContextMenu = (e: MouseEvent, id: string): void => {
    e.preventDefault()
    setMenu({ id, x: Math.min(e.clientX, window.innerWidth - TAB_MENU_WIDTH - 8), y: e.clientY })
  }

  // Arrastre dentro de esta barra, y pestaña que llega de otra ventana (fantasma).
  const drag = view && !view.detached ? view : null
  const receive = dropPreview && phantom ? { ...dropPreview, ...phantom } : null
  const barClass = `tab-bar${drag ? ' reordering' : ''}${receive ? ' receiving' : ''}${preview ? ' above-preview' : ''}`
  return (
    <div ref={barRef} className={barClass}>
      {tabs.map((d, i) => {
        const dragging = drag?.id === d.id
        let shift = 0
        if (drag) shift = dragging ? drag.offset : reorderShift(i, drag.from, drag.to, drag.width)
        if (receive && i >= receive.index) shift += receive.shift
        const classes = `tab${d.id === state.activeId ? ' active' : ''}${dragging ? ' dragging' : ''}${dragging && drag?.settling ? ' settling' : ''}`
        return (
          <div
            key={d.id}
            data-doc-id={d.id}
            className={classes}
            style={shift ? { transform: `translateX(${shift}px)` } : undefined}
            title={d.filePath ?? d.fileName}
            onPointerDown={(e) => onPointerDown(e, d.id)}
            onContextMenu={(e) => onContextMenu(e, d.id)}
          >
            <span className="tab-name">{d.fileName}</span>
            {(d.isDirty || (d.id === state.activeId && hasUnsavedEdits)) && (
              <span className="tab-dirty" title="Cambios sin guardar">●</span>
            )}
            <button className="tab-close" title="Cerrar pestaña" onClick={(e) => onClose(e, d.id)}>
              <Icon name="x" size={13} />
            </button>
          </div>
        )
      })}
      {preview && tabs.length === 0 && (
        <div className="tab active provisional" aria-hidden="true">
          <span className="tab-name">{preview.fileName}</span>
        </div>
      )}
      {receive && (
        <div className="tab phantom" style={{ left: receive.left, width: receive.width }} aria-hidden="true">
          <span className="tab-name">{receive.fileName}</span>
        </div>
      )}
      <button
        className="tab-new"
        title="Abrir otro PDF"
        onClick={openDialog}
        style={receive ? { transform: `translateX(${receive.shift}px)` } : undefined}
      >
        <Icon name="plus" size={15} />
      </button>

      {menu && (
        <>
          <div
            className="menu-backdrop"
            onClick={() => setMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault()
              setMenu(null)
            }}
          />
          <div className="menu-panel open tab-menu" style={{ left: menu.x, top: menu.y }}>
            <button
              className="btn menu-item"
              disabled={state.docs.length < 2}
              title={state.docs.length < 2 ? 'Es la única pestaña de la ventana' : undefined}
              onClick={() => {
                setMenu(null)
                void moveToNewWindow(menu.id)
              }}
            >
              <span>Mover a una ventana nueva</span>
            </button>
            <button
              className="btn menu-item"
              onClick={() => {
                setMenu(null)
                void closeDoc(menu.id)
              }}
            >
              <span>Cerrar pestaña</span>
            </button>
          </div>
        </>
      )}
    </div>
  )
}
