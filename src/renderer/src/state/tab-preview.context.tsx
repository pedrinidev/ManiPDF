import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode
} from 'react'
import type { TabDropPreviewDTO } from '@shared/ipc-contract'
import { useDocument } from './document.store'

/**
 * Lo que una ventana enseña de pestañas que aún no son suyas (lo envía el main):
 * - la ventana de reserva, mientras se arrastra una pestaña fuera de otra ventana: la
 *   pestaña provisional y la captura de la ventana de origen (hasta tener la pestaña
 *   de verdad pintada);
 * - la pestaña fantasma en el hueco de la barra donde caería una pestaña arrastrada
 *   desde otra ventana.
 */

/** Pestaña provisional de la ventana de reserva. */
export interface TabPreview {
  fileName: string
  /** URL (blob:) de la captura de la ventana de origen; null hasta tenerla. */
  imageUrl: string | null
}

interface TabPreviewContextValue {
  /** Ventana de reserva aún sin pestañas: no enseña la pantalla de inicio. */
  blank: boolean
  preview: TabPreview | null
  /** Quita la pestaña provisional y su captura (la pestaña de verdad ya se ve). */
  clearPreview: () => void
  /** Pestaña arrastrada desde otra ventana sobre la barra de esta. */
  dropPreview: TabDropPreviewDTO | null
  /** Quita la pestaña fantasma (la pestaña de verdad acaba de llegar). */
  clearDropPreview: () => void
}

const TabPreviewContext = createContext<TabPreviewContextValue | null>(null)

/** ¿Esta ventana se creó como reserva? Lo indica el main en la URL. */
const STARTED_AS_SPARE = new URLSearchParams(window.location.search).has('spare')

export function TabPreviewProvider({ children }: { children: ReactNode }): JSX.Element {
  const { state } = useDocument()
  const hasDocs = state.docs.length > 0
  const [preview, setPreview] = useState<TabPreview | null>(null)
  const [dropPreview, setDropPreview] = useState<TabDropPreviewDTO | null>(null)
  // Deja de ser reserva en cuanto tiene una pestaña (y ya no vuelve a serlo).
  const [spare, setSpare] = useState(STARTED_AS_SPARE)
  useEffect(() => {
    if (hasDocs) setSpare(false)
  }, [hasDocs])

  // La URL de la captura se libera al sustituirla o quitarla.
  const imageUrl = useRef<string | null>(null)
  const setImageUrl = useCallback((url: string | null) => {
    if (imageUrl.current) URL.revokeObjectURL(imageUrl.current)
    imageUrl.current = url
  }, [])
  const current = useRef<TabPreview | null>(null)
  const show = useCallback((next: TabPreview | null) => {
    current.current = next
    setPreview(next)
  }, [])

  const clearPreview = useCallback(() => {
    setImageUrl(null)
    show(null)
  }, [setImageUrl, show])

  useEffect(() => {
    const offPreview = window.api.tabs.onPreview((next) => {
      if (!next) {
        clearPreview()
        return
      }
      if (next.image) {
        // Copia a un ArrayBuffer propio (el tipo de Blob no acepta buffers compartidos).
        const url = URL.createObjectURL(new Blob([new Uint8Array(next.image)], { type: 'image/jpeg' }))
        setImageUrl(url)
        show({ fileName: next.fileName, imageUrl: url })
        return
      }
      // Sin captura todavía: se conserva la que hubiera de la misma pestaña.
      if (current.current?.fileName === next.fileName) return
      setImageUrl(null)
      show({ fileName: next.fileName, imageUrl: null })
    })
    const offDrop = window.api.tabs.onDropPreview(setDropPreview)
    return () => {
      offPreview()
      offDrop()
      setImageUrl(null)
    }
  }, [clearPreview, setImageUrl, show])

  const clearDropPreview = useCallback(() => setDropPreview(null), [])

  const value = useMemo(
    () => ({ blank: spare && !preview && !hasDocs, preview, clearPreview, dropPreview, clearDropPreview }),
    [spare, preview, hasDocs, clearPreview, dropPreview, clearDropPreview]
  )
  return <TabPreviewContext.Provider value={value}>{children}</TabPreviewContext.Provider>
}

export function useTabPreview(): TabPreviewContextValue {
  const ctx = useContext(TabPreviewContext)
  if (!ctx) throw new Error('useTabPreview debe usarse dentro de <TabPreviewProvider>')
  return ctx
}
