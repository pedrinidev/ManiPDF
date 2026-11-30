# Arquitectura — ManiPDF

Editor de PDF de escritorio profesional. Objetivo: una arquitectura modular y
mantenible, y una herramienta de PDF completa de uso personal y profesional.

## Stack

| Capa | Tecnología | Rol |
|------|-----------|-----|
| Shell de escritorio | **Electron** | Ventana nativa + acceso a sistema de archivos |
| Build / dev | **electron-vite** + **Vite** | HMR, bundling de main/preload/renderer |
| UI | **React 19** + **TypeScript** | Interfaz por componentes |
| Render de PDF | **pdf.js** (pdfjs-dist) | Rasteriza páginas a canvas |
| Manipulación de PDF | **pdf-lib** | Leer/escribir/editar el PDF |

## Procesos y límites

Electron tiene dos procesos. La separación es la columna vertebral del diseño:

```
┌──────────────────────────────────────────────────────────┐
│ RENDERER (Chromium) — src/renderer                         │
│   ui/        componentes presentacionales (MenuBar, …)     │
│   views/     vistas compuestas (Viewer, PagesPanel, …)     │
│   state/     estado controlado (useReducer + context)      │
│   services/  *.client.ts          → habla SOLO con window.api│
│              pdf-renderer.ts      → aísla pdf.js            │
│              navigate.ts / *-math → navegación (DOM / pura) │
└───────────────────────────┬──────────────────────────────┘
                            │ window.api  (contextBridge)
                            │ canales tipados del contrato
┌───────────────────────────┴──────────────────────────────┐
│ PRELOAD — src/preload                                      │
│   Expone una API mínima y tipada. NO expone ipcRenderer    │
│   crudo ni Node al renderer (contextIsolation: true).      │
└───────────────────────────┬──────────────────────────────┘
                            │ ipcRenderer.invoke / ipcMain.handle
┌───────────────────────────┴──────────────────────────────┐
│ MAIN (Node) — src/main                                     │
│   index.ts    composition root (instancia y cablea todo)   │
│   windows.ts  ventanas: registro, cierre, pestañas entre ventanas│
│   window-geometry.ts / tab-transfer.ts  lógica pura de ventanas│
│   menu.ts     menú nativo (propio en macOS, ninguno en Win/Linux)│
│   ipc/        handlers (controllers, SIN lógica de negocio)│
│   services/   lógica: DocumentService, FileService…        │
│               pdf-crypto.ts  cifrar/descifrar (AES, sin pérdidas)│
│               pdf-cleanup.ts páginas muertas y huérfanos  │
│               temp.ts        temporales «manipdf-*» (y limpieza al arrancar)│
│   domain/     modelos puros: PdfDocument                   │
└──────────────────────────────────────────────────────────┘

  src/shared/ipc-contract.ts  ← contrato compartido por los 3 lados
```

## Reglas arquitectónicas (no negociables)

1. **La UI nunca toca pdf-lib ni fs.** Pasa por `document.client.ts` → `window.api` → IPC → service.
2. **Los handlers IPC no tienen lógica.** Extraen args, llaman al service, envuelven el resultado.
3. **El dominio (`PdfDocument`) no conoce Electron ni librerías.** Es testeable en aislamiento.
4. **Solo `FileService` toca `fs` y `dialog`.** El resto de la lógica queda libre del entorno.
5. **Un único `IpcResult<T>` para todo.** Nunca se lanzan excepciones a través del puente; los errores viajan como datos con código tipado.
6. **El contrato (`shared/`) es la fuente de verdad.** Cambiar una firma rompe la compilación en ambos lados a propósito.

## Flujo de una operación (ejemplo: "Abrir PDF")

