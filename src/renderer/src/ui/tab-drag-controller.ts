import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { DocumentId } from '@shared/ipc-contract'
import { gapForIndex, reorderIndex, type TabSpan } from '@shared/tab-order'
import { useDocument } from '../state/document.store'
import {
  MOVE_INTERVAL_MS,
  SETTLE_MS,
  clampOffset,
  isDetachPoint,
  isOverBar,
  movedEnough,
  settleOffset,
  type Box
} from '../services/tab-drag'

/**
 * Si la pestaña que se fue a otra ventana no se quita de esta en este tiempo (la otra
 * no llegó a recogerla), vuelve a verse aquí. El main espera 30 s.
 */
const RELEASE_TIMEOUT_MS = 35_000

/** Lo que la barra pinta del arrastre en curso. */
export interface TabDragView {
  id: DocumentId
  /** Posición de la pestaña arrastrada al empezar. */
  from: number
  /** Posición a la que va (las de en medio se apartan). */
  to: number
  /** Desplazamiento horizontal de la arrastrada (px). */
  offset: number
  /** Lo que ceden las demás al apartarse: el ancho de la arrastrada más la separación. */
  width: number
  /** Se está asentando en su hueco tras soltarla (con animación). */
  settling: boolean
  /** Está fuera de la barra (en otra ventana): no se pinta aquí. */
  detached: boolean
}

/**
 * - `pressed`: botón pulsado, aún sin moverse lo bastante (puede ser un clic);
 * - `strip`: se reordena dentro de la barra;
 * - `detaching`: el main prepara la ventana nueva (o el arrastre de la ventana);
 * - `detached`: la pestaña va en otra ventana que sigue al puntero;
 * - `window`: era la única pestaña: se arrastra la ventana entera;
 * - `ending`: soltada; el main la está entregando.
 */
type Phase = 'pressed' | 'strip' | 'detaching' | 'detached' | 'window' | 'ending'

interface Session {
  id: DocumentId
  pointerId: number
  /** Captura el puntero: la barra (la pestaña se oculta al separarla y perdería la captura). */
  element: HTMLElement
  phase: Phase
  startX: number
  startY: number
  /** Punto por el que se cogió la pestaña, desde su esquina. */
  grabX: number
  grabY: number
  /** Borde superior de las pestañas (px de la ventana). */
  tabTop: number
  from: number
  to: number
  offset: number
  width: number
  /** Posición de cada pestaña al empezar (px de la ventana). */
  spans: TabSpan[]
  bar: Box
  clientX: number
  clientY: number
  screenX: number
  screenY: number
  /** No se pudo separar (pantalla completa): no se reintenta hasta volver a la barra. */
  noDetach: boolean
  /** Deja de escuchar el puntero de esta sesión. */
  unlisten: () => void
  /** Llegó a separarse (el main tiene un arrastre abierto aunque haya vuelto a la barra). */
  wasDetached: boolean
  /** Se soltó (o Esc) mientras el main preparaba la ventana: se termina después. */
  endRequest: { cancelled: boolean } | null
  lastSent: number
  moveTimer: ReturnType<typeof setTimeout> | null
}

/**
 * Arrastre de pestañas con eventos de puntero, como en Chrome. Dentro de la barra se
 * reordena en vivo; al sacarla, el main la enseña al instante en otra ventana que sigue
 * al puntero (o mueve la ventana entera si era su única pestaña); sobre la barra de otra
 * ventana se une a ella; de vuelta en su barra, sigue reordenándose; Esc lo cancela.
 * La ventana captura el puntero: sigue recibiendo el movimiento aunque el ratón esté
 * sobre otra ventana o fuera de todas. (macOS le quita la captura al aparecer la ventana
 * nueva bajo el ratón, pero sigue enviándole el movimiento y el soltar: perderla no
 * termina el arrastre. Si un soltar no llegara, la siguiente pulsación lo cierra.)
 */
