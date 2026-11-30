import { randomUUID } from 'node:crypto'
import {
  app,
  BrowserWindow,
  dialog,
  screen,
  shell,
  type BrowserWindowConstructorOptions,
  type Event,
  type WebContents
} from 'electron'
import type {
  DocumentId,
  OpenDocumentDTO,
  TabAdoptDTO,
  TabDragOutcome,
  TabDropPreviewDTO,
  TabPointDTO,
  TabPreviewDTO,
  TabStateDTO,
  TabStripDTO,
  TabTransferDTO,
  WindowDocumentDTO
} from '@shared/ipc-contract'
import { cascadeBounds, keepReachable, stripAt, type Point, type Rect, type StripTarget } from './window-geometry'
import {
  parseTabDetach,
  parseTabDragEnd,
  parseTabPoint,
  parseTabState,
  parseTabStrip,
  parseWindowDocuments
} from './tab-transfer'

/** Si el renderer no confirma la petición de cierre en este tiempo (colgado), aviso nativo. */
const CLOSE_ACK_TIMEOUT_MS = 2000
/** Tiempo máximo para que la ventana de origen entregue el estado de una pestaña. */
const TAB_STATE_TIMEOUT_MS = 30_000
/** Tiempo máximo para que la ventana destino muestre la pestaña (si no, sigue en el origen). */
const ADOPT_TIMEOUT_MS = 30_000
/** La ventana de reserva se destruye tras este tiempo sin usarse (libera su memoria). */
const SPARE_IDLE_MS = 30_000
/** Calidad JPEG de la captura que enseña la ventana nueva mientras se arrastra. */
const PREVIEW_JPEG_QUALITY = 85

export interface WindowManagerOptions {
  /** Ruta del preload. */
  preload: string
  /** URL del servidor de desarrollo de electron-vite (null: se carga `rendererFile`). */
  rendererUrl: string | null
  /** index.html de la interfaz compilada. */
  rendererFile: string
  /** Estado actual de un documento en el main (tras las operaciones que tenga en curso). */
  describeDocument: (id: DocumentId) => Promise<OpenDocumentDTO>
  /** Cierra documentos que ya no están en ninguna ventana. */
  closeDocuments: (ids: DocumentId[]) => void
}

/** Cierre de una ventana con cambios: el renderer pregunta documento a documento. */
interface CloseRequest {
  /** El renderer recibió la petición. */
  acked: boolean
  /** El cierre viene de salir de la app (Cmd+Q): al terminar, se sale. */
  quitAfter: boolean
}

interface WindowState {
  window: BrowserWindow
  /** Id del webContents (identifica la ventana en el IPC). */
  id: number
  /** El renderer ya montó y escucha aperturas (`app:take-pending-open`). */
  ready: boolean
  /** Hay cambios sin guardar (lo informa el renderer). */
  dirty: boolean
  /** Pestañas de la ventana, en orden (las informa el renderer). */
  documents: WindowDocumentDTO[]
  closeRequest: CloseRequest | null
  /** El cierre ya está resuelto: el siguiente 'close' no vuelve a preguntar. */
  closeApproved: boolean
  /** Pestaña con la que se abrió la ventana (al separarla de otra), hasta que la recoja. */
  initialTab: TabTransferDTO | null
  /** Ventana de reserva: oculta y ya cargada, para separar una pestaña al instante. */
  spare: boolean
  /** Su interfaz ya escucha los mensajes de pestañas (llamó a `tabs:take-initial`). */
  tabsReady: boolean
  /** Mensajes de pestañas a la espera de que su interfaz los escuche. */
  pendingTabs: { channel: string; payload: unknown }[]
  /** Su barra de pestañas (la informa el renderer), para soltar pestañas en ella. */
  strip: TabStripDTO | null
}

/** Pestaña que se arrastra fuera de la barra de su ventana. */
interface DragSession {
  sourceId: number
  docId: DocumentId
  fileName: string
  /**
   * `detached`: la sigue la ventana de reserva; `window`: era la única pestaña y se mueve
   * su ventana; `strip`: volvió a la barra de su ventana (la reserva espera oculta).
   */
  mode: 'detached' | 'window' | 'strip'
  /** Ventana que sigue al puntero. */
  moving: WindowState | null
  /** Punto del puntero dentro de esa ventana (desde su esquina exterior). */
  grab: Point
  /** Dónde estaba la ventana movida (modo `window`), para volver con Esc. */
  origin: Rect | null
  /** Barra señalada (ventana y hueco), si la hay. */
  target: { id: number; index: number } | null
}

/** Pestaña entregada a otra ventana, a la espera de que la muestre. */
interface PendingAdoption {
  sourceId: number
  targetId: number
  timer: NodeJS.Timeout
}

