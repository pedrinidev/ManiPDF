import { ipcMain } from 'electron'
import type { WindowManager } from '../windows'
import { handle } from './handle'

/**
 * Registra los canales de ventanas y pestañas (`app:*` de la ventana y `tabs:*`).
 * Como el resto de handlers: extraen los argumentos y delegan en WindowManager,
 * que valida lo que llega y sabe a qué ventana pertenece cada mensaje (`sender`).
 */
export function registerWindowsIpc(windows: WindowManager): void {
  ipcMain.on('app:set-dirty', (event, dirty: unknown) => windows.setDirty(event.sender, dirty === true))
  ipcMain.on('app:set-documents', (event, docs: unknown) => windows.setDocuments(event.sender, docs))
  ipcMain.handle('app:take-pending-open', (event) => windows.takePendingOpen(event.sender))
  ipcMain.on('app:close-request-ack', (event) => windows.closeRequestAck(event.sender))
  ipcMain.on('app:close-request-done', (event, approved: unknown) =>
    windows.closeRequestDone(event.sender, approved === true)
  )
  ipcMain.handle('app:focus-document', (event, filePath: unknown) => windows.focusDocument(event.sender, filePath))
  ipcMain.on('app:new-window', (event) => windows.newWindow(event.sender))

  ipcMain.on('tabs:prewarm', (event) => windows.prewarm(event.sender))
  ipcMain.on('tabs:strip', (event, strip: unknown) => windows.reportStrip(event.sender, strip))
  ipcMain.handle('tabs:drag-detach', (event, info: unknown) => handle(() => windows.detach(event.sender, info)))
  ipcMain.on('tabs:drag-move', (event, point: unknown) => windows.dragMove(event.sender, point))
  ipcMain.on('tabs:drag-reattach', (event) => windows.reattach(event.sender))
  ipcMain.handle('tabs:drag-end', (event, info: unknown) => handle(() => windows.dragEnd(event.sender, info)))
  ipcMain.handle('tabs:move-to-new-window', (event, docId: unknown) =>
    handle(() => windows.moveToNewWindow(event.sender, docId))
  )
  ipcMain.handle('tabs:take-initial', (event) => windows.takeInitial(event.sender))
  ipcMain.on('tabs:adopted', (event, docId: unknown) => windows.adopted(event.sender, docId))
  ipcMain.on('tabs:state-response', (event, requestId: unknown, state: unknown) =>
    windows.stateResponse(event.sender, requestId, state)
  )
}
