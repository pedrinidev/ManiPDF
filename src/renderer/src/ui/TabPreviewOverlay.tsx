import { useEffect, useState, type JSX, type SyntheticEvent } from 'react'
import { useDocument } from '../state/document.store'
import { useTabPreview } from '../state/tab-preview.context'

/** Como mucho se espera esto (ms) a que el visor pinte antes de quitar la captura. */
const MAX_WAIT_MS = 2000
/** Duración (ms) del desvanecido de la captura. */
const FADE_MS = 120

/**
 * Captura de la ventana de origen sobre esta mientras se arrastra una pestaña fuera
 * de ella (ventana de reserva): así la ventana nueva aparece ya con el documento.
 * Cuando la pestaña llega de verdad y el visor ha pintado una página, se desvanece.
 * La barra de pestañas queda por encima (con la pestaña provisional).
 */
export function TabPreviewOverlay(): JSX.Element | null {
  const { preview, clearPreview } = useTabPreview()
  const { state } = useDocument()
  const hasDocs = state.docs.length > 0
  const [fading, setFading] = useState(false)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)

  useEffect(() => {
    if (!preview || !hasDocs) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    const started = performance.now()
    const check = (): void => {
      if (cancelled) return
      const painted = document.querySelector('.page-wrapper[data-rendered]')
      if (painted || performance.now() - started > MAX_WAIT_MS) {
        setFading(true)
        timer = setTimeout(() => {
          if (cancelled) return
          clearPreview()
          setFading(false)
        }, FADE_MS)
        return
      }
      timer = setTimeout(check, 30)
    }
    check()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [preview, hasDocs, clearPreview])

  if (!preview?.imageUrl) return null

  // A su tamaño real (px de pantalla ÷ densidad), anclada arriba a la izquierda como en
  // la ventana de origen, que tiene el mismo tamaño.
  const onLoad = (e: SyntheticEvent<HTMLImageElement>): void => {
    const dpr = window.devicePixelRatio || 1
    setSize({ width: e.currentTarget.naturalWidth / dpr, height: e.currentTarget.naturalHeight / dpr })
  }
  return (
    <div className={`tab-preview-overlay${fading ? ' fading' : ''}`} aria-hidden="true">
      <img src={preview.imageUrl} alt="" draggable={false} onLoad={onLoad} style={size ?? { visibility: 'hidden' }} />
    </div>
  )
}