/** Petición a una ventana del estado de una de sus pestañas. */
interface StateRequest {
  sourceId: number
  resolve: (state: TabStateDTO) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

/**
 * Ventanas de la app. Cada una tiene sus pestañas (el renderer las gestiona) y el
 * main sabe cuáles son, para:
 * - enviar a la última ventana usada los PDF que pide abrir el sistema;
 * - preguntar por los cambios sin guardar al cerrar CADA ventana (y al salir);
 * - mover pestañas entre ventanas: arrastrándolas (como en Chrome: la ventana nueva
 *   aparece al sacar la pestaña de la barra y sigue al puntero; sobre la barra de otra
 *   ventana, se une a ella) o con «Mover a una ventana nueva». El documento no se mueve
 *   (vive en el main); viaja su estado en la interfaz: historial, zoom y posición;
 * - no abrir dos veces el mismo archivo en dos ventanas;
 * - cerrar los documentos de una ventana cuando esta se cierra.
 */
export class WindowManager {
  private readonly states = new Map<number, WindowState>()
  /** Ventanas de la más a la menos recientemente enfocada (sin la de reserva). */
  private focusOrder: number[] = []
  /** PDFs pendientes de abrir (recibidos antes de que haya una interfaz lista). */
  private readonly pendingOpen: string[] = []
  /** Se pidió salir de la app: al resolver el cierre de una ventana con cambios, se sigue saliendo. */
  private quitting = false
  private drag: DragSession | null = null
  /** Ventana de reserva (como mucho una): se prepara al pulsar una pestaña. */
  private spare: WindowState | null = null
  private spareTimer: NodeJS.Timeout | null = null
  /** Pestañas que se están moviendo (no se pueden mover dos veces a la vez). */
  private readonly inFlight = new Set<DocumentId>()
  private readonly adoptions = new Map<DocumentId, PendingAdoption>()
  private readonly stateRequests = new Map<string, StateRequest>()

  constructor(private readonly options: WindowManagerOptions) {}

  /** Crea una ventana; con `initialTab`, se abre con esa pestaña (separada de otra). */
  create(options: { bounds?: Rect; initialTab?: TabTransferDTO } = {}): BrowserWindow {
    return this.createWindow(options).window
  }

  private createWindow(options: { bounds?: Rect; initialTab?: TabTransferDTO; spare?: boolean }): WindowState {
    const spare = options.spare === true
    const window = new BrowserWindow({
      ...this.windowOptions(),
      ...(options.bounds ?? {}),
      // La de reserva no aparece en el menú Ventana de macOS mientras espera.
      ...(spare ? { excludedFromShownWindowsMenu: true } : {})
    })
    const id = window.webContents.id
    const state: WindowState = {
      window,
      id,
      ready: false,
      dirty: false,
      documents: [],
      closeRequest: null,
      closeApproved: false,
      initialTab: options.initialTab ?? null,
      spare,
      tabsReady: false,
      pendingTabs: [],
      strip: null
    }
    this.states.set(id, state)
    if (!spare) this.focusOrder.push(id)

    window.on('ready-to-show', () => {
      if (!state.spare) this.present(window)
    })
    window.on('focus', () => {
      if (!state.spare) this.focusOrder = [id, ...this.focusOrder.filter((x) => x !== id)]
    })

    // La interfaz no usa el zoom de Chromium (el visor tiene el suyo). Chromium lo
    // guarda entre sesiones y en versiones anteriores Cmd +/− lo activaba: se anula
    // al cargar para que nadie se quede con la interfaz ampliada y borrosa.
    window.webContents.on('did-finish-load', () => window.webContents.setZoomLevel(0))

    // Cerrar con cambios sin guardar: el renderer pregunta por cada documento con el
    // mismo diálogo que al cerrar una pestaña, que SÍ ofrece «Guardar».
    window.on('close', (event) => this.onClose(state, event))

    // Los enlaces externos se abren en el navegador del sistema, no en la app (solo
    // http/https/mailto: un PDF malicioso no puede lanzar file: u otros protocolos).
    window.webContents.setWindowOpenHandler((details) => {
      if (isSafeExternalUrl(details.url)) void shell.openExternal(details.url)
      return { action: 'deny' }
    })
    // La ventana nunca navega fuera de la interfaz (un enlace o un archivo soltado no
    // debe sustituirla por otra página con acceso a window.api).
    window.webContents.on('will-navigate', (event, url) => {
      if (url !== window.webContents.getURL()) event.preventDefault()
    })
    window.on('closed', () => this.onClosed(state))

    // La de reserva lo sabe por la URL: no enseña la pantalla de inicio mientras espera.
    if (this.options.rendererUrl) {
      const url = new URL(this.options.rendererUrl)
      if (spare) url.searchParams.set('spare', '1')
      void window.loadURL(url.toString())
    } else {
      void window.loadFile(this.options.rendererFile, spare ? { query: { spare: '1' } } : undefined)
    }
    return state
  }

