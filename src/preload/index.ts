import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IpcChannel } from '@shared/ipc-contract'
import type { AppApi, TabAdoptDTO, TabDropPreviewDTO, TabPreviewDTO } from '@shared/ipc-contract'

/**
 * API que el renderer ve como `window.api`.
 * Es la ÚNICA superficie por la que la UI puede hablar con el sistema.
 * No exponemos ipcRenderer crudo: solo métodos concretos y tipados.
 * El tipo AppApi vive en shared: garantiza que preload y renderer no se desincronicen.
 */
const api: AppApi = {
  document: {
    open: () => ipcRenderer.invoke(IpcChannel.DocumentOpen),
    openPath: (filePath) => ipcRenderer.invoke(IpcChannel.DocumentOpenPath, { filePath }),
    save: (id) => ipcRenderer.invoke(IpcChannel.DocumentSave, { id }),
    saveAs: (id) => ipcRenderer.invoke(IpcChannel.DocumentSaveAs, { id }),
    metadata: (id) => ipcRenderer.invoke(IpcChannel.DocumentMetadata, { id }),
    unlock: (id, password) => ipcRenderer.invoke(IpcChannel.DocumentUnlock, { id, password }),
    close: (id) => ipcRenderer.invoke(IpcChannel.DocumentClose, { id }),
    print: (id) => ipcRenderer.invoke(IpcChannel.DocumentPrint, { id }),
    exportCopy: (id) => ipcRenderer.invoke(IpcChannel.DocumentExportCopy, { id }),
    restore: (id, data) => ipcRenderer.invoke(IpcChannel.DocumentRestore, { id, data })
  },
  pages: {
    rotate: (id, pageIndices, delta) =>
      ipcRenderer.invoke(IpcChannel.PagesRotate, { id, pageIndices, delta }),
    remove: (id, pageIndices) =>
      ipcRenderer.invoke(IpcChannel.PagesDelete, { id, pageIndices }),
    reorder: (id, order) => ipcRenderer.invoke(IpcChannel.PagesReorder, { id, order }),
    duplicate: (id, pageIndices) =>
      ipcRenderer.invoke(IpcChannel.PagesDuplicate, { id, pageIndices }),
    insert: (id, atIndex) => ipcRenderer.invoke(IpcChannel.PagesInsert, { id, atIndex }),
    extract: (id, pageIndices) =>
      ipcRenderer.invoke(IpcChannel.PagesExtract, { id, pageIndices })
  },
  annotations: {
    burn: (id, annotations) =>
      ipcRenderer.invoke(IpcChannel.AnnotationsBurn, { id, annotations }),
    pickImage: () => ipcRenderer.invoke(IpcChannel.AnnotationsPickImage)
  },
  security: {
    protect: (id, options) => ipcRenderer.invoke(IpcChannel.SecurityProtect, { id, options })
  },
  optimize: {
    lossless: (id) => ipcRenderer.invoke(IpcChannel.OptimizeLossless, { id }),
    rebuildFromImages: (id, pages, baseRevision) =>
      ipcRenderer.invoke(IpcChannel.OptimizeRebuildFromImages, { id, pages, baseRevision })
  },
  convert: {
    beginExport: (baseName, format, total) =>
      ipcRenderer.invoke(IpcChannel.ConvertBeginExport, { baseName, format, total }),
    writeImage: (exportId, pageNumber, data) =>
      ipcRenderer.invoke(IpcChannel.ConvertWriteImage, { exportId, pageNumber, data }),
    endExport: (exportId) => ipcRenderer.invoke(IpcChannel.ConvertEndExport, { exportId }),
    imagesToPdf: (pageSize) => ipcRenderer.invoke(IpcChannel.ConvertImagesToPdf, { pageSize })
  },
  forms: {
    list: (id) => ipcRenderer.invoke(IpcChannel.FormsList, { id }),
    fill: (id, values, flatten) =>
      ipcRenderer.invoke(IpcChannel.FormsFill, { id, values, flatten }),
    create: (id, fields) => ipcRenderer.invoke(IpcChannel.FormsCreate, { id, fields })
  },
  ocr: {
    extract: (lang, images) => ipcRenderer.invoke(IpcChannel.OcrExtract, { lang, images }),
    searchable: (id, lang, pages, baseRevision) =>
      ipcRenderer.invoke(IpcChannel.OcrSearchable, { id, lang, pages, baseRevision }),
    saveText: (text) => ipcRenderer.invoke(IpcChannel.OcrSaveText, { text })
  },
  stamp: {
    apply: (id, config) => ipcRenderer.invoke(IpcChannel.StampApply, { id, config })
  },
  redact: {
    apply: (id, pages, baseRevision) => ipcRenderer.invoke(IpcChannel.RedactApply, { id, pages, baseRevision })
  },
  combine: {
    merge: () => ipcRenderer.invoke(IpcChannel.CombineMerge),
    split: (id, everyN) => ipcRenderer.invoke(IpcChannel.CombineSplit, { id, everyN })
  },
  compare: {
    pick: () => ipcRenderer.invoke(IpcChannel.ComparePick)
  },
  separations: {
    render: (id, pageNumber, dpi, mode) =>
      ipcRenderer.invoke(IpcChannel.SeparationsRender, { id, pageNumber, dpi, mode }),
    exportFiles: (files) => ipcRenderer.invoke(IpcChannel.SeparationsExport, { files }),
    exportGray: (id) => ipcRenderer.invoke(IpcChannel.SeparationsExportGray, { id })
  },
  system: {
    getPathForFile: (file) => webUtils.getPathForFile(file as never),
    platform: process.platform
  },
  app: {
    setDirty: (dirty) => ipcRenderer.send('app:set-dirty', dirty),
    reveal: (filePath) => ipcRenderer.send('app:reveal', filePath),
    beep: () => ipcRenderer.send('app:beep'),
    manualPath: () => ipcRenderer.invoke('app:manual-path'),
    firstRun: () => ipcRenderer.invoke('app:consume-first-run'),
    takePendingOpen: () => ipcRenderer.invoke('app:take-pending-open'),
    existingPaths: (paths) => ipcRenderer.invoke('app:existing-paths', paths),
    onOpenPath: (cb) => {
      const handler = (_e: unknown, path: string): void => cb(path)
      ipcRenderer.on('app:open-path', handler)
      return () => ipcRenderer.removeListener('app:open-path', handler)
    },
    onCloseRequested: (cb) => {
      const handler = (): void => cb()
      ipcRenderer.on('app:close-requested', handler)
      return () => ipcRenderer.removeListener('app:close-requested', handler)
    },
    closeRequestAck: () => ipcRenderer.send('app:close-request-ack'),
    closeRequestDone: (approved) => ipcRenderer.send('app:close-request-done', approved),
    confirmUnsaved: (opts) => ipcRenderer.invoke('app:confirm-unsaved', opts),
    setDocuments: (docs) => ipcRenderer.send('app:set-documents', docs),
    focusDocument: (filePath) => ipcRenderer.invoke('app:focus-document', filePath),
    newWindow: () => ipcRenderer.send('app:new-window')
  },
  tabs: {
    prewarm: () => ipcRenderer.send('tabs:prewarm'),
    reportStrip: (strip) => ipcRenderer.send('tabs:strip', strip),
    detach: (info) => ipcRenderer.invoke('tabs:drag-detach', info),
    dragMove: (point) => ipcRenderer.send('tabs:drag-move', point),
    reattach: () => ipcRenderer.send('tabs:drag-reattach'),
    dragEnd: (info) => ipcRenderer.invoke('tabs:drag-end', info),
    onPreview: (cb) => {
      const handler = (_e: unknown, preview: TabPreviewDTO | null): void => cb(preview)
      ipcRenderer.on('tabs:preview', handler)
      return () => ipcRenderer.removeListener('tabs:preview', handler)
    },
    onDropPreview: (cb) => {
      const handler = (_e: unknown, preview: TabDropPreviewDTO | null): void => cb(preview)
      ipcRenderer.on('tabs:drop-preview', handler)
      return () => ipcRenderer.removeListener('tabs:drop-preview', handler)
    },
    onAdopt: (cb) => {
      const handler = (_e: unknown, adopt: TabAdoptDTO): void => cb(adopt)
      ipcRenderer.on('tabs:adopt', handler)
      return () => ipcRenderer.removeListener('tabs:adopt', handler)
    },
    moveToNewWindow: (docId) => ipcRenderer.invoke('tabs:move-to-new-window', docId),
    takeInitial: () => ipcRenderer.invoke('tabs:take-initial'),
    adopted: (docId) => ipcRenderer.send('tabs:adopted', docId),
    onStateRequest: (cb) => {
      const handler = (_e: unknown, request: { requestId: string; docId: string }): void => cb(request)
      ipcRenderer.on('tabs:state-request', handler)
      return () => ipcRenderer.removeListener('tabs:state-request', handler)
    },
    stateResponse: (requestId, state) => ipcRenderer.send('tabs:state-response', requestId, state),
    onReleased: (cb) => {
      const handler = (_e: unknown, docId: string): void => cb(docId)
      ipcRenderer.on('tabs:released', handler)
      return () => ipcRenderer.removeListener('tabs:released', handler)
    },
    onActivate: (cb) => {
      const handler = (_e: unknown, docId: string): void => cb(docId)
      ipcRenderer.on('tabs:activate', handler)
      return () => ipcRenderer.removeListener('tabs:activate', handler)
    }
  }
}

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('api', api)
} else {
  // Fallback para entornos sin aislamiento de contexto (no recomendado en prod).
  // @ts-ignore -- window extendido manualmente
  window.api = api
}