export function useTabDrag(barRef: RefObject<HTMLDivElement | null>): {
  view: TabDragView | null
  onPointerDown: (e: ReactPointerEvent<HTMLElement>, id: DocumentId) => void
} {
  const { state, setActive, moveTab, reportError, editMode } = useDocument()
  const [view, setView] = useState<TabDragView | null>(null)
  const session = useRef<Session | null>(null)
  /** La pestaña se está asentando en su hueco: esto lo termina ya (si se pulsa otra). */
  const finishSettling = useRef<(() => void) | null>(null)
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  // Lo último del store, para los manejadores (viven fuera del render).
  const latest = useRef({ docs: state.docs, setActive, moveTab, reportError, editMode })
  latest.current = { docs: state.docs, setActive, moveTab, reportError, editMode }

  const later = useCallback((fn: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      fn()
    }, ms)
    timers.current.add(timer)
    return timer
  }, [])

  /** Deja de escuchar el puntero (fin del arrastre en esta ventana). */
  const stopListening = useCallback((s: Session) => {
    s.unlisten()
    if (s.moveTimer) clearTimeout(s.moveTimer)
    s.moveTimer = null
    try {
      s.element.releasePointerCapture(s.pointerId)
    } catch {
      /* ya no la tenía */
    }
    if (session.current === s) session.current = null
  }, [])

  useEffect(() => {
    const pending = timers.current
    return () => {
      session.current?.unlisten()
      pending.forEach(clearTimeout)
    }
  }, [])

  // La pestaña que se fue a otra ventana desaparece de la barra cuando el main la quita
  // (o si se cerró por otro lado).
  useEffect(() => {
    if (view && !state.docs.some((d) => d.id === view.id)) setView(null)
    const s = session.current
    if (s && !state.docs.some((d) => d.id === s.id)) stopListening(s)
  }, [state.docs, view, stopListening])

  const showStrip = useCallback((s: Session, settling = false) => {
    setView({ id: s.id, from: s.from, to: s.to, offset: s.offset, width: s.width, settling, detached: false })
  }, [])

  /** Dentro de la barra: la pestaña sigue al puntero y las demás se apartan. */
  const moveInStrip = useCallback(
    (s: Session) => {
      const tab = s.spans[s.from]
      s.offset = clampOffset(s.clientX - s.startX, tab, s.spans[0], s.spans[s.spans.length - 1])
      s.to = reorderIndex(s.spans, s.from, s.offset)
      showStrip(s)
    },
    [showStrip]
  )

  /** Posición del puntero al main, como mucho cada MOVE_INTERVAL_MS (con la última al final). */
  const sendMove = useCallback((s: Session) => {
    if (s.moveTimer) return // ya hay un envío programado: llevará la última posición
    const send = (): void => {
      s.lastSent = performance.now()
      window.api.tabs.dragMove({ screenX: s.screenX, screenY: s.screenY })
    }
    const wait = s.lastSent + MOVE_INTERVAL_MS - performance.now()
    if (wait <= 0) {
      send()
      return
    }
    s.moveTimer = setTimeout(() => {
      s.moveTimer = null
      if (s.phase === 'detached' || s.phase === 'window') send()
    }, wait)
  }, [])

  const end = useCallback(
    async (s: Session, cancelled: boolean): Promise<void> => {
      switch (s.phase) {
        case 'pressed':
          stopListening(s)
          return
        case 'strip': {
          stopListening(s)
          // Salió y volvió a su barra: el main cierra su arrastre (y guarda la reserva).
          if (s.wasDetached) void window.api.tabs.dragEnd({ cancelled: true, screenX: s.screenX, screenY: s.screenY })
          // Se asienta en su hueco con una animación corta y luego se aplica el orden.
          s.to = cancelled ? s.from : s.to
          s.offset = settleOffset(s.spans, s.from, s.to)
          showStrip(s, true)
          const finish = (): void => {
            if (finishSettling.current !== finish) return
            finishSettling.current = null
            clearTimeout(timer)
            timers.current.delete(timer)
            if (s.to !== s.from) latest.current.moveTab(s.id, gapForIndex(s.from, s.to))
            setView(null)
          }
          finishSettling.current = finish
          const timer = later(finish, SETTLE_MS)
          return
        }
        case 'detaching':
          s.endRequest ??= { cancelled } // el primero manda (p. ej. Esc antes de perder la captura)
          return
        case 'detached':
        case 'window': {
          const wasDetached = s.phase === 'detached'
          s.phase = 'ending'
          stopListening(s)
          const result = await window.api.tabs.dragEnd({ cancelled, screenX: s.screenX, screenY: s.screenY })
          if (!result.ok) latest.current.reportError(result.error.message)
          const outcome = result.ok ? result.data : 'cancelled'
          if (outcome === 'moved' && wasDetached) {
            // Sigue oculta hasta que la otra ventana la muestre y el main la quite de aquí.
            later(() => {
              setView((v) => (v?.id === s.id ? null : v))
              if (latest.current.docs.some((d) => d.id === s.id)) latest.current.setActive(s.id)
            }, RELEASE_TIMEOUT_MS)
            return
          }
          setView(null)
          if (wasDetached) latest.current.setActive(s.id) // vuelve a su sitio, activa
          return
        }
        default:
          return
      }
    },
    [later, showStrip, stopListening]
  )

  const detach = useCallback(
    async (s: Session): Promise<void> => {
      s.phase = 'detaching'
      const result = await window.api.tabs.detach({
        docId: s.id,
        // En la ventana nueva será la primera pestaña: el agarre, desde la esquina del contenido.
        grabX: s.spans[0].left + s.grabX,
        grabY: s.tabTop + s.grabY,
        // Si es la única pestaña se mueve la ventana entera: por donde se pulsó.
        pressX: s.startX,
        pressY: s.startY,
        screenX: s.screenX,
        screenY: s.screenY
      })
      if (s.phase !== 'detaching') return
      if (!result.ok || result.data === 'none') {
        if (!result.ok) latest.current.reportError(result.error.message)
        s.phase = 'strip'
        s.noDetach = true
        moveInStrip(s)
      } else if (result.data === 'window') {
        s.phase = 'window'
        setView(null)
        sendMove(s)
      } else {
        s.phase = 'detached'
        s.wasDetached = true
        // Como en Chrome: desaparece de la barra y se activa la de al lado. Con un modo
        // de edición abierto no se cambia (preguntaría por lo no grabado en pleno
        // arrastre): sigue viéndose aquí y lo pendiente se graba al entregarla.
        const docs = latest.current.docs
        const neighbor = docs[s.from + 1] ?? docs[s.from - 1]
        if (neighbor && !latest.current.editMode) latest.current.setActive(neighbor.id)
        setView({ id: s.id, from: s.from, to: s.from, offset: 0, width: s.width, settling: false, detached: true })
        sendMove(s)
      }
      if (s.endRequest) void end(s, s.endRequest.cancelled)
    },
    [end, moveInStrip, sendMove]
  )

  const onMove = useCallback(
    (s: Session) => {
      switch (s.phase) {
        case 'pressed':
          if (!movedEnough(s.clientX - s.startX, s.clientY - s.startY)) return
          // La única pestaña no se reordena: arrastrarla mueve la ventana entera.
          if (latest.current.docs.length < 2) {
            void detach(s)
            return
          }
          s.phase = 'strip'
          // Empieza el arrastre: la ventana de reserva se prepara ya (no con cada clic),
          // para que al sacar la pestaña de la barra aparezca al instante.
          window.api.tabs.prewarm()
          moveInStrip(s)
          return
        case 'strip':
          if (s.noDetach && isOverBar(s.clientX, s.clientY, s.bar)) s.noDetach = false
          if (!s.noDetach && isDetachPoint(s.clientX, s.clientY, s.bar, window.innerWidth)) {
            void detach(s)
            return
          }
          moveInStrip(s)
          return
        case 'detached':
          if (isOverBar(s.clientX, s.clientY, s.bar)) {
            // De vuelta en su barra: se oculta la ventana nueva y sigue el reordenado.
            s.phase = 'strip'
            window.api.tabs.reattach()
            latest.current.setActive(s.id)
            moveInStrip(s)
            return
          }
          sendMove(s)
          return
        case 'window':
          sendMove(s)
          return
        default:
          return // preparando o terminando: la última posición se usa después
      }
    },
    [detach, moveInStrip, sendMove]
  )

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>, id: DocumentId) => {
      if (e.button !== 0 || (e.target as Element).closest('.tab-close')) return
      // Solo hay un puntero: si sigue abierta una sesión es que su «soltar» no llegó (se
      // da por soltada donde iba) y, si una pestaña se estaba asentando, se asienta ya.
      const stale = session.current
      if (stale) {
        stale.unlisten() // sus eventos ya no son suyos; si estaba preparando la ventana, acaba después
        void end(stale, false)
      }
      if (finishSettling.current) flushSync(() => finishSettling.current?.())
      const bar = barRef.current
      if (!bar) return
      const tabs = Array.from(bar.querySelectorAll<HTMLElement>('.tab[data-doc-id]'))
      const from = tabs.findIndex((t) => t.dataset.docId === id)
      if (from === -1) return
      const rects = tabs.map((t) => t.getBoundingClientRect())
      const barRect = bar.getBoundingClientRect()
      const spans = rects.map((r) => ({ left: r.left, right: r.right }))
      const gap = spans.length > 1 ? spans[1].left - spans[0].right : 2
      const element = bar
      // Como en Chrome, la pestaña se activa al pulsarla (también si luego se arrastra).
      latest.current.setActive(id)
      try {
        element.setPointerCapture(e.pointerId)
      } catch {
        /* puntero sin captura (p. ej. un evento sintético) */
      }
      const s: Session = {
        id,
        pointerId: e.pointerId,
        element,
        phase: 'pressed',
        startX: e.clientX,
        startY: e.clientY,
        grabX: e.clientX - rects[from].left,
        grabY: e.clientY - rects[from].top,
        tabTop: rects[from].top,
        from,
        to: from,
        offset: 0,
        width: rects[from].width + gap,
        spans,
        bar: { left: barRect.left, top: barRect.top, right: barRect.right, bottom: barRect.bottom },
        clientX: e.clientX,
        clientY: e.clientY,
        screenX: e.screenX,
        screenY: e.screenY,
        noDetach: false,
        unlisten: () => {},
        wasDetached: false,
        endRequest: null,
        lastSent: 0,
        moveTimer: null
      }
      session.current = s

      const move = (ev: PointerEvent): void => {
        if (ev.pointerId !== s.pointerId) return
        s.clientX = ev.clientX
        s.clientY = ev.clientY
        s.screenX = ev.screenX
        s.screenY = ev.screenY
        onMove(s)
      }
      const up = (ev: PointerEvent): void => {
        if (ev.pointerId === s.pointerId) void end(s, false)
      }
      const cancel = (ev: PointerEvent): void => {
        if (ev.pointerId === s.pointerId) void end(s, true)
      }
      const key = (ev: KeyboardEvent): void => {
        if (ev.key !== 'Escape' || s.phase === 'pressed') return
        ev.preventDefault()
        ev.stopPropagation()
        void end(s, true)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
      window.addEventListener('pointercancel', cancel)
      window.addEventListener('keydown', key, true)
      s.unlisten = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        window.removeEventListener('pointercancel', cancel)
        window.removeEventListener('keydown', key, true)
      }
    },
    [barRef, end, onMove]
  )

  return { view, onPointerDown }
}