  /** Opciones de cada ventana (los tests las amplían, p. ej. para pintar fuera de pantalla). */
  protected windowOptions(): BrowserWindowConstructorOptions {
    return {
      width: 1280,
      height: 800,
      minWidth: 900,
      minHeight: 600,
      show: false,
      backgroundColor: '#1e1e22',
      title: 'ManiPDF',
      // En macOS, integramos la barra de menú en la barra de título (semáforo sobre el
      // contenido, con margen) en vez de una barra nativa separada.
      ...(process.platform === 'darwin'
        ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 14 } }
        : {}),
      webPreferences: {
        preload: this.options.preload,
        // El preload solo usa módulos permitidos en el sandbox (contextBridge,
        // ipcRenderer, webUtils): el renderer, que procesa PDFs no confiables, queda
        // aislado del sistema.
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    }
  }

  /** Muestra la ventana cuando ya tiene contenido. */
  protected present(window: BrowserWindow): void {
    window.show()
  }

  /** Muestra la ventana que sigue al puntero sin quitarle el foco a la de origen. */
  protected reveal(window: BrowserWindow): void {
    window.showInactive()
  }

  /**
   * Posición del puntero durante el arrastre. Si se mueve la propia ventana de origen,
   * sus eventos llegan calculados con la posición anterior de la ventana (temblaría):
   * entonces se usa el puntero del sistema. Si no, las coordenadas del evento son exactas.
   */
  protected cursorPoint(reported: TabPointDTO, windowMoving: boolean): Point {
    if (windowMoving) {
      const point = screen.getCursorScreenPoint()
      if (point.x !== 0 || point.y !== 0) return point
    }
    return { x: reported.screenX, y: reported.screenY }
  }

  /** ¿La ventana se ve (puede recibir una pestaña arrastrada)? */
  protected isOnScreen(window: BrowserWindow): boolean {
    return window.isVisible() && !window.isMinimized()
  }

  /** Captura de la ventana (JPEG) que enseña la ventana nueva mientras se arrastra. */
  protected async captureWindow(window: BrowserWindow): Promise<Uint8Array | null> {
    try {
      const image = await window.webContents.capturePage()
      if (image.isEmpty()) return null
      const jpeg = image.toJPEG(PREVIEW_JPEG_QUALITY)
      return new Uint8Array(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength)
    } catch {
      return null // sin captura, la ventana enseña la pestaña y se completa al soltar
    }
  }

  /** Abre un PDF en la última ventana usada; si aún no hay ninguna lista, queda en cola. */
  openPath(path: string): void {
    const target = this.lastFocused(true)
    if (target) {
      target.window.webContents.send('app:open-path', path)
      bringToFront(target.window)
      return
    }
    this.pendingOpen.push(path)
    // macOS: la app sigue abierta sin ventanas. Abrir un PDF desde Finder crea una
    // ventana (que recoge la cola).
    if (app.isReady() && this.windowCount === 0) this.create()
  }

  /** Trae al frente la última ventana usada (p. ej. al lanzar la app otra vez). */
  focusLast(): void {
    const target = this.lastFocused(false)
    if (target) bringToFront(target.window)
  }

  /** Se pidió salir de la app (Cmd+Q, menú, apagado). */
  beginQuit(): void {
    this.quitting = true
  }

  /** Ventanas abiertas (la de reserva no cuenta). */
  get windowCount(): number {
    let count = 0
    for (const state of this.states.values()) if (!state.spare) count += 1
    return count
  }

  // -- IPC de la ventana (app:*) ------------------------------------------------

  /** El renderer está listo: recoge los PDF en cola (solo la primera ventana que llega). */
  takePendingOpen(sender: WebContents): string[] {
    const state = this.states.get(sender.id)
    if (!state) return []
    state.ready = true
    // La de reserva no recoge los PDF del sistema: aún no es una ventana de verdad.
    return state.spare ? [] : this.pendingOpen.splice(0)
  }

  setDirty(sender: WebContents, dirty: boolean): void {
    const state = this.states.get(sender.id)
    if (state) state.dirty = dirty
  }

  setDocuments(sender: WebContents, raw: unknown): void {
    const state = this.states.get(sender.id)
    const docs = parseWindowDocuments(raw)
    if (state && docs) state.documents = docs
  }

  /** Si el archivo está abierto en OTRA ventana, la trae al frente con esa pestaña activa. */
  focusDocument(sender: WebContents, filePath: unknown): boolean {
    if (typeof filePath !== 'string' || !filePath) return false
    for (const state of this.states.values()) {
      if (state.id === sender.id) continue
      const doc = state.documents.find((d) => d.filePath === filePath)
      if (!doc) continue
      state.window.webContents.send('tabs:activate', doc.id)
      bringToFront(state.window)
      return true
    }
    return false
  }