1. Usuario pulsa *Abrir* → `Toolbar` llama `openDialog()` del store.
2. Store → `documentClient.open()` → `window.api.document.open()`.
3. Preload → `ipcRenderer.invoke('document:open')`.
4. Handler `document.ipc.ts` → `DocumentService.open()`.
5. Service → `FileService.pickOpenPath()` (diálogo nativo) → `read()` → valida con pdf-lib.
6. Vuelve un `OpenDocumentDTO` (incluye los bytes del PDF) hasta el store.
7. `Viewer` reacciona: `pdf-renderer.ts` decodifica y rasteriza cada página en un canvas.

## Visor y navegación (renderer)

- `PdfProvider` (`state/pdf.context.tsx`) carga el documento con pdf.js y, **antes de
  publicarlo**, obtiene el tamaño de todas las páginas (`getPageSizes`). El visor
  reserva así el hueco exacto de cada página desde el primer pintado.
- **100 % = tamaño real:** el zoom se convierte a píxeles con `cssScale(zoom)` =
  zoom × 96/72 (`services/zoom.ts`): una pulgada del PDF (72 pt) ocupa una pulgada CSS
  (96 px), el mismo criterio que Acrobat, Chrome o Edge. Carta al 100 % = 816 × 1056 px.
- `Viewer` solo pinta las páginas a menos de 1500 px de la zona visible
  (IntersectionObserver); el resto queda como hueco del tamaño exacto. La memoria de
  canvas queda acotada sea cual sea el zoom: además, cada lienzo se limita a 64 Mpx
  (`services/canvas-limits.ts`; Carta o A4 al 400 % en Retina caben enteras, una A3 se
  pinta con algo menos de resolución).
