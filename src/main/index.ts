import { join } from 'node:path'
import { existsSync, writeFileSync, readFileSync } from 'node:fs'
import { app, BrowserWindow, shell, ipcMain, dialog, Menu, nativeTheme } from 'electron'
import { FileService } from './services/file.service'
import { DocumentService } from './services/document.service'
import { PagesService } from './services/pages.service'
import { AnnotationsService } from './services/annotations.service'
import { SecurityService } from './services/security.service'
import { OptimizeService } from './services/optimize.service'
import { ConvertService } from './services/convert.service'
import { FormsService } from './services/forms.service'
import { OcrService } from './services/ocr.service'
import { StampService } from './services/stamp.service'
import { RedactService } from './services/redact.service'
import { CombineService } from './services/combine.service'
import { CompareService } from './services/compare.service'
import { SeparationsService } from './services/separations.service'
import { PrintService } from './services/print.service'
import { removeStaleTempDirs } from './services/temp'
import { registerDocumentIpc } from './ipc/document.ipc'
import { registerPagesIpc } from './ipc/pages.ipc'
import { registerAnnotationsIpc } from './ipc/annotations.ipc'
import { registerSecurityIpc } from './ipc/security.ipc'
import { registerOptimizeIpc } from './ipc/optimize.ipc'
import { registerConvertIpc } from './ipc/convert.ipc'
import { registerFormsIpc } from './ipc/forms.ipc'
import { registerOcrIpc } from './ipc/ocr.ipc'
import { registerStampIpc } from './ipc/stamp.ipc'
import { registerRedactIpc } from './ipc/redact.ipc'
import { registerCombineIpc } from './ipc/combine.ipc'
import { registerCompareIpc } from './ipc/compare.ipc'
import { registerSeparationsIpc } from './ipc/separations.ipc'
import { registerPrintIpc } from './ipc/print.ipc'
import { registerWindowsIpc } from './ipc/windows.ipc'
import { handleExclusive } from './ipc/handle'
import { buildMenuTemplate } from './menu'
import { WindowManager } from './windows'

/** Ventanas de la app (se crea al estar lista; ver whenReady). */
let windows: WindowManager | null = null
/** PDFs que el SO pidió abrir antes de que la app estuviera lista. */
const earlyOpen: string[] = []

/** Devuelve la ruta de un .pdf existente entre los argumentos, o null. */
function pdfFromArgv(argv: string[]): string | null {
  return argv.find((a) => /\.pdf$/i.test(a) && existsSync(a)) ?? null
}

/** Abre un PDF en la última ventana usada (o lo deja en cola hasta que haya una). */
function openPdf(path: string): void {
  if (windows) windows.openPath(path)
  else earlyOpen.push(path)
}

/**
 * Composition root: aquí se instancian los services y se cablean los módulos IPC.
 * Es el único sitio que conoce todas las piezas; el resto depende de abstracciones.
 * Devuelve el servicio de documentos (lo usan las ventanas).
 */