  /** Ventana nueva vacía, en cascada respecto a la que la pide. */
  newWindow(sender: WebContents): void {
    const from = this.states.get(sender.id)
    this.create({ bounds: from ? this.cascadeFrom(from.window) : undefined })
  }

  closeRequestAck(sender: WebContents): void {
    const request = this.states.get(sender.id)?.closeRequest
    if (request) request.acked = true
  }

  closeRequestDone(sender: WebContents, approved: boolean): void {
    const state = this.states.get(sender.id)
    const request = state?.closeRequest
    if (!state || !request) return
    state.closeRequest = null
    if (approved) this.finishClose(state, request.quitAfter)
    else this.quitting = false // se canceló: ya no se sale de la app
  }

  // -- Pestañas entre ventanas (tabs:*) ------------------------------------------

  /** Empezó a arrastrarse una pestaña que se puede separar: que la reserva esté lista. */
  prewarm(sender: WebContents): void {
    const state = this.states.get(sender.id)
    if (!state || state.spare || state.documents.length < 2) return
    this.ensureSpare()
  }

  /** Geometría de la barra de pestañas de la ventana `sender`. */
  reportStrip(sender: WebContents, raw: unknown): void {
    const state = this.states.get(sender.id)
    const strip = parseTabStrip(raw)
    if (state && strip) state.strip = strip
  }

  /**
   * La pestaña arrastrada sale de la barra de su ventana. Con más pestañas, la ventana
   * de reserva aparece bajo el puntero con la pestaña y la captura de la de origen
   * (`detached`); si era la única, se arrastra la ventana entera (`window`; en pantalla
   * completa no se puede: `none`). Resuelve cuando la captura ya está hecha: hasta
   * entonces el origen sigue enseñando la pestaña.
   */
  async detach(sender: WebContents, raw: unknown): Promise<'detached' | 'window' | 'none'> {
    const info = parseTabDetach(raw)
    const source = this.states.get(sender.id)
    if (!info || !source || source.spare) throw new Error('Arrastre de pestaña no válido')
    const doc = source.documents.find((d) => d.id === info.docId)
    if (!doc) throw new Error('La pestaña ya no está en esta ventana')
    if (this.inFlight.has(doc.id)) throw new Error('La pestaña ya se está moviendo')

    const current = this.drag
    if (current?.sourceId === source.id && current.docId === doc.id && current.mode === 'strip' && current.moving) {
      // Vuelve a salir de la barra en el mismo arrastre: reaparece la misma ventana.
      current.mode = 'detached'
      this.moveTo(current, this.cursorPoint(info, false))
      this.reveal(current.moving.window)
      return 'detached'
    }
    if (current) this.cancelDrag(current)

    const window = source.window
    if (source.documents.length < 2) {
      if (window.isFullScreen()) return 'none'
      if (window.isMaximized()) window.unmaximize()
      const bounds = window.getBounds()
      const content = window.getContentBounds()
      this.drag = {
        sourceId: source.id,
        docId: doc.id,
        fileName: doc.fileName,
        mode: 'window',
        moving: source,
        // El punto por el que se pulsó la pestaña sigue bajo el puntero (no se queda atrás).
        grab: { x: info.pressX + content.x - bounds.x, y: info.pressY + content.y - bounds.y },
        origin: bounds,
        target: null
      }
      return 'window'
    }

    const spare = this.ensureSpare()
    const frame = window.getBounds()
    const content = window.getContentBounds()
    const size = window.getNormalBounds()
    const session: DragSession = {
      sourceId: source.id,
      docId: doc.id,
      fileName: doc.fileName,
      mode: 'detached',
      moving: spare,
      // El agarre llega desde la esquina del contenido; la ventana se coloca por la exterior.
      grab: { x: info.grabX + content.x - frame.x, y: info.grabY + content.y - frame.y },
      origin: null,
      target: null
    }
    this.drag = session
    const point = this.cursorPoint(info, false)
    spare.window.setBounds({
      x: Math.round(point.x - session.grab.x),
      y: Math.round(point.y - session.grab.y),
      width: size.width,
      height: size.height
    })
    this.sendTabs(spare, 'tabs:preview', { fileName: doc.fileName, image: null } satisfies TabPreviewDTO)
    const image = await this.captureWindow(window)
    if (this.drag !== session) return 'detached' // acabó (o se canceló) mientras tanto
    if (image) this.sendTabs(spare, 'tabs:preview', { fileName: doc.fileName, image } satisfies TabPreviewDTO)
    if (session.mode === 'detached') this.reveal(spare.window)
    return 'detached'
  }

