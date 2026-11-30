import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type JSX
} from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { DocumentId } from '@shared/ipc-contract'
import { useDocument } from './document.store'
import { loadPdf, isPasswordError, getPageSizes, type PageSize } from '../services/pdf-renderer'
import { documentClient, ClientError } from '../services/document.client'

/** Bit de permiso de impresión en pdf.js (PermissionFlag.PRINT). */
const PDF_PRINT_FLAG = 0x04

/**
 * Pestañas que no se ven cuyo pdf.js se conserva (las usadas más recientemente):
 * volver a ellas es instantáneo y sin recargar. Las demás se recargan al volver.
 */
const MAX_CACHED_PDFS = 4

/**
 * Y como mucho estos bytes de PDF entre todas ellas (el worker de pdf.js guarda una
 * copia de cada una): con PDFs grandes se guardan menos, para no disparar la memoria.
 */
const MAX_CACHED_BYTES = 256 * 1024 * 1024

/** Tras dejar una pestaña, se libera lo pintado de su pdf.js (imágenes, fuentes). */
const CLEANUP_DELAY_MS = 1000

/**
 * Carga la instancia pdf.js del documento activo y la comparte con todas las vistas
 * (visor + miniaturas). Se recarga cuando cambian los bytes (al editar páginas) y
 * destruye la anterior para no fugar memoria. Al cambiar de pestaña se conserva la
 * de la pestaña que se deja: al volver se ve al instante, en el mismo sitio.
 *
 * Si el PDF está cifrado, pdf.js pide contraseña: lo exponemos con `needsPassword`
 * y `submitPassword` para que el visor muestre un campo y reintente.
 */
interface PdfContextValue {
  pdf: PDFDocumentProxy | null
  /**
   * Tamaño de cada página (puntos, escala 1, CropBox y rotación aplicados). Se
   * publica junto con `pdf`: si hay `pdf`, hay tamaños.
   */
  pageSizes: PageSize[] | null
  /**
   * Revisión del documento de la que se cargó `pdf`. Tras una edición, el visor
   * sigue mostrando la versión anterior hasta que carga la nueva: las operaciones
   * que rasterizan con `pdf` deben enviar ESTA revisión (y no la del store) para
   * que el proceso principal detecte que lo rasterizado ya no es lo actual.
   */
  revision: number | null
  loading: boolean
  error: string | null
  /** El documento está cifrado y hace falta una contraseña para abrirlo. */
  needsPassword: boolean
  /** Mensaje cuando la contraseña introducida es incorrecta. */
  passwordError: string | null
  /** false si el documento prohíbe imprimir (permisos del PDF). */
  printingAllowed: boolean
  /** Reintenta la apertura con la contraseña indicada. */
  submitPassword: (password: string) => void
}

const PdfContext = createContext<PdfContextValue | null>(null)

interface InternalPdfState {
  /** Documento al que corresponde este estado (null = ninguno). */
  docId: DocumentId | null
  /** Bytes de los que se cargó `pdf` (si el documento cambió, hay que recargar). */
  source: Uint8Array | null
  pdf: PDFDocumentProxy | null
  pageSizes: PageSize[] | null
  revision: number | null
  loading: boolean
  error: string | null
  needsPassword: boolean
  passwordError: string | null
  printingAllowed: boolean
}

const EMPTY: InternalPdfState = {
  docId: null,
  source: null,
  pdf: null,
  pageSizes: null,
  revision: null,
  loading: false,
  error: null,
  needsPassword: false,
  passwordError: null,
  printingAllowed: true
}

/** Pestaña cuyo pdf.js aún no está listo. */
const LOADING: InternalPdfState = { ...EMPTY, loading: true }