function registerModules(): DocumentService {
  // Sonido del sistema (p. ej. al pulsar fuera de un diálogo modal).
  ipcMain.on('app:beep', () => {
    shell.beep()
  })

  // Ruta del manual de usuario empaquetado (build/manual.pdf en dev, resources en
  // producción). Devuelve null si no existe.
  ipcMain.handle('app:manual-path', () => {
    const candidates = [
      join(process.resourcesPath ?? '', 'manual.pdf'),
      join(__dirname, '../../build/manual.pdf')
    ]
    return candidates.find((p) => p && existsSync(p)) ?? null
  })

  // Qué rutas de la lista siguen existiendo (la lista de recientes las muestra solo
  // si existen). Entrada validada: hasta 50 rutas de texto.
  ipcMain.handle('app:existing-paths', (_e, paths: unknown) => {
    if (!Array.isArray(paths)) return []
    return paths
      .slice(0, 50)
      .filter((p): p is string => typeof p === 'string' && p.length > 0 && existsSync(p))
  })

  // Primera ejecución tras instalar: devuelve true SOLO la primera vez (luego deja
  // una marca en userData). Sirve para mostrar el manual al estrenar la app.
  ipcMain.handle('app:consume-first-run', () => {
    const marker = join(app.getPath('userData'), '.manipdf-first-run-done')
    if (existsSync(marker)) return false
    try {
      writeFileSync(marker, new Date().toISOString())
    } catch {
      return false // si no podemos marcar, no insistimos en cada arranque
    }
    return true
  })

  // Revela un archivo en el explorador del SO. Se valida que exista para no
  // pasar rutas arbitrarias al shell.
  ipcMain.on('app:reveal', (_e, filePath: unknown) => {
    if (typeof filePath === 'string' && existsSync(filePath)) {
      shell.showItemInFolder(filePath)
    }
  })

  // Diálogo nativo de "cambios sin guardar": devuelve 'save' | 'cancel' | 'discard'.
  ipcMain.handle(
    'app:confirm-unsaved',
    async (event, opts: { message: string; detail: string; saveLabel: string }) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      const boxOptions = {
        type: 'warning' as const,
        buttons: [opts.saveLabel, 'Cancelar', 'Descartar'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
        message: opts.message,
        detail: opts.detail
      }
      const result = win
        ? await dialog.showMessageBox(win, boxOptions)
        : await dialog.showMessageBox(boxOptions)
      return (['save', 'cancel', 'discard'] as const)[result.response] ?? 'cancel'
    }
  )

  const fileService = new FileService()
  const documentService = new DocumentService(fileService)
  const pagesService = new PagesService(documentService, fileService)
  const annotationsService = new AnnotationsService(documentService, fileService)
  const securityService = new SecurityService(documentService, fileService)
  const optimizeService = new OptimizeService(documentService)
  const convertService = new ConvertService(fileService)
  const formsService = new FormsService(documentService)
  // Los modelos de idioma del OCR se guardan en la carpeta de datos de la app.
  const ocrService = new OcrService(documentService, fileService, {
    cacheDir: join(app.getPath('userData'), 'tessdata')
  })
  const stampService = new StampService(documentService)
  const redactService = new RedactService(documentService)
  const combineService = new CombineService(documentService, fileService)
  const compareService = new CompareService(fileService)
  const separationsService = new SeparationsService(documentService, fileService)
  const printService = new PrintService(documentService)

  registerDocumentIpc(documentService)
  registerPagesIpc(pagesService)
  registerAnnotationsIpc(annotationsService)
  registerSecurityIpc(securityService)
  registerOptimizeIpc(optimizeService)
  registerConvertIpc(convertService)
  registerFormsIpc(formsService)
  registerOcrIpc(ocrService)
  registerStampIpc(stampService)
  registerRedactIpc(redactService)
  registerCombineIpc(combineService)
  registerCompareIpc(compareService)
  registerSeparationsIpc(separationsService)
  registerPrintIpc(printService)
  return documentService
}

// macOS: abrir un PDF desde Finder o el dock (puede llegar ANTES de estar listos).
app.on('open-file', (event, path) => {
  event.preventDefault()
  openPdf(path)
})