  /** El puntero se movió con la pestaña fuera de su barra: la ventana lo sigue. */
  dragMove(sender: WebContents, raw: unknown): void {
    const drag = this.drag
    const point = parseTabPoint(raw)
    if (!drag || !point || drag.sourceId !== sender.id || drag.mode === 'strip') return
    this.moveTo(drag, this.cursorPoint(point, drag.mode === 'window'))
  }

  /** La pestaña vuelve a la barra de su ventana: se oculta la ventana que la seguía. */
  reattach(sender: WebContents): void {
    const drag = this.drag
    if (!drag || drag.sourceId !== sender.id || drag.mode !== 'detached') return
    drag.mode = 'strip'
    this.setTarget(drag, null)
    const window = drag.moving?.window
    if (window && !window.isDestroyed()) window.hide()
  }

  /**
   * Se soltó (o se canceló con Esc) la pestaña separada de su barra. Sobre la barra de
   * otra ventana, pasa a ella; fuera de toda barra, se queda en la ventana que la seguía
   * (o, si era la única, su ventana se queda donde se soltó).
   */
  async dragEnd(sender: WebContents, raw: unknown): Promise<TabDragOutcome> {
    const info = parseTabDragEnd(raw)
    const drag = this.drag
    if (!info || !drag || drag.sourceId !== sender.id) return 'cancelled'
    // El último movimiento puede no haber llegado (se envían como mucho cada pocos ms):
    // la ventana y el destino se ajustan al punto exacto donde se soltó.
    if (!info.cancelled && drag.mode !== 'strip') this.moveTo(drag, this.cursorPoint(info, drag.mode === 'window'))
    this.drag = null
    const source = this.states.get(drag.sourceId)
    const hit = drag.target
    const target = hit ? this.states.get(hit.id) : undefined
    // La pestaña fantasma del destino sigue hasta que llega la de verdad (el destino la
    // quita al recibirla); si no va a ningún destino, se quita ya.
    if (!(hit && target) || info.cancelled || drag.mode === 'strip') this.clearDropPreview(drag)
    const moving = drag.moving
    try {
      if (drag.mode === 'window') {
        if (!source || source.window.isDestroyed()) return 'cancelled'
        if (info.cancelled) {
          if (drag.origin) source.window.setBounds(drag.origin)
          source.window.setOpacity(1)
          return 'cancelled'
        }
        if (hit && target) {
          // Se une a la otra ventana; la de origen, vacía, se cierra (invisible hasta entonces).
          await this.transfer(source, drag.docId, target, hit.index, false)
          this.clearDropPreview(drag)
          return 'moved'
        }
        source.window.setOpacity(1)
        this.settle(source.window, info)
        return 'stayed'
      }
      if (drag.mode === 'strip' || info.cancelled || !source) {
        this.parkSpare(moving)
        return 'cancelled'
      }
      if (hit && target) {
        this.parkSpare(moving)
        await this.transfer(source, drag.docId, target, hit.index, false)
        this.clearDropPreview(drag)
        return 'moved'
      }
      // Soltada fuera de toda barra: la ventana que la seguía se queda con ella.
      if (!moving || moving.window.isDestroyed()) {
        await this.detachToNewWindow(source, drag.docId, this.cascadeFrom(source.window))
        return 'moved'
      }
      await this.transfer(source, drag.docId, moving, 0, true)
      this.promote(moving)
      this.settle(moving.window, info)
      bringToFront(moving.window)
      return 'moved'
    } catch (err) {
      // La pestaña sigue en el origen: todo vuelve a como estaba.
      this.clearDropPreview(drag)
      if (drag.mode === 'window') {
        if (source && !source.window.isDestroyed()) source.window.setOpacity(1)
      } else {
        this.parkSpare(moving)
      }
      throw err
    }
  }

  /** «Mover a una ventana nueva» (menú de la pestaña). */
  async moveToNewWindow(sender: WebContents, docId: unknown): Promise<void> {
    const source = this.states.get(sender.id)
    if (!source) throw new Error('Ventana desconocida')
    if (typeof docId !== 'string' || !source.documents.some((d) => d.id === docId)) {
      throw new Error('La pestaña ya no está en esta ventana')
    }
    if (source.documents.length < 2) throw new Error('Es la única pestaña de la ventana')
    await this.detachToNewWindow(source, docId, this.cascadeFrom(source.window))
  }

  /**
   * Pestaña con la que se abrió la ventana `sender` (solo la primera vez). Marca
   * además que su interfaz ya escucha los mensajes de pestañas.
   */
  takeInitial(sender: WebContents): TabTransferDTO | null {
    const state = this.states.get(sender.id)
    if (!state) return null
    if (!state.tabsReady) {
      state.tabsReady = true
      for (const { channel, payload } of state.pendingTabs.splice(0)) {
        state.window.webContents.send(channel, payload)
      }
    }
    const tab = state.initialTab
    state.initialTab = null
    return tab
  }

