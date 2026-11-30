import { useEffect, useRef, type JSX } from 'react'
import { DocumentProvider, useDocument } from './state/document.store'
import { PdfProvider } from './state/pdf.context'
import { AnnotationsProvider } from './state/annotations.context'
import { SearchProvider } from './state/search.context'
import { RedactProvider } from './state/redact.context'
import { FormBuilderProvider } from './state/formbuilder.context'
import { SeparationsProvider } from './state/separations.context'
import { PagesProvider } from './state/pages.context'
import { NavigationProvider } from './state/navigation.context'
import { MenuBar } from './ui/MenuBar'
import { TabBar } from './ui/TabBar'
import { AnnotationToolbar } from './ui/AnnotationToolbar'
import { RedactBar } from './ui/RedactBar'
import { FormBuilderBar } from './ui/FormBuilderBar'
import { ReadOnlyBanner } from './ui/ReadOnlyBanner'
import { DocumentScroll } from './ui/DocumentScroll'
import { BookmarksPanel } from './views/BookmarksPanel'
import { SeparationPanel } from './views/SeparationPanel'
import { PagesPanel } from './views/PagesPanel'
import { TabPreviewProvider, useTabPreview } from './state/tab-preview.context'
import { TabPreviewOverlay } from './ui/TabPreviewOverlay'

/**
 * PDFs arrastrados a la ventana desde el Finder/Explorador: se abren. (Las pestañas no
 * usan el arrastre del sistema: tienen el suyo, ver `useTabDrag`.)
 */
function DragDropHandler(): null {
  const { openByPath } = useDocument()
  useEffect(() => {
    const onOver = (e: DragEvent): void => e.preventDefault()
    const onDrop = (e: DragEvent): void => {
      e.preventDefault()
      const file = e.dataTransfer?.files?.[0]
      if (file && /\.pdf$/i.test(file.name)) {
        const path = window.api.system.getPathForFile(file)
        if (path) openByPath(path)
      }
    }
    window.addEventListener('dragover', onOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [openByPath])
  return null
}

/**
 * Pestañas que se van a otra ventana o llegan de otra (el main lo coordina): entrega
 * el estado de una pestaña cuando se pide, recibe las que el main le entrega (al
 * soltarlas en su barra o en esta ventana nueva), la quita cuando ya está en la otra
 * ventana y activa la que otra ventana quiso abrir. Una ventana abierta con «Mover a
 * una ventana nueva» la recoge al montar.
 */
function TabTransferHandler(): null {
  const { exportTabState, adoptTab, releaseTab, setActive } = useDocument()
  const { clearDropPreview } = useTabPreview()
  const handlers = useRef({ exportTabState, adoptTab, releaseTab, setActive, clearDropPreview })
  handlers.current = { exportTabState, adoptTab, releaseTab, setActive, clearDropPreview }
  useEffect(() => {
    const offRequest = window.api.tabs.onStateRequest(({ requestId, docId }) => {
      handlers.current.exportTabState(docId).then(
        (state) => window.api.tabs.stateResponse(requestId, state),
        () => window.api.tabs.stateResponse(requestId, null)
      )
    })
    const offAdopt = window.api.tabs.onAdopt(({ transfer, index }) => {
      // La pestaña fantasma se va a la vez que llega la de verdad (sin parpadeo).
      handlers.current.clearDropPreview()
      handlers.current.adoptTab(transfer, index)
    })
    const offReleased = window.api.tabs.onReleased((docId) => handlers.current.releaseTab(docId))
    const offActivate = window.api.tabs.onActivate((docId) => handlers.current.setActive(docId))
    return () => {
      offRequest()
      offAdopt()
      offReleased()
      offActivate()
    }
  }, [])
  useEffect(() => {
    // Sin «cancelar» al desmontar: en desarrollo (StrictMode) el efecto se repite y la
    // pestaña ya recogida se perdería; la segunda llamada devuelve null.
    void window.api.tabs.takeInitial().then((transfer) => {
      if (transfer) adoptTab(transfer)
    })
  }, [adoptTab])
  return null
}

/** Título de la ventana: el documento activo (se ve en el menú Ventana, Mission Control o la barra de tareas). */
function WindowTitle(): null {
  const { state } = useDocument()
  const name = state.doc?.fileName
  useEffect(() => {
    document.title = name ? `${name} — ManiPDF` : 'ManiPDF'
  }, [name])
  return null
}

/** Abre los PDF que el SO pide abrir (doble clic en el Finder/Explorador, "Abrir con"). */
function OpenWithHandler(): null {
  const { openByPath } = useDocument()
  useEffect(() => {
    // Aperturas en curso (mientras la app está abierta).
    const off = window.api.app.onOpenPath((path) => openByPath(path))
    // Cola inicial: PDFs con los que se lanzó la app (marca al renderer como listo).
    void window.api.app.takePendingOpen().then((paths) => paths.forEach((p) => openByPath(p)))
    return off
  }, [openByPath])
  return null
}

/** Al estrenar la app (primera ejecución tras instalar), abre el manual de usuario. */
function FirstRunManual(): null {
  const { openManual } = useDocument()
  useEffect(() => {
    let done = false
    void (async () => {
      if (done) return
      const isFirstRun = await window.api.app.firstRun()
      if (!isFirstRun || done) return
      const path = await window.api.app.manualPath()
      if (path && !done) await openManual(path, true)
    })()
    return () => {
      done = true
    }
  }, [openManual])
  return null
}

/** Banner de error global, no intrusivo. Se cierra con la X o solo a los 5 s. */
function ErrorBanner(): JSX.Element | null {
  const { state, clearError } = useDocument()
  const showing = state.status === 'error' && !!state.error

  // Auto-cierre tras 5 segundos (se reinicia con cada error nuevo).
  useEffect(() => {
    if (!showing) return
    const t = setTimeout(clearError, 5000)
    return () => clearTimeout(t)
  }, [showing, state.error, clearError])

  if (!showing) return null
  return (
    <div className="error-banner">
      <span className="error-banner-text">⚠️ {state.error}</span>
      <button className="error-banner-close" onClick={clearError} title="Cerrar" aria-label="Cerrar aviso">
        ×
      </button>
    </div>
  )
}

export function App(): JSX.Element {
  return (
    <DocumentProvider>
      <TabPreviewProvider>
      <PdfProvider>
        <AnnotationsProvider>
          <SearchProvider>
            <RedactProvider>
              <FormBuilderProvider>
              <SeparationsProvider>
              <PagesProvider>
              <NavigationProvider>
              <div className="app">
                <DragDropHandler />
                <TabTransferHandler />
                <WindowTitle />
                <OpenWithHandler />
                <FirstRunManual />
                <MenuBar />
                <TabBar />
                <AnnotationToolbar />
                <RedactBar />
                <FormBuilderBar />
                <ReadOnlyBanner />
                <ErrorBanner />
                <div className="workspace">
                  <SeparationPanel />
                  <BookmarksPanel />
                  <DocumentScroll />
                  <PagesPanel />
                </div>
                <TabPreviewOverlay />
              </div>
              </NavigationProvider>
              </PagesProvider>
              </SeparationsProvider>
              </FormBuilderProvider>
            </RedactProvider>
          </SearchProvider>
        </AnnotationsProvider>
      </PdfProvider>
      </TabPreviewProvider>
    </DocumentProvider>
  )
}
