import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type JSX
} from 'react'
import { useDocument } from './document.store'
import { usePdf } from './pdf.context'
import { CURRENT_PAGE_PROBE, scrollToPage, scrollToView } from '../services/navigate'
import { clampPage, pageIndexAt, type ViewPosition } from '../services/navigation-math'

/**
 * Navegación por el documento: qué página se está viendo, saltar a una página,
 * conservar la posición al cambiar el zoom y volver a donde se dejó cada pestaña.
 * Lo usan la barra (ir a página), el panel de miniaturas, los marcadores y los
 * enlaces internos.
 */
interface NavigationContextValue {
  /** Página que se está viendo (1-based). */
  currentPage: number
  /** Nº de páginas del documento visible (0 si no hay). */
  pageCount: number
  goToPage: (page: number) => void
  nextPage: () => void
  prevPage: () => void
  /** El visor registra aquí su contenedor desplazable. */
  registerScrollContainer: (el: HTMLElement | null) => void
}

/** Punto del documento que debe quedar fijo al cambiar el zoom. */
interface ViewAnchor {
  docId: string
  view: ViewPosition
}

/** Salto pedido explícitamente: manda mientras el usuario no vuelva a desplazarse. */
interface PinnedPage {
  docId: string
  page: number
  scrollTop: number
}

const NavigationContext = createContext<NavigationContextValue | null>(null)

export function NavigationProvider({ children }: { children: ReactNode }): JSX.Element {
  const { state, getView, saveView } = useDocument()
  const { pdf } = usePdf()
  const docId = state.doc?.id ?? null
  const zoom = state.zoom
  const pageCount = pdf?.numPages ?? 0

  const [container, setContainer] = useState<HTMLElement | null>(null)
  const [currentPage, setCurrentPage] = useState(1)
  const anchorRef = useRef<ViewAnchor | null>(null)
  const pinnedRef = useRef<PinnedPage | null>(null)
  /** Pestaña recién activada cuya posición falta restaurar (en cuanto su pdf.js esté en el visor). */
  const restoreRef = useRef<string | null>(null)

  /**
   * Recalcula la página actual a partir de la posición de scroll y guarda ese punto
   * (ancla del zoom y posición de la pestaña).
   */
  const measure = useCallback(() => {
    if (!container || !docId) return
    // Hasta restaurar la posición de la pestaña, el visor aún muestra otra cosa:
    // medir ahora guardaría una posición falsa.
    if (restoreRef.current === docId) return
    const wrappers = container.querySelectorAll<HTMLElement>('.page-wrapper')
    const count = wrappers.length
    if (count === 0) return
    const box = container.getBoundingClientRect()
    const probe = box.top + CURRENT_PAGE_PROBE

    let index = pageIndexAt(count, (i) => wrappers[i].getBoundingClientRect(), probe)
    // Tras un salto («ir a página», miniatura…) la página pedida manda aunque no
    // pueda subir hasta arriba (p. ej. la última), hasta que el usuario se desplace.
    const pinned = pinnedRef.current
    if (
      pinned &&
      pinned.docId === docId &&
      pinned.page <= count &&
      Math.abs(container.scrollTop - pinned.scrollTop) < 2
    ) {
      index = pinned.page - 1
    } else {
      pinnedRef.current = null
    }

    const r = wrappers[index].getBoundingClientRect()
    const view: ViewPosition = {
      page: index + 1,
      fraction: r.height > 0 ? Math.min(1, Math.max(0, (probe - r.top) / r.height)) : 0,
      centerX:
        container.scrollWidth > 0
          ? (container.scrollLeft + container.clientWidth / 2) / container.scrollWidth
          : 0.5
    }
    anchorRef.current = { docId, view }
    saveView(docId, view)
    setCurrentPage(index + 1)
  }, [container, docId, saveView])

  // Página actual al desplazarse (como mucho una medición por fotograma).
  useEffect(() => {
    if (!container) return
    let frame = 0
    const onScroll = (): void => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        measure()
      })
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      container.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
    }
  }, [container, measure])

  // Otra pestaña: se olvida el salto y se vuelve a donde se dejó (o a la página 1 si
  // es nueva). La posición se restaura cuando su pdf.js llega al visor (abajo).
  useLayoutEffect(() => {
    const saved = docId ? getView(docId) : null
    restoreRef.current = docId
    anchorRef.current = docId && saved ? { docId, view: saved } : null
    pinnedRef.current = null
    setCurrentPage(saved?.page ?? 1)
  }, [docId, getView])

  // Restaura la posición antes del pintado (las páginas ya tienen su tamaño exacto):
  // la pestaña aparece directamente donde se dejó, con su zoom.
  useLayoutEffect(() => {
    if (!container || !pdf || !docId || restoreRef.current !== docId) return
    const saved = getView(docId)
    if (!saved || !scrollToView(container, saved)) {
      container.scrollTop = 0
      container.scrollLeft = 0
    }
    restoreRef.current = null
    measure()
  }, [container, pdf, docId, getView, measure])

  // Documento cargado o recargado tras editar: medir cuando ya está maquetado.
  useEffect(() => {
    if (!pdf) return
    const frame = requestAnimationFrame(measure)
    return () => cancelAnimationFrame(frame)
  }, [pdf, measure])

  // Al cambiar el zoom se conserva el punto que se estaba viendo. Las páginas ya
  // tienen su nuevo tamaño en este momento (lo fija React a partir de pageSizes),
  // así que basta un ajuste antes de pintar.
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    if (!container || !anchor || anchor.docId !== docId || restoreRef.current === docId) return
    scrollToView(container, anchor.view)
    // Solo debe reaccionar al zoom; el resto (contenedor, documento) se lee en el momento.
  }, [zoom])

  const goToPage = useCallback(
    (page: number) => {
      if (!container || !docId || pageCount === 0) return
      const target = clampPage(page, pageCount)
      if (!scrollToPage(container, target)) return
      pinnedRef.current = { docId, page: target, scrollTop: container.scrollTop }
      measure()
    },
    [container, docId, pageCount, measure]
  )
  const nextPage = useCallback(() => goToPage(currentPage + 1), [goToPage, currentPage])
  const prevPage = useCallback(() => goToPage(currentPage - 1), [goToPage, currentPage])

  const value = useMemo(
    () => ({
      currentPage: pageCount > 0 ? Math.min(currentPage, pageCount) : 0,
      pageCount,
      goToPage,
      nextPage,
      prevPage,
      registerScrollContainer: setContainer
    }),
    [currentPage, pageCount, goToPage, nextPage, prevPage]
  )

  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>
}

export function useNavigation(): NavigationContextValue {
  const ctx = useContext(NavigationContext)
  if (!ctx) throw new Error('useNavigation debe usarse dentro de <NavigationProvider>')
  return ctx
}