  /** La ventana destino ya muestra la pestaña: se quita de la de origen. */
  adopted(sender: WebContents, docId: unknown): void {
    if (typeof docId !== 'string') return
    const pending = this.adoptions.get(docId)
    const target = this.states.get(sender.id)
    if (!pending || !target || pending.targetId !== target.id) return
    clearTimeout(pending.timer)
    this.adoptions.delete(docId)
    this.inFlight.delete(docId)

    const source = this.states.get(pending.sourceId)
    const moved = source?.documents.find((d) => d.id === docId) ?? { id: docId, filePath: null, fileName: '' }
    if (!target.documents.some((d) => d.id === docId)) target.documents.push(moved)
    if (!source) return
    source.documents = source.documents.filter((d) => d.id !== docId)
    source.window.webContents.send('tabs:released', docId)
    // Se movió su última pestaña a otra ventana: la de origen se cierra (como en Chrome).
    if (source.documents.length === 0) {
      source.dirty = false
      source.window.close()
    }
  }

  /** Respuesta de una ventana con el estado de una de sus pestañas (ver requestTabState). */
  stateResponse(sender: WebContents, requestId: unknown, raw: unknown): void {
    const request = typeof requestId === 'string' ? this.stateRequests.get(requestId) : undefined
    if (!request || request.sourceId !== sender.id) return
    this.stateRequests.delete(requestId as string)
    clearTimeout(request.timer)
    const state = parseTabState(raw)
    if (state) request.resolve(state)
    else request.reject(new Error('No se pudo preparar la pestaña para moverla'))
  }

  // -- Internos -------------------------------------------------------------------

  /** Abre la pestaña en una ventana nueva; la de origen la quita cuando se muestra. */
  private async detachToNewWindow(source: WindowState, docId: DocumentId, bounds: Rect): Promise<void> {
    const transfer = await this.collect(source, docId)
    const target = this.createWindow({ bounds, initialTab: transfer })
    this.expectAdoption(docId, source.id, target.id, true)
  }

  /** Entrega la pestaña a otra ventana (en el hueco `index`); el origen la quita al mostrarse. */
  private async transfer(
    source: WindowState,
    docId: DocumentId,
    target: WindowState,
    index: number,
    closeIfUnused: boolean
  ): Promise<void> {
    const transfer = await this.collect(source, docId)
    this.expectAdoption(docId, source.id, target.id, closeIfUnused)
    this.sendTabs(target, 'tabs:adopt', { transfer, index } satisfies TabAdoptDTO)
  }

  /** Reúne lo que viaja con la pestaña: su estado en la interfaz y el documento actual. */
  private async collect(source: WindowState, docId: DocumentId): Promise<TabTransferDTO> {
    if (this.inFlight.has(docId)) throw new Error('La pestaña ya se está moviendo')
    this.inFlight.add(docId)
    try {
      const state = await this.requestTabState(source, docId)
      // Del main y tras sus operaciones en curso: los bytes más recientes.
      const doc = await this.options.describeDocument(docId)
      return { doc, state }
    } catch (err) {
      this.inFlight.delete(docId)
      throw err
    }
  }

  private requestTabState(source: WindowState, docId: DocumentId): Promise<TabStateDTO> {
    return new Promise((resolve, reject) => {
      const requestId = randomUUID()
      const timer = setTimeout(() => {
        this.stateRequests.delete(requestId)
        reject(new Error('La ventana de origen no respondió'))
      }, TAB_STATE_TIMEOUT_MS)
      this.stateRequests.set(requestId, { sourceId: source.id, resolve, reject, timer })
      source.window.webContents.send('tabs:state-request', { requestId, docId })
    })
  }

  /**
   * Espera a que la ventana destino muestre la pestaña; si no llega, sigue en el
   * origen (y una ventana creada para ella, `closeIfUnused`, no se queda vacía).
   */
  private expectAdoption(docId: DocumentId, sourceId: number, targetId: number, closeIfUnused: boolean): void {
    const timer = setTimeout(() => {
      this.adoptions.delete(docId)
      this.inFlight.delete(docId)
      // Una ventana arrastrada que se iba a unir a otra vuelve a verse.
      const source = this.states.get(sourceId)
      if (source && !source.window.isDestroyed()) source.window.setOpacity(1)
      const target = this.states.get(targetId)
      if (closeIfUnused && target && target.documents.length === 0) target.window.close()
    }, ADOPT_TIMEOUT_MS)
    this.adoptions.set(docId, { sourceId, targetId, timer })
  }