// Instancia única: si ya hay una abierta, la segunda pasa su archivo y se cierra.
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv) => {
    const p = pdfFromArgv(argv)
    if (p) openPdf(p)
    else windows?.focusLast()
  })

  app.whenReady().then(() => {
    // En desarrollo (macOS) el dock muestra el icono genérico de Electron; forzamos
    // el de la app para verlo. En producción lo aporta el bundle .app/.icns de
    // electron-builder (build/ no viaja dentro del asar → existsSync será falso).
    if (process.platform === 'darwin' && app.dock) {
      const devIcon = join(__dirname, '../../build/icon.png')
      if (existsSync(devIcon)) app.dock.setIcon(devIcon)
    }

    // Forzamos tema oscuro: en Windows oscurece la barra de título nativa (que con
    // el tema claro del sistema se veía blanca y desentonaba) y también los diálogos
    // nativos, para que combinen con la interfaz oscura de la app.
    nativeTheme.themeSource = 'dark'

    // Menú nativo: ninguno en Windows/Linux (duplicaría el nuestro dentro de la
    // ventana) y uno propio en macOS, sin Recargar ni el zoom de Chromium (ver menu.ts).
    const menuTemplate = buildMenuTemplate(process.platform, app.isPackaged, app.name)
    Menu.setApplicationMenu(menuTemplate ? Menu.buildFromTemplate(menuTemplate) : null)

    const documentService = registerModules()
    const manager = new WindowManager({
      preload: join(__dirname, '../preload/index.js'),
      rendererUrl: process.env['ELECTRON_RENDERER_URL'] ?? null,
      rendererFile: join(__dirname, '../renderer/index.html'),
      // Tras las operaciones en curso del documento (misma cola que el IPC).
      describeDocument: async (id) => {
        const result = await handleExclusive(id, () => documentService.describe(id))
        if (!result.ok) throw new Error(result.error.message)
        return result.data
      },
      // Si ya estaba cerrado (p. ej. al preguntar por los cambios), no pasa nada.
      closeDocuments: (ids) => ids.forEach((id) => void handleExclusive(id, () => documentService.close(id)))
    })
    windows = manager
    registerWindowsIpc(manager)
    manager.create()
    maybeRemindUpdate()
    // Temporales (a veces con el PDF descifrado) que dejó una ejecución cerrada de golpe.
    void removeStaleTempDirs().catch(() => {})

    // PDFs que el SO pidió abrir mientras arrancaba (macOS) y, en Windows/Linux, el
    // PDF con el que se lanzó la app (llega como argumento).
    for (const path of earlyOpen.splice(0)) manager.openPath(path)
    const argvPath = pdfFromArgv(process.argv)
    if (argvPath) manager.openPath(argvPath)

    app.on('activate', () => {
      if (manager.windowCount === 0) manager.create()
    })
  })
}

/** Días de uso de una versión antes de sugerir actualizar/reinstalar. */
const USAGE_LIMIT_DAYS = 365
/** Como mucho un recordatorio cada tantos días (antes salía en cada arranque). */
const REMIND_EVERY_DAYS = 30

/** Desde cuándo se usa la versión instalada y cuándo se avisó por última vez. */
interface UpdateReminderState {
  version: string
  since: string
  lastShown?: string
}

function daysSince(iso: string | undefined): number {
  const time = iso ? new Date(iso).getTime() : Number.NaN
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : (Date.now() - time) / 86_400_000
}

/**
 * Si la versión instalada lleva más de un año en uso, recuerda (sin bloquear)
 * actualizar o reinstalar. La cuenta empieza con cada versión: antes contaba
 * desde la primera instalación y, tras actualizar, seguía pidiendo actualizar.
 */
function maybeRemindUpdate(): void {
  const file = join(app.getPath('userData'), '.manipdf-update-reminder.json')
  const save = (state: UpdateReminderState): void => {
    try {
      writeFileSync(file, JSON.stringify(state))
    } catch {
      /* sin poder recordarlo, como mucho se repetirá el aviso */
    }
  }
  let state: UpdateReminderState | null = null
  try {
    state = JSON.parse(readFileSync(file, 'utf8')) as UpdateReminderState
  } catch {
    /* primera vez */
  }
  const version = app.getVersion()
  if (!state || state.version !== version) {
    save({ version, since: new Date().toISOString() })
    return
  }
  if (daysSince(state.since) < USAGE_LIMIT_DAYS || daysSince(state.lastShown) < REMIND_EVERY_DAYS) return
  save({ ...state, lastShown: new Date().toISOString() })
  void dialog.showMessageBox({
    type: 'info',
    title: 'ManiPDF',
    message: 'Llevas más de un año usando esta versión de ManiPDF',
    detail:
      'Te recomendamos actualizar o reinstalar la aplicación para obtener mejoras y correcciones.',
    buttons: ['Entendido']
  })
}

app.on('before-quit', () => {
  windows?.beginQuit()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