- **Memoria de lo ya pintado:** al alejarse una página, su lienzo se vacía en el momento
  (no espera a la recolección de basura) y se libera lo que pdf.js guardaba de ella
  (`releasePage` → `page.cleanup()`: imágenes decodificadas, que en un escaneado son
  varios MB por página y viven en la memoria de la GPU). Las miniaturas hacen lo mismo
  al terminar de pintarse y solo se pintan las cercanas a la parte visible de la lista
  (800 px): con cientos de páginas la memoria ya no crece con el documento. Medido con un
  escaneado de 60 páginas: de ~770 MB a ~300–340 MB en total (ver
  [auditoria-qa.md](auditoria-qa.md#memoria-2026-11-29)).
- `renderPage` pinta en un lienzo de trabajo y lo vuelca al visible al terminar; cada
  render es **cancelable** (zoom nuevo, recarga, desmontaje). pdf.js no admite dos
  renders a la vez sobre el mismo canvas.
- pdf.js desactiva el suavizado al ampliar imágenes sin `/Interpolate`; ManiPDF lo deja
  siempre activo (`canvas-smoothing.ts` + una `CanvasFactory` propia para los lienzos
  auxiliares de pdf.js).
- `NavigationProvider` (`state/navigation.context.tsx`) calcula la página actual a
  partir del scroll (búsqueda binaria sobre las páginas), salta a páginas desplazando
  **solo** el área del documento (`scrollIntoView` movía también la interfaz) y, al
  cambiar el zoom, conserva el punto que se estaba viendo.
- **Cada pestaña vuelve a donde se dejó:** la navegación guarda, con cada
  desplazamiento, el punto visible de cada documento (`ViewPosition`: página, posición
  dentro de ella y centro horizontal) en el store (`getView`/`saveView`, una referencia
  que no repinta). Al volver a la pestaña lo restaura en un `useLayoutEffect`, antes del
  pintado, con su zoom.
- `PdfProvider` conserva el pdf.js de las 4 últimas pestañas que no se ven
  (`MAX_CACHED_PDFS`) y, entre todas, como mucho 256 MB de PDF (`MAX_CACHED_BYTES`: el
  worker guarda una copia de cada una): volver a ellas es instantáneo (sin recargar ni
  «Renderizando…»). Al dejarlas libera lo pintado (`cleanup()`); las más antiguas, las
  cerradas o las que cambiaron se recargan. Solo publica el pdf.js del documento activo.
- Panel de páginas: la miniatura de la página que se está viendo queda **siempre
  centrada** (desplazamiento suave al pasar de página; sin animación al abrir el panel
  o cambiar de pestaña). Las miniaturas tienen su tamaño final desde el principio
  (`pageSizes`), así el centrado es exacto.
- El zoom de Chromium no se usa: en macOS el menú propio no lo incluye y Cmd/Ctrl +/−/0
  y el pellizco del trackpad controlan el zoom del visor.
- Búsqueda (`state/search.context.tsx`): el texto de cada página se prepara una vez por
  instancia de pdf.js (`text-search.ts`: texto normalizado + origen de cada carácter) y
  cada coincidencia se convierte en cajas con la matriz del texto y el viewport (vale
  para páginas giradas y recortadas). Al recalcular tras una edición o al cambiar de
  pestaña no salta a la primera coincidencia (en otra pestaña, Intro lleva a ella).
- La capa de texto de pdf.js se maqueta sin girar y se gira por CSS según
  `data-main-rotation` (reglas copiadas de su visor en `styles.css`).
- `PdfProvider` publica, junto con el pdf.js, la `revision` del documento del que lo
  cargó. Las operaciones que rasterizan con él (censurar, PDF buscable, comprimir
  rasterizando) la envían como `baseRevision`; si mientras tanto el documento cambió,
  el main responde `CONFLICT` en vez de aplicar un resultado obsoleto.

## Ventanas y pestañas

Puede haber **varias ventanas**, cada una con sus pestañas (un renderer por ventana).
Los documentos viven en el main (`DocumentService`, compartido por todas); cada ventana
tiene su propio estado de interfaz (pestañas, historial de deshacer, zoom, posición).

`WindowManager` (`src/main/windows.ts`) lleva el registro de ventanas y, por cada una,
si su interfaz está lista, si tiene cambios sin guardar y qué documentos tiene (el
renderer los informa con `app:set-documents`). Con eso:

- **Abrir desde el sistema** (Finder, «Abrir con», segunda instancia): el PDF va a la
  última ventana usada.
- **Cerrar una ventana** con cambios pregunta por cada documento de ESA ventana (y Cmd+Q
  pregunta en cada ventana con cambios; si se cancela una, ya no se sale). Al cerrarse,
  sus documentos se cierran también en el main (antes quedaban en memoria).
- **El mismo archivo no se abre en dos ventanas**: si ya está en otra, se trae esa
  ventana con su pestaña activa (`app:focus-document`).

**Mover una pestaña a otra ventana** (arrastrándola, como en Chrome, o con «Mover a una
ventana nueva»). El documento no se mueve; viaja su estado en la interfaz
(`TabStateDTO`: historial de deshacer/rehacer, zoom y posición) y lo coordina el main,
porque los renderers no se hablan entre sí.

El arrastre es **propio, con eventos de puntero** (no el DnD de HTML5, que solo deja
mover la miniatura del sistema y no avisa hasta soltar). La ventana de origen captura
el puntero (`setPointerCapture`), así sigue recibiendo el movimiento aunque el ratón
esté sobre otra ventana o fuera de todas, y lo comunica al main:

```
 origen (renderer)                    main (WindowManager)                otras ventanas
 pulsar pestaña ─ tabs:prewarm ──────▶ prepara una ventana de reserva
                                       oculta (si no hay; se destruye
                                       al minuto sin usarse)
 mover en la barra: reordenar en vivo (sin main)
 sacarla de la barra ─ tabs:drag-detach ▶ captura la ventana de origen
   (espera la captura;                 (capturePage → JPEG) ─ tabs:preview ─▶ reserva: pestaña
    luego oculta la pestaña)           y muestra la reserva bajo el puntero     provisional + captura
 mover ─ tabs:drag-move ─────────────▶ mueve la ventana; ¿sobre la barra de
                                       otra ventana? ─ tabs:drop-preview ──▶ pestaña fantasma
                                       (la ventana arrastrada se hace          en el hueco
                                        transparente)
 volver a su barra ─ tabs:drag-reattach ▶ oculta la reserva; sigue el reordenado
 soltar ─ tabs:drag-end ─────────────▶ destino = barra señalada o la reserva:
 Esc    ─ tabs:drag-end(cancelled) ──▶ (la reserva vuelve a ocultarse)
 exportTabState ◀ tabs:state-request ── pide el estado al origen
                 ─ tabs:state-response ▶ + describe(docId) en la cola del documento
                                       ─ tabs:adopt {transfer, index} ─────▶ adoptTab
                                                     ◀── tabs:adopted ──
 releaseTab ◀── tabs:released ──────── (si el origen se queda sin pestañas, se cierra)
```

- **Al instante**: la ventana nueva ya existe (la reserva se crea al pulsar la pestaña,
  con la interfaz cargada) y, mientras se arrastra, muestra la captura de la ventana de
  origen con la pestaña. Al soltarla fuera, la reserva recibe la pestaña de verdad y la
  captura se desvanece en cuanto el visor ha pintado. Si no dio tiempo a cargar la
  reserva, la ventana aparece igualmente y se completa al estar lista.
- **Dentro de la barra** se reordena en vivo (las demás pestañas se apartan); al soltar,
  la pestaña se asienta en su hueco. Esto no pasa por el main.
- **La única pestaña** de una ventana no se separa: arrastrarla mueve la ventana entera
  (como en Chrome); sobre la barra de otra ventana se une a ella y la de origen se cierra.
- **Esc** cancela: la pestaña vuelve a su sitio (y la ventana movida, a su posición).
- Cada renderer informa de la geometría de su barra (`tabs:strip`, coordenadas de la
  ventana); el main la pasa a la pantalla con `getContentBounds()` para saber sobre qué
  barra y hueco está el puntero (`window-geometry.ts`). La de origen resuelve su propia
  barra.
- La pestaña solo se quita del origen cuando el destino confirma que la muestra
  (`tabs:adopted`); si no llega en 30 s, sigue en el origen.
- Lo que llega por IPC se valida en `tab-transfer.ts` antes de usarlo o pasarlo a otra
  ventana. La ventana de reserva no cuenta como ventana abierta (no recibe PDFs del
  sistema, no aparece en el menú Ventana y se destruye al cerrar la última ventana).
- «Mover a una ventana nueva» (menú de la pestaña) abre una ventana nueva en cascada; la
  nueva la recoge al montar (`tabs:take-initial`).

## Cómo viaja el PDF

El render (pdf.js) vive en el renderer; el archivo se lee en el main. El DTO lleva los
bytes como `Uint8Array` (clonado estructurado de Electron, sin base64: evita codificar y
~33 % de memoria extra en cada edición). Las imágenes que el renderer rasteriza para el
main (censurar, comprimir, OCR) aún viajan en base64; la exportación a imágenes ya envía
bytes, página a página. Si en el futuro los PDFs grandes pesan, se migrará a streaming
por `MessagePort` o a un protocolo propio; está aislado en `pdf-renderer.ts` y en el DTO,
así que el cambio será local.

## Decisiones aún abiertas

- «Recientes»: se guardan en `localStorage` del renderer (máx. 8); al mostrar la
  pantalla inicial se ocultan los que ya no existen (`app:existing-paths`). Si hiciera
  falta compartirlos entre ventanas o sobrevivir a borrar los datos del navegador,
  pasarían a un archivo en `userData`.
- Edición que modifique bytes (rotar, borrar páginas) actualizará `PdfDocument.bytes`
  vía `replaceBytes()` y re-emitirá el DTO al renderer.

Ver [modules.md](modules.md) para el estado de cada módulo y [api.md](api.md) para el contrato IPC.