  /** Mensaje de pestañas a una ventana (espera, si hace falta, a que su interfaz escuche). */
  private sendTabs(state: WindowState, channel: string, payload: unknown): void {
    if (state.window.isDestroyed()) return
    if (state.tabsReady) state.window.webContents.send(channel, payload)
    else state.pendingTabs.push({ channel, payload })
  }

  /** La ventana que sigue al puntero va a `point`; se mira sobre qué barra está. */
  private moveTo(drag: DragSession, point: Point): void {
    const window = drag.moving?.window
    if (window && !window.isDestroyed()) {
      window.setPosition(Math.round(point.x - drag.grab.x), Math.round(point.y - drag.grab.y))
    }
    this.updateTarget(drag, point)
  }

  /** Barra (de otra ventana) y hueco bajo el puntero. */
  private updateTarget(drag: DragSession, point: Point): void {
    const candidates: StripTarget[] = []
    for (const id of this.focusOrder) {
      const state = this.states.get(id)
      if (!state || state.spare || state === drag.moving) continue
      const window = state.window
      if (window.isDestroyed() || !this.isOnScreen(window)) continue
      candidates.push({
        id,
        area: window.getContentBounds(),
        bar: state.strip?.bar ?? null,
        tabs: state.strip?.tabs ?? []
      })
    }
    const hit = stripAt(point, candidates)
    // Su propia barra la resuelve la ventana de origen (vuelve a reordenar en ella).
    this.setTarget(drag, hit?.id === drag.sourceId ? null : hit)
  }

  private setTarget(drag: DragSession, hit: { id: number; index: number } | null): void {
    const previous = drag.target
    if (previous?.id === hit?.id && previous?.index === hit?.index) return
    if (previous && previous.id !== hit?.id) this.sendDropPreview(previous.id, null)
    drag.target = hit
    if (hit) this.sendDropPreview(hit.id, { index: hit.index, fileName: drag.fileName })
    // Sobre una barra, la ventana arrastrada se vuelve transparente: la pestaña se ve
    // en el hueco de la otra ventana (como en Chrome).
    const window = drag.moving?.window
    if (!!previous !== !!hit && window && !window.isDestroyed()) window.setOpacity(hit ? 0 : 1)
  }

  private clearDropPreview(drag: DragSession): void {
    if (drag.target) this.sendDropPreview(drag.target.id, null)
    drag.target = null
  }

  private sendDropPreview(id: number, preview: TabDropPreviewDTO | null): void {
    const state = this.states.get(id)
    if (state && !state.window.isDestroyed()) state.window.webContents.send('tabs:drop-preview', preview)
  }

  /** Arrastre interrumpido (otro arrastre, ventana cerrada): todo vuelve a su sitio. */
  private cancelDrag(drag: DragSession): void {
    if (this.drag === drag) this.drag = null
    this.clearDropPreview(drag)
    if (drag.mode === 'window') {
      const window = drag.moving?.window
      if (window && !window.isDestroyed()) window.setOpacity(1)
    } else {
      this.parkSpare(drag.moving)
    }
  }

  /** Al soltar: la parte de arriba de la ventana, a la vista (para poder volver a cogerla). */
  private settle(window: BrowserWindow, point: TabPointDTO): void {
    if (window.isDestroyed()) return
    const bounds = window.getBounds()
    const reachable = keepReachable(bounds, workAreaAt({ x: point.screenX, y: point.screenY }))
    if (reachable.x !== bounds.x || reachable.y !== bounds.y) window.setBounds(reachable)
  }

  /** La ventana de reserva (la crea si no hay) y reinicia su cuenta atrás. */
  private ensureSpare(): WindowState {
    let spare = this.spare
    if (!spare || spare.window.isDestroyed()) {
      spare = this.createWindow({ spare: true })
      this.spare = spare
    }
    this.scheduleSpareCleanup()
    return spare
  }

  private scheduleSpareCleanup(): void {
    if (this.spareTimer) clearTimeout(this.spareTimer)
    this.spareTimer = setTimeout(() => {
      this.spareTimer = null
      if (!this.spare) return
      if (this.drag?.moving === this.spare) this.scheduleSpareCleanup()
      else this.destroySpare()
    }, SPARE_IDLE_MS)
  }

  private destroySpare(): void {
    if (this.spareTimer) clearTimeout(this.spareTimer)
    this.spareTimer = null
    const spare = this.spare
    this.spare = null
    if (spare && !spare.window.isDestroyed()) spare.window.destroy()
  }

  /** La ventana que siguió al puntero vuelve a esperar, oculta y vacía. */
  private parkSpare(state: WindowState | null): void {
    if (!state || !state.spare || state.window.isDestroyed()) return
    state.window.hide()
    state.window.setOpacity(1)
    this.sendTabs(state, 'tabs:preview', null)
    this.scheduleSpareCleanup()
  }

