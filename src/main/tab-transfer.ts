import type {
  RectDTO,
  TabDetachDTO,
  TabDragEndDTO,
  TabPointDTO,
  TabStateDTO,
  TabStripDTO,
  TabViewDTO,
  WindowDocumentDTO
} from '@shared/ipc-contract'

/**
 * Validación de lo que el renderer envía sobre ventanas y pestañas (lógica pura).
 * Todo lo que llega por IPC se comprueba antes de usarlo o de pasarlo a otra
 * ventana: si no tiene la forma esperada, se descarta (null).
 */

/** Pasos de deshacer/rehacer que pueden viajar con una pestaña (el renderer guarda 30). */
const MAX_SNAPSHOTS = 100
/** Pestañas por ventana que se tienen en cuenta. */
const MAX_DOCUMENTS = 500

/** Punto de agarre máximo dentro de una ventana (px). */
const MAX_GRAB_PX = 10_000

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v))
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200

function parseSnapshots(raw: unknown): Uint8Array[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_SNAPSHOTS) return null
  return raw.every((s) => s instanceof Uint8Array) ? (raw as Uint8Array[]) : null
}

function parseView(raw: unknown): TabViewDTO | null | undefined {
  if (raw === null) return null
  if (typeof raw !== 'object') return undefined
  const { page, fraction, centerX } = raw as Record<string, unknown>
  if (!isFiniteNumber(page) || !isFiniteNumber(fraction) || !isFiniteNumber(centerX)) return undefined
  return {
    page: Math.max(1, Math.round(page)),
    fraction: Math.min(1, Math.max(0, fraction)),
    centerX: Math.min(1, Math.max(0, centerX))
  }
}

/** Estado de una pestaña que se mueve a otra ventana, o null si no es válido. */
export function parseTabState(raw: unknown): TabStateDTO | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const undo = parseSnapshots(r.undo)
  const redo = parseSnapshots(r.redo)
  const view = parseView(r.view)
  if (!undo || !redo || view === undefined) return null
  if (!isFiniteNumber(r.zoom) || r.zoom <= 0 || r.zoom > 100) return null
  if (typeof r.firstRunManual !== 'boolean') return null
  return { undo, redo, zoom: r.zoom, view, firstRunManual: r.firstRunManual }
}

/** Posición del puntero en la pantalla, o null si no es válida. */
export function parseTabPoint(raw: unknown): TabPointDTO | null {
  if (!raw || typeof raw !== 'object') return null
  const { screenX, screenY } = raw as Record<string, unknown>
  if (!isFiniteNumber(screenX) || !isFiniteNumber(screenY)) return null
  return { screenX, screenY }
}

/** Pestaña que sale de la barra de su ventana, o null si no es válida. */
export function parseTabDetach(raw: unknown): TabDetachDTO | null {
  const point = parseTabPoint(raw)
  if (!point) return null
  const { docId, grabX, grabY, pressX, pressY } = raw as Record<string, unknown>
  if (!isId(docId) || ![grabX, grabY, pressX, pressY].every(isFiniteNumber)) return null
  // Los puntos de agarre están dentro de la ventana.
  const inWindow = (v: unknown): number => clamp(v as number, 0, MAX_GRAB_PX)
  return {
    docId,
    grabX: inWindow(grabX),
    grabY: inWindow(grabY),
    pressX: inWindow(pressX),
    pressY: inWindow(pressY),
    ...point
  }
}

/** Fin del arrastre de una pestaña, o null si no es válido. */
export function parseTabDragEnd(raw: unknown): TabDragEndDTO | null {
  const point = parseTabPoint(raw)
  if (!point) return null
  const { cancelled } = raw as Record<string, unknown>
  if (typeof cancelled !== 'boolean') return null
  return { cancelled, ...point }
}

function parseRect(raw: unknown): RectDTO | null {
  if (!raw || typeof raw !== 'object') return null
  const { x, y, width, height } = raw as Record<string, unknown>
  if (![x, y, width, height].every(isFiniteNumber)) return null
  if ((width as number) < 0 || (height as number) < 0) return null
  return { x: x as number, y: y as number, width: width as number, height: height as number }
}

/** Barra de pestañas de una ventana, o null si no es válida. */
export function parseTabStrip(raw: unknown): TabStripDTO | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const bar = r.bar === null ? null : parseRect(r.bar)
  if (bar === null && r.bar !== null) return null
  if (!Array.isArray(r.tabs) || r.tabs.length > MAX_DOCUMENTS) return null
  const tabs: TabStripDTO['tabs'] = []
  for (const t of r.tabs) {
    if (!t || typeof t !== 'object') return null
    const { left, right } = t as Record<string, unknown>
    if (!isFiniteNumber(left) || !isFiniteNumber(right) || right < left) return null
    tabs.push({ left, right })
  }
  return { bar, tabs }
}

/** Documentos de una ventana (id y ruta), o null si la lista no es válida. */
export function parseWindowDocuments(raw: unknown): WindowDocumentDTO[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_DOCUMENTS) return null
  const docs: WindowDocumentDTO[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null
    const { id, filePath, fileName } = item as Record<string, unknown>
    if (!isId(id) || (filePath !== null && typeof filePath !== 'string')) return null
    if (typeof fileName !== 'string' || fileName.length > 1000) return null
    docs.push({ id, filePath, fileName })
  }
  return docs
}