export function PdfProvider({ children }: { children: ReactNode }): JSX.Element {
  const { state, replaceDoc, reportError } = useDocument()
  const doc = state.doc
  const [value, setValue] = useState<InternalPdfState>(EMPTY)
  // Último estado publicado, para guardarlo al dejar la pestaña.
  const valueRef = useRef(value)
  valueRef.current = value
  const currentPdf = useRef<PDFDocumentProxy | null>(null)
  const currentDocId = useRef<string | null>(null)
  // Identifica el intento de carga vigente: invalida resultados que lleguen tarde
  // (cambios de documento o reintentos de contraseña).
  const attempt = useRef(0)
  // Bytes del documento actual, para reintentar con contraseña, y su revisión.
  const dataRef = useRef<Uint8Array | null>(null)
  const revisionRef = useRef<number | null>(null)
  // Restricción de impresión recordada por documento: tras descifrar, el PDF en
  // memoria ya no tiene permisos, así que conservamos los leídos al introducir la
  // contraseña.
  const restrictionRef = useRef<Record<string, boolean>>({})
  // pdf.js de las pestañas que no se ven (ver MAX_CACHED_PDFS), de la más antigua a
  // la más reciente.
  const cacheRef = useRef(new Map<DocumentId, InternalPdfState>())
  const openIds = new Set(state.docs.map((d) => d.id))
  const openIdsRef = useRef(openIds)
  openIdsRef.current = openIds

  const runLoad = useCallback((data: Uint8Array, password?: string) => {
    const myAttempt = ++attempt.current
    const docId = currentDocId.current
    const revision = revisionRef.current
    setValue((v) => ({ ...v, loading: true, error: null, needsPassword: false }))

    loadPdf(data, password)
      .then(async (p) => {
        if (myAttempt !== attempt.current) {
          p.destroy()
          return
        }
        // Permiso de impresión: si lo recordamos (doc descifrado) lo usamos; si no,
        // lo leemos del propio PDF (cubre PDFs restringidos sin contraseña).
        let printingAllowed = true
        try {
          const remembered = docId ? restrictionRef.current[docId] : undefined
          if (remembered !== undefined) {
            printingAllowed = remembered
          } else {
            const perms = await p.getPermissions()
            printingAllowed = perms === null || perms.includes(PDF_PRINT_FLAG)
          }
        } catch {
          /* sin info de permisos: se permite por defecto */
        }
        // Tamaños de página ANTES de publicar: el visor reserva cada hueco desde el
        // primer pintado (sin saltos de maquetación al hacer zoom o ir a una página).
        const pageSizes = await getPageSizes(p)
        if (myAttempt !== attempt.current) {
          p.destroy()
          return
        }
        const prev = currentPdf.current
        currentPdf.current = p
        setValue({
          docId,
          source: data,
          pdf: p,
          pageSizes,
          revision,
          loading: false,
          error: null,
          needsPassword: false,
          passwordError: null,
          printingAllowed
        })
        if (prev && prev !== p) prev.destroy()
      })
      .catch((err) => {
        if (myAttempt !== attempt.current) return
        const pw = isPasswordError(err)
        if (pw) {
          setValue({
            ...EMPTY,
            docId,
            needsPassword: true,
            passwordError: pw === 'wrong' ? 'Contraseña incorrecta. Inténtalo de nuevo.' : null
          })
          return
        }
        setValue({ ...EMPTY, docId, error: err instanceof Error ? err.message : 'Error al renderizar' })
      })
  }, [])

  /**
   * Guarda el pdf.js de la pestaña que se deja para volver a ella sin recargar (si
   * sigue abierta; si no, se destruye). Pasado un momento libera lo pintado.
   */
  const stash = useCallback((leaving: InternalPdfState) => {
    const { docId, pdf } = leaving
    if (!docId || !pdf) return
    if (!openIdsRef.current.has(docId)) {
      pdf.destroy()
      return
    }
    const cache = cacheRef.current
    cache.delete(docId)
    cache.set(docId, { ...leaving, loading: false })
    let bytes = 0
    for (const entry of cache.values()) bytes += entry.source?.byteLength ?? 0
    // Fuera las más antiguas hasta quedar dentro de los límites (de nº y de bytes).
    for (const [id, entry] of cache) {
      if (cache.size <= MAX_CACHED_PDFS && bytes <= MAX_CACHED_BYTES) break
      cache.delete(id)
      bytes -= entry.source?.byteLength ?? 0
      entry.pdf?.destroy()
    }
    setTimeout(() => {
      // Solo si sigue sin verse (si se volvió a la pestaña, se está pintando).
      if (cacheRef.current.get(docId)?.pdf === pdf) pdf.cleanup().catch(() => {})
    }, CLEANUP_DELAY_MS)
  }, [])

  // Antes del pintado: al cambiar de pestaña, la nueva se muestra ya en este
  // fotograma si su pdf.js estaba guardado (y la navegación la deja donde estaba).
  useLayoutEffect(() => {
    if (!doc) {
      attempt.current++ // invalida cualquier carga en curso
      stash(valueRef.current)
      currentPdf.current = null
      currentDocId.current = null
      dataRef.current = null
      revisionRef.current = null
      setValue(EMPTY)
      return
    }

    if (doc.id === currentDocId.current) {
      // Mismo documento recargado (p. ej. tras editar): se sigue viendo el render
      // anterior mientras carga el nuevo → sin parpadeo.
      dataRef.current = doc.data
      revisionRef.current = doc.revision
      runLoad(doc.data)
      return
    }

    // Otra pestaña: se guarda la que se deja y se recupera la suya si está al día.
    attempt.current++ // una carga en curso de la pestaña anterior ya no se publica
    stash(valueRef.current)
    currentDocId.current = doc.id
    dataRef.current = doc.data
    revisionRef.current = doc.revision
    const cached = cacheRef.current.get(doc.id)
    cacheRef.current.delete(doc.id)
    if (cached && cached.source === doc.data) {
      currentPdf.current = cached.pdf
      setValue(cached)
      return
    }
    cached?.pdf?.destroy()
    currentPdf.current = null
    setValue({ ...EMPTY, docId: doc.id, loading: true })
    runLoad(doc.data)
  }, [doc?.id, doc?.data, runLoad, stash])

  // Pestañas cerradas: fuera de la caché.
  const openKey = state.docs.map((d) => d.id).join('|')
  useEffect(() => {
    for (const [id, entry] of cacheRef.current) {
      if (openIdsRef.current.has(id)) continue
      cacheRef.current.delete(id)
      entry.pdf?.destroy()
    }
  }, [openKey])

  // Al desmontar (cerrar la ventana) se libera todo.
  useEffect(
    () => () => {
      for (const entry of cacheRef.current.values()) entry.pdf?.destroy()
      cacheRef.current.clear()
      currentPdf.current?.destroy()
    },
    []
  )

  const submitPassword = useCallback(
    async (password: string) => {
      const docId = currentDocId.current
      const data = dataRef.current
      if (!docId || !data) return
      setValue((v) => ({ ...v, loading: true, error: null, needsPassword: false }))

      // 1) Verifica la contraseña y LEE los permisos con pdf.js (fiable). Si es
      //    incorrecta, pdf.js lanza PasswordException.
      let printingAllowed = true
      let verified = false
      // Si mientras tanto se cambió de pestaña, el resultado ya no se publica.
      const stillCurrent = (): boolean => currentDocId.current === docId
      try {
        const verify = await loadPdf(data, password)
        verified = true
        const perms = await verify.getPermissions()
        printingAllowed = perms === null || perms.includes(PDF_PRINT_FLAG)
        verify.destroy()
      } catch (err) {
        if (!stillCurrent()) return
        if (isPasswordError(err)) {
          setValue({
            ...EMPTY,
            docId,
            needsPassword: true,
            passwordError: 'Contraseña incorrecta. Inténtalo de nuevo.'
          })
          return
        }
        /* otro error al leer permisos: seguimos e intentamos descifrar igualmente */
      }

      // Recordamos la restricción: tras descifrar, el PDF ya no la lleva.
      restrictionRef.current[docId] = printingAllowed

      // 2) Descifra (Ghostscript) para poder EDITAR; al reemplazar los bytes, el
      //    efecto recarga el PDF descifrado (y runLoad usará la restricción recordada).
      try {
        const decrypted = await documentClient.unlock(docId, password)
        replaceDoc(decrypted)
      } catch (err) {
        if (!stillCurrent()) return
        // La contraseña es buena (pdf.js la aceptó) pero no se pudo descifrar para
        // editar: se muestra en solo lectura con pdf.js y se explica el motivo. Antes
        // decía «Contraseña incorrecta» aunque fuera correcta.
        if (verified || (err instanceof ClientError && err.code === 'DECRYPT_UNSUPPORTED')) {
          runLoad(data, password)
          reportError(
            `Se abre en solo lectura: no se pudo descifrar para editar (${err instanceof Error ? err.message : 'error desconocido'}).`
          )
          return
        }
        setValue({
          ...EMPTY,
          docId,
          needsPassword: true,
          passwordError: 'Contraseña incorrecta. Inténtalo de nuevo.'
        })
      }
    },
    [runLoad, replaceDoc, reportError]
  )

  // Solo se publica el estado del documento activo: justo al cambiar de pestaña, el
  // anterior no debe verse (ni medirse) con el zoom o la posición de la nueva.
  const visible = !doc ? EMPTY : value.docId === doc.id ? value : LOADING
  const { docId: _docId, source: _source, ...published } = visible
  return <PdfContext.Provider value={{ ...published, submitPassword }}>{children}</PdfContext.Provider>
}

export function usePdf(): PdfContextValue {
  const ctx = useContext(PdfContext)
  if (!ctx) throw new Error('usePdf debe usarse dentro de <PdfProvider>')
  return ctx
}