  /** La ventana de reserva pasa a ser una ventana normal (se quedó con la pestaña). */
  private promote(state: WindowState): void {
    state.spare = false
    if (this.spare === state) this.spare = null
    this.focusOrder = [state.id, ...this.focusOrder.filter((x) => x !== state.id)]
    if (process.platform === 'darwin') state.window.excludedFromShownWindowsMenu = false
  }

  private onClose(state: WindowState, event: Event): void {
    if (!state.dirty || state.closeApproved) return
    event.preventDefault()
    if (state.closeRequest) return // ya se está preguntando
    const quitAfter = this.quitting
    const window = state.window
    if (!state.ready || window.webContents.isCrashed()) {
      this.nativeCloseDialog(state, quitAfter)
      return
    }
    const request: CloseRequest = { acked: false, quitAfter }
    state.closeRequest = request
    window.webContents.send('app:close-requested')
    setTimeout(() => {
      if (state.closeRequest === request && !request.acked) {
        state.closeRequest = null
        this.nativeCloseDialog(state, quitAfter)
      }
    }, CLOSE_ACK_TIMEOUT_MS)
  }

  /** Aviso nativo de respaldo (sin «Guardar»: guardar lo hace el renderer). */
  private nativeCloseDialog(state: WindowState, quitAfter: boolean): void {
    if (state.window.isDestroyed()) return
    const choice = dialog.showMessageBoxSync(state.window, {
      type: 'warning',
      buttons: ['Cancelar', 'Cerrar sin guardar'],
      defaultId: 0,
      cancelId: 0,
      title: 'Cambios sin guardar',
      message: 'El documento tiene cambios sin guardar.',
      detail: '¿Cerrar de todas formas? Se perderán los cambios no guardados.'
    })
    if (choice !== 0) this.finishClose(state, quitAfter)
    else this.quitting = false
  }

  /** Cierra la ventana sin volver a preguntar (y sigue saliendo de la app si se pidió). */
  private finishClose(state: WindowState, quitAfter: boolean): void {
    state.closeApproved = true
    state.dirty = false
    if (!state.window.isDestroyed()) state.window.close()
    if (quitAfter) app.quit()
  }

  private onClosed(state: WindowState): void {
    this.states.delete(state.id)
    this.focusOrder = this.focusOrder.filter((x) => x !== state.id)
    if (this.spare === state) this.spare = null
    const drag = this.drag
    if (drag && (drag.sourceId === state.id || drag.moving === state)) {
      if (drag.moving === state) drag.moving = null
      this.cancelDrag(drag)
    } else if (drag?.target?.id === state.id) {
      drag.target = null
    }
    for (const [requestId, request] of this.stateRequests) {
      if (request.sourceId !== state.id) continue
      clearTimeout(request.timer)
      this.stateRequests.delete(requestId)
      request.reject(new Error('La ventana de origen se cerró'))
    }
    // Sus documentos (si no están en otra ventana ni moviéndose) se cierran: antes
    // quedaban en memoria hasta salir de la app.
    const orphans = state.documents
      .map((d) => d.id)
      .filter((id) => !this.inFlight.has(id) && !this.isInOtherWindow(id, state.id))
    if (orphans.length > 0) this.options.closeDocuments(orphans)
    // Sin ventanas, la de reserva sobra (y en Windows/Linux impediría salir de la app).
    if (!state.spare && this.windowCount === 0) this.destroySpare()
  }

  private isInOtherWindow(docId: DocumentId, exceptId: number): boolean {
    for (const state of this.states.values()) {
      if (state.id !== exceptId && state.documents.some((d) => d.id === docId)) return true
    }
    return false
  }

  /** La ventana más recientemente enfocada (si `ready`, solo entre las que tienen la interfaz lista). */
  private lastFocused(ready: boolean): WindowState | null {
    for (const id of this.focusOrder) {
      const state = this.states.get(id)
      if (state && !state.window.isDestroyed() && (!ready || state.ready)) return state
    }
    return null
  }

  private cascadeFrom(window: BrowserWindow): Rect {
    const bounds = window.getNormalBounds()
    return cascadeBounds(bounds, workAreaAt({ x: bounds.x, y: bounds.y }))
  }
}

/** Área de trabajo (sin barra de menú ni Dock/barra de tareas) de la pantalla de un punto. */
function workAreaAt(point: Point): Rect {
  return screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).workArea
}

function bringToFront(window: BrowserWindow): void {
  if (window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.focus()
}

/** Solo se abren fuera de la app enlaces web y de correo (no file:, smb:, etc.). */
function isSafeExternalUrl(url: string): boolean {
  try {
    return ['http:', 'https:', 'mailto:'].includes(new URL(url).protocol)
  } catch {
    return false
  }
}
