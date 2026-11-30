/**
 * CONTRATO IPC — única fuente de verdad de la comunicación Renderer <-> Main.
 *
 * Tanto la UI (renderer) como los handlers (main) importan estos tipos.
 * Si cambias una firma aquí, TypeScript te obliga a actualizar ambos lados:
 * ese es el objetivo arquitectónico (acoplamiento explícito y seguro).
 */

/** Canales IPC disponibles. Agrupados por módulo de dominio. */
export const IpcChannel = {
  // Módulo: document
  DocumentOpen: 'document:open',
  DocumentOpenPath: 'document:open-path',
  DocumentSave: 'document:save',
  DocumentSaveAs: 'document:save-as',
  DocumentMetadata: 'document:metadata',
  DocumentUnlock: 'document:unlock',
  DocumentClose: 'document:close',
  DocumentPrint: 'document:print',
  DocumentExportCopy: 'document:export-copy',
  DocumentRestore: 'document:restore',

  // Módulo: pages
  PagesRotate: 'pages:rotate',
  PagesDelete: 'pages:delete',
  PagesReorder: 'pages:reorder',
  PagesDuplicate: 'pages:duplicate',
  PagesInsert: 'pages:insert',
  PagesExtract: 'pages:extract',

  // Módulo: annotations
  AnnotationsBurn: 'annotations:burn',
  AnnotationsPickImage: 'annotations:pick-image',

  // Módulo: security
  SecurityProtect: 'security:protect',

  // Módulo: optimize
  OptimizeLossless: 'optimize:lossless',
  OptimizeRebuildFromImages: 'optimize:rebuild-images',

  // Módulo: convert
  ConvertBeginExport: 'convert:begin-export',
  ConvertWriteImage: 'convert:write-image',
  ConvertEndExport: 'convert:end-export',
  ConvertImagesToPdf: 'convert:images-to-pdf',

  // Módulo: forms
  FormsList: 'forms:list',
  FormsFill: 'forms:fill',
  FormsCreate: 'forms:create',

  // Módulo: ocr
  OcrExtract: 'ocr:extract',
  OcrSearchable: 'ocr:searchable',
  OcrSaveText: 'ocr:save-text',

  // Módulo: stamp (marca de agua, encabezado/pie, numeración)
  StampApply: 'stamp:apply',

  // Módulo: redact
  RedactApply: 'redact:apply',

  // Módulo: combine (unir varios / dividir)
  CombineMerge: 'combine:merge',
  CombineSplit: 'combine:split',

  // Módulo: compare
  ComparePick: 'compare:pick',

  // Módulo: separations (separación de colores con Ghostscript)
  SeparationsRender: 'separations:render',
  SeparationsExport: 'separations:export',
  SeparationsExportGray: 'separations:export-gray'
} as const

export type IpcChannel = (typeof IpcChannel)[keyof typeof IpcChannel]

/** Resultado uniforme de toda operación IPC: nunca lanzamos a través del puente. */
export type IpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: IpcError }

export interface IpcError {
  code: IpcErrorCode
  message: string
}

export type IpcErrorCode =
  | 'CANCELLED' // el usuario cerró un diálogo
  | 'NOT_FOUND' // archivo inexistente
  | 'INVALID_PDF' // archivo no es un PDF válido
  | 'IO_ERROR' // fallo de lectura/escritura
  | 'NO_DOCUMENT' // operación sobre documento que no está abierto
  | 'WRONG_PASSWORD' // contraseña incorrecta al descifrar
  | 'DECRYPT_UNSUPPORTED' // no se puede descifrar (falta Ghostscript)
  | 'GHOSTSCRIPT_MISSING' // la función requiere Ghostscript y no está instalado
  | 'READ_ONLY' // el PDF está protegido: se puede ver pero no modificar (aún)
  | 'CONFLICT' // el documento cambió mientras se preparaba la operación (reintentar)
  | 'UNKNOWN'

// ---------------------------------------------------------------------------
// DTOs (Data Transfer Objects) — lo que viaja por el puente IPC.
// Son objetos planos serializables (sin clases, sin Buffers crudos grandes).
// ---------------------------------------------------------------------------

/** Identifica un documento abierto en la sesión del main process. */
export type DocumentId = string

/** Metadatos visibles del documento. */
/** Un tamaño de página presente en el documento y cuántas páginas lo usan. */
export interface PageSizeGroup {
  widthPt: number
  heightPt: number
  /** Etiqueta lista para mostrar, p. ej. "21.6 × 27.9 cm · Carta". */
  label: string
  count: number
}

export interface DocumentMetadataDTO {
  title: string | null
  author: string | null
  subject: string | null
  keywords: string | null
  creator: string | null
  producer: string | null
  creationDate: string | null
  modificationDate: string | null
  /** Número de páginas. */
  pageCount: number
  /** Tamaño del archivo en bytes. */
  fileSize: number
  /** Versión del PDF (p. ej. "1.7"), o null si no se detecta. */
  pdfVersion: string | null
  /** Si el documento está cifrado. */
  encrypted: boolean
  /** Espacio(s) de color detectado(s), etiqueta legible (heurístico). */
  colorSpace: string
  /** Tamaños de página agrupados (uno por tamaño distinto). */
  pageSizes: PageSizeGroup[]
}

/**
 * Por qué un documento abierto es de solo lectura:
 * - 'needs-password': cifrado con contraseña de apertura que aún no se ha introducido.
 * - 'restricted': sus permisos no permiten modificarlo; se puede desbloquear con la
 *   contraseña de propietario.
 * - 'undecryptable': cifrado con un método que no se ha podido descifrar.
 * Editar un PDF que sigue cifrado en memoria lo corrompía; por eso se bloquea.
 */
export type ReadOnlyReason = 'needs-password' | 'restricted' | 'undecryptable'

/** Giro relativo a aplicar a una página, en grados (múltiplos de 90). */
export type RotationDelta = 90 | 180 | 270 | -90

/** Resumen de un documento recién abierto que necesita el renderer. */
export interface OpenDocumentDTO {
  id: DocumentId
  filePath: string | null
  fileName: string
  pageCount: number
  /**
   * Bytes del PDF (binario) para que pdf.js lo renderice en el renderer. Se envía
   * como Uint8Array (no base64) para evitar el coste de codificar/decodificar y
   * ~33% de memoria extra en cada edición/deshacer.
   */
  data: Uint8Array
  isDirty: boolean
  /** null = editable. Si no, por qué solo se puede ver (ver ReadOnlyReason). */
  readOnly: ReadOnlyReason | null
  /**
   * Versión de los bytes (sube con cada cambio). Las operaciones que el renderer
   * prepara rasterizando (censurar, PDF buscable, comprimir rasterizando) la envían
   * para detectar que el documento cambió mientras tanto.
   */
  revision: number
}

// ---------------------------------------------------------------------------
// Anotaciones. Todas las coordenadas son NORMALIZADAS al tamaño de la página
// (0..1), con el origen arriba-izquierda (estilo pantalla). Así son
// independientes del zoom; el backend las convierte a puntos PDF al grabarlas.
// ---------------------------------------------------------------------------

export type AnnotationColor = string // hex, p. ej. '#ffeb3b'

/** Área rectangular normalizada (x,y = esquina superior izquierda). */
export interface RectArea {
  x: number
  y: number
  w: number
  h: number
}

export interface Point {
  x: number
  y: number
}

interface BaseAnnotation {
  id: string
  page: number // 1-based
  color: AnnotationColor
}

export interface HighlightAnnotation extends BaseAnnotation {
  type: 'highlight'
  rect: RectArea
}
export interface UnderlineAnnotation extends BaseAnnotation {
  type: 'underline'
  rect: RectArea
}
export interface RectAnnotation extends BaseAnnotation {
  type: 'rect'
  rect: RectArea
}
export interface InkAnnotation extends BaseAnnotation {
  type: 'ink'
  points: Point[]
  width: number // grosor, fracción del ancho de página
}
export interface NoteAnnotation extends BaseAnnotation {
  type: 'note'
  pos: Point
  text: string
}
export interface TextAnnotation extends BaseAnnotation {
  type: 'text'
  pos: Point
  text: string
  /** Tamaño de fuente como fracción de la altura de página. */
  size: number
}
export interface ImageAnnotation extends BaseAnnotation {
  type: 'image'
  rect: RectArea
  /** Imagen (firma) en base64, sin prefijo data:. */
  dataBase64: string
  format: 'png' | 'jpg'
}

export type Annotation =
  | HighlightAnnotation
  | UnderlineAnnotation
  | RectAnnotation
  | InkAnnotation
  | NoteAnnotation
  | TextAnnotation
  | ImageAnnotation

export type AnnotationType = Annotation['type']

// ---------------------------------------------------------------------------
// Seguridad: cifrado del PDF con contraseña y permisos.
// ---------------------------------------------------------------------------

/** Permisos que se conceden al abrir con la contraseña de usuario. */
export interface SecurityPermissions {
  printing: boolean
  copying: boolean
  modifying: boolean
}

export interface ProtectOptions {
  /** Contraseña necesaria para abrir el documento. */
  userPassword: string
  /** Contraseña con acceso total (cambiar permisos). Si se omite, se usa la de usuario. */
  ownerPassword?: string
  permissions: SecurityPermissions
}

// ---------------------------------------------------------------------------
// Optimización / compresión.
// ---------------------------------------------------------------------------

/** Una página ya rasterizada en el renderer, lista para reensamblar en el main. */
export interface RasterPage {
  /** Imagen JPEG de la página, en base64 (sin el prefijo data:). */
  jpegBase64: string
  /** Dimensiones de la página en puntos PDF (1/72"). */
  widthPt: number
  heightPt: number
}

// ---------------------------------------------------------------------------
// Conversión PDF <-> imágenes.
// ---------------------------------------------------------------------------

export type ImageFormat = 'png' | 'jpg'

/**
 * Tamaño de página al crear un PDF desde imágenes: Carta, A4 (orientadas según la
 * imagen, que se centra) o el de la propia imagen (a 72 ppp, como mucho un A4).
 */
export type ImagePageSize = 'letter' | 'a4' | 'image'

// ---------------------------------------------------------------------------
// Formularios.
// ---------------------------------------------------------------------------

export type FormFieldType =
  | 'text'
  | 'checkbox'
  | 'radio'
  | 'dropdown'
  | 'optionlist'
  | 'button'
  | 'signature'
  | 'unknown'

/** Un campo de formulario tal como lo ve la UI. */
export interface FormFieldDTO {
  name: string
  type: FormFieldType
  /** Valor textual actual (vacío si no aplica). */
  value: string
  /** Estado actual para checkbox. */
  checked: boolean
  /** Opciones disponibles para radio/dropdown/optionlist. */
  options: string[]
  /** true si el campo no es editable (button/signature). */
  readOnly: boolean
}

/** Valor a escribir en un campo al rellenar. */
export interface FormFieldValue {
  name: string
  value: string | boolean
}

/** Definición de un campo nuevo a crear (coordenadas normalizadas 0..1, origen arriba). */
export interface NewFormField {
  type: 'text' | 'checkbox' | 'dropdown'
  name: string
  page: number // 1-based
  rect: RectArea
  options: string[] // solo para dropdown
}

// ---------------------------------------------------------------------------
// OCR (reconocimiento de texto). El renderer rasteriza; el main hace el OCR
// (tesseract.js en Node) y ensambla el PDF buscable.
// ---------------------------------------------------------------------------

export type OcrLang = 'spa' | 'eng'

/** Página rasterizada que se envía al main para OCR / PDF buscable. */
export interface OcrInputPage {
  /** Página del documento (1-based) a la que corresponde la imagen. */
  pageNumber: number
  /** La página TAL COMO SE VE (CropBox y rotación aplicados), en JPEG. */
  jpegBase64: string
  imgWidthPx: number
  imgHeightPx: number
}

// ---------------------------------------------------------------------------
// Sellos: marca de agua, encabezado/pie y numeración de páginas.
// En los textos se admiten placeholders: {page}, {total}, {date}.
// ---------------------------------------------------------------------------

/** Texto en tres posiciones (izquierda / centro / derecha) de un encabezado o pie. */
export interface HeaderFooter {
  left: string
  center: string
  right: string
}

export interface StampConfig {
  /** Marca de agua (vacío = no se aplica). */
  watermarkText: string
  watermarkOpacity: number // 0..1
  watermarkColor: string // hex
  watermarkDiagonal: boolean
  header: HeaderFooter
  footer: HeaderFooter
  hfFontSize: number // tamaño de fuente de encabezado/pie en puntos
  hfColor: string // hex
  margin: number // margen desde el borde, en puntos
}

// ---------------------------------------------------------------------------
// Redacción: las páginas con zonas a tachar se rasterizan (con los recuadros
// negros quemados) y reemplazan a la original; así el contenido bajo el recuadro
// desaparece de verdad. Las páginas sin redacción se conservan intactas.
// ---------------------------------------------------------------------------

export interface RedactedPage {
  pageIndex: number // 0-based
  jpegBase64: string
  widthPt: number
  heightPt: number
}

// ---------------------------------------------------------------------------
// Separación de colores (prepress). Ghostscript genera una plancha por tinta
// (CMYK + tintas planas) como TIFF en escala de grises; el renderer las muestra.
// ---------------------------------------------------------------------------

/** Espacio de color en el que se separa una página. */
export type SeparationSpace = 'cmyk' | 'rgb'
/** Modo elegido por el usuario: 'auto' detecta el espacio original del documento. */
export type SeparationMode = 'auto' | SeparationSpace

/** Cobertura de tinta (fracción 0..1) por canal de proceso, medida con Ghostscript inkcov. */
export interface InkCoverage {
  c: number
  m: number
  y: number
  k: number
}

// ---------------------------------------------------------------------------
// Ventanas y pestañas. Cada ventana tiene sus pestañas; una pestaña se puede
// mover a otra ventana (arrastrándola o con «Mover a una ventana nueva»). El
// documento sigue en el main; lo que viaja es su estado en la interfaz.
// ---------------------------------------------------------------------------

/** Documento abierto en una ventana (lo que el main necesita saber de cada pestaña). */
export interface WindowDocumentDTO {
  id: DocumentId
  filePath: string | null
  /** Nombre que muestra la pestaña (para la pestaña provisional al arrastrarla). */
  fileName: string
}

/** Punto del documento que se está viendo. */
export interface TabViewDTO {
  /** Página (1-based) que está en la línea de referencia. */
  page: number
  /** Dónde cae esa línea dentro de la página (0 = borde superior, 1 = inferior). */
  fraction: number
  /** Centro horizontal visible, como fracción del ancho desplazable. */
  centerX: number
}

/** Estado de una pestaña que vive en la interfaz y viaja con ella a otra ventana. */
export interface TabStateDTO {
  /** Historial de deshacer/rehacer (snapshots del PDF). */
  undo: Uint8Array[]
  redo: Uint8Array[]
  zoom: number
  /** Dónde se estaba viendo (null = desde el principio). */
  view: TabViewDTO | null
  /** Es el manual de la primera ejecución (al cerrarlo se ofrece guardar una copia). */
  firstRunManual: boolean
}

/** Pestaña que llega a otra ventana: el documento tal como está en el main + su estado. */
export interface TabTransferDTO {
  doc: OpenDocumentDTO
  state: TabStateDTO
}

/** Rectángulo en px CSS (coordenadas de la ventana, salvo que se diga otra cosa). */
export interface RectDTO {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Barra de pestañas de una ventana, en coordenadas de la ventana: el main la usa para
 * saber sobre qué barra (y en qué hueco) está una pestaña arrastrada desde otra.
 * `bar` es null si la ventana no tiene pestañas (toda la ventana acepta la pestaña).
 */
export interface TabStripDTO {
  bar: RectDTO | null
  /** Extensión horizontal de cada pestaña, en orden. */
  tabs: { left: number; right: number }[]
}

/** La pestaña arrastrada sale de la barra de su ventana. */
export interface TabDetachDTO {
  docId: DocumentId
  /**
   * Punto del puntero dentro de una ventana nueva cuya primera pestaña fuera la
   * arrastrada (px desde la esquina del contenido): la ventana se coloca para que ese
   * punto quede bajo el puntero.
   */
  grabX: number
  grabY: number
  /**
   * Dónde se pulsó la pestaña en esta ventana (px desde la esquina del contenido): si
   * se arrastra la ventana entera, ese punto sigue bajo el puntero.
   */
  pressX: number
  pressY: number
  /** Posición del puntero en la pantalla. */
  screenX: number
  screenY: number
}

/** Posición del puntero en la pantalla durante el arrastre. */
export interface TabPointDTO {
  screenX: number
  screenY: number
}

/** Fin del arrastre de una pestaña, en la ventana de origen. */
export interface TabDragEndDTO extends TabPointDTO {
  /** Esc: la pestaña vuelve a su sitio (y la ventana movida, a su posición). */
  cancelled: boolean
}

/**
 * Cómo acabó el arrastre separado de la barra: la pestaña se fue a otra ventana
 * (`moved`), su ventana se quedó donde se soltó (`stayed`, era su única pestaña) o
 * vuelve a su sitio (`cancelled`).
 */
export type TabDragOutcome = 'moved' | 'stayed' | 'cancelled'

/**
 * Para la ventana de reserva mientras se arrastra una pestaña fuera de su ventana: la
 * pestaña provisional y la captura de la ventana de origen (JPEG; null hasta tenerla).
 */
export interface TabPreviewDTO {
  fileName: string
  image: Uint8Array | null
}

/** Pestaña arrastrada desde otra ventana sobre la barra de esta: dónde caería. */
export interface TabDropPreviewDTO {
  index: number
  fileName: string
}

/** El main entrega una pestaña a esta ventana (en el hueco `index`). */
export interface TabAdoptDTO {
  transfer: TabTransferDTO
  index: number
}

/** Mapa de canal -> firma (request, response). Habilita tipado fuerte del bridge. */
export interface IpcApi {
  [IpcChannel.DocumentOpen]: {
    request: void
    response: IpcResult<OpenDocumentDTO>
  }
  [IpcChannel.DocumentOpenPath]: {
    request: { filePath: string }
    response: IpcResult<OpenDocumentDTO>
  }
  [IpcChannel.DocumentSave]: {
    request: { id: DocumentId }
    response: IpcResult<{ filePath: string }>
  }
  [IpcChannel.DocumentSaveAs]: {
    request: { id: DocumentId }
    response: IpcResult<{ filePath: string }>
  }
  [IpcChannel.DocumentMetadata]: {
    request: { id: DocumentId }
    response: IpcResult<DocumentMetadataDTO>
  }
  [IpcChannel.DocumentUnlock]: {
    request: { id: DocumentId; password: string }
    response: IpcResult<OpenDocumentDTO>
  }
  [IpcChannel.DocumentClose]: {
    request: { id: DocumentId }
    response: IpcResult<{ id: DocumentId }>
  }
  // Abre el diálogo de impresión nativo del SO con el documento actual.
  [IpcChannel.DocumentPrint]: {
    request: { id: DocumentId }
    response: IpcResult<{ printed: boolean }>
  }
  // Exporta una COPIA del documento actual (con sus cambios aplicados) a un PDF
  // nuevo, sin cambiar el archivo asociado a la pestaña.
  [IpcChannel.DocumentExportCopy]: {
    request: { id: DocumentId }
    response: IpcResult<{ filePath: string }>
  }
  // Restaura los bytes del documento a un estado anterior (deshacer/rehacer).
  [IpcChannel.DocumentRestore]: {
    request: { id: DocumentId; data: Uint8Array }
    response: IpcResult<OpenDocumentDTO>
  }

  // -- pages --
  // Las operaciones que mutan el documento devuelven el OpenDocumentDTO
  // actualizado (nuevos bytes, pageCount e isDirty) para que la UI se refresque.
  [IpcChannel.PagesRotate]: {
    request: { id: DocumentId; pageIndices: number[]; delta: RotationDelta }
    response: IpcResult<OpenDocumentDTO>
  }
  [IpcChannel.PagesDelete]: {
    request: { id: DocumentId; pageIndices: number[] }
    response: IpcResult<OpenDocumentDTO>
  }
  [IpcChannel.PagesReorder]: {
    request: { id: DocumentId; order: number[] }
    response: IpcResult<OpenDocumentDTO>
  }
  [IpcChannel.PagesDuplicate]: {
    request: { id: DocumentId; pageIndices: number[] }
    response: IpcResult<OpenDocumentDTO>
  }
  [IpcChannel.PagesInsert]: {
    request: { id: DocumentId; atIndex: number }
    response: IpcResult<OpenDocumentDTO>
  }
  [IpcChannel.PagesExtract]: {
    request: { id: DocumentId; pageIndices: number[] }
    response: IpcResult<{ filePath: string }>
  }

  // -- annotations --
  // Graba ("burn") las anotaciones en el contenido del PDF y devuelve el doc
  // actualizado. Tras grabar, la capa de overlay del renderer se vacía.
  [IpcChannel.AnnotationsBurn]: {
    request: { id: DocumentId; annotations: Annotation[] }
    response: IpcResult<OpenDocumentDTO>
  }
  [IpcChannel.AnnotationsPickImage]: {
    request: void
    response: IpcResult<{ dataBase64: string; format: 'png' | 'jpg' }>
  }

  // -- security --
  // Exporta una COPIA cifrada del documento (no altera el abierto en sesión,
  // que sigue siendo visible sin contraseña en el visor).
  [IpcChannel.SecurityProtect]: {
    request: { id: DocumentId; options: ProtectOptions }
    response: IpcResult<{ filePath: string }>
  }

  // -- optimize --
  // Ambas reemplazan el documento en sesión por su versión optimizada.
  [IpcChannel.OptimizeLossless]: {
    request: { id: DocumentId }
    response: IpcResult<OpenDocumentDTO>
  }
  [IpcChannel.OptimizeRebuildFromImages]: {
    request: { id: DocumentId; pages: RasterPage[]; baseRevision: number }
    response: IpcResult<OpenDocumentDTO>
  }

  // -- convert --
  // PDF -> imágenes, PÁGINA A PÁGINA (antes se rasterizaban todas en memoria y se
  // enviaban de golpe): begin pide la carpeta y crea en ella una subcarpeta nueva
  // (nunca sobrescribe), write escribe cada imagen según se rasteriza y end cierra.
  [IpcChannel.ConvertBeginExport]: {
    request: { baseName: string; format: ImageFormat; total: number }
    response: IpcResult<{ exportId: string; dir: string }>
  }
  [IpcChannel.ConvertWriteImage]: {
    request: { exportId: string; pageNumber: number; data: Uint8Array }
    response: IpcResult<void>
  }
  [IpcChannel.ConvertEndExport]: {
    request: { exportId: string }
    response: IpcResult<{ dir: string; count: number }>
  }
  // Imágenes -> PDF: independiente del documento abierto. El main pide los
  // archivos de imagen y ensambla un PDF (una página por imagen).
  [IpcChannel.ConvertImagesToPdf]: {
    request: { pageSize: ImagePageSize }
    response: IpcResult<{ filePath: string }>
  }

  // -- forms --
  [IpcChannel.FormsList]: {
    request: { id: DocumentId }
    response: IpcResult<FormFieldDTO[]>
  }
  [IpcChannel.FormsFill]: {
    request: { id: DocumentId; values: FormFieldValue[]; flatten: boolean }
    response: IpcResult<OpenDocumentDTO>
  }
  [IpcChannel.FormsCreate]: {
    request: { id: DocumentId; fields: NewFormField[] }
    response: IpcResult<OpenDocumentDTO>
  }

  // -- ocr --
  [IpcChannel.OcrExtract]: {
    request: { lang: OcrLang; images: string[] } // base64 por página
    response: IpcResult<{ text: string }>
  }
  [IpcChannel.OcrSearchable]: {
    request: { id: DocumentId; lang: OcrLang; pages: OcrInputPage[]; baseRevision: number }
    response: IpcResult<OpenDocumentDTO>
  }
  [IpcChannel.OcrSaveText]: {
    request: { text: string }
    response: IpcResult<{ filePath: string }>
  }

  // -- stamp --
  [IpcChannel.StampApply]: {
    request: { id: DocumentId; config: StampConfig }
    response: IpcResult<OpenDocumentDTO>
  }

  // -- redact --
  [IpcChannel.RedactApply]: {
    request: { id: DocumentId; pages: RedactedPage[]; baseRevision: number }
    response: IpcResult<OpenDocumentDTO>
  }

  // -- combine --
  // merge: elige varios PDF y los une en uno nuevo. split: parte el documento
  // actual en archivos de `everyN` páginas (1 = una página por archivo).
  [IpcChannel.CombineMerge]: {
    request: void
    response: IpcResult<{ filePath: string; pageCount: number }>
  }
  [IpcChannel.CombineSplit]: {
    request: { id: DocumentId; everyN: number }
    response: IpcResult<{ dir: string; count: number }>
  }

  // -- compare --
  // Elige un segundo PDF y devuelve sus bytes para compararlo en el renderer.
  [IpcChannel.ComparePick]: {
    request: void
    response: IpcResult<{ dataBase64: string; fileName: string }>
  }

  // -- separations --
  // Rasteriza la página al espacio adecuado (CMYK con tiff32nc, RGB con tiff24nc)
  // y devuelve el TIFF en base64 + el espacio usado; el renderer separa los canales.
  // mode='auto' detecta el espacio original del documento.
  [IpcChannel.SeparationsRender]: {
    request: { id: DocumentId; pageNumber: number; dpi: number; mode: SeparationMode }
    response: IpcResult<{ space: SeparationSpace; tiffBase64: string }>
  }
  [IpcChannel.SeparationsExport]: {
    request: { files: { name: string; pngBase64: string }[] }
    response: IpcResult<{ dir: string; count: number }>
  }
  // Exporta el documento completo a PDF en grises = una sola tinta negra (canal
  // K), vectorial. Devuelve también la cobertura de tinta medida para verificar
  // que C/M/Y quedan a cero.
  [IpcChannel.SeparationsExportGray]: {
    request: { id: DocumentId }
    response: IpcResult<{ filePath: string; ink: InkCoverage | null }>
  }
}

// ---------------------------------------------------------------------------
// API expuesta al renderer (window.api). Fuente única compartida por el
// preload (que la implementa) y el renderer (que la consume).
// ---------------------------------------------------------------------------

export interface AppApi {
  document: {
    open(): Promise<IpcResult<OpenDocumentDTO>>
    openPath(filePath: string): Promise<IpcResult<OpenDocumentDTO>>
    save(id: DocumentId): Promise<IpcResult<{ filePath: string }>>
    saveAs(id: DocumentId): Promise<IpcResult<{ filePath: string }>>
    metadata(id: DocumentId): Promise<IpcResult<DocumentMetadataDTO>>
    /** Descifra en memoria un PDF protegido para poder editarlo (con la contraseña). */
    unlock(id: DocumentId, password: string): Promise<IpcResult<OpenDocumentDTO>>
    close(id: DocumentId): Promise<IpcResult<{ id: DocumentId }>>
    print(id: DocumentId): Promise<IpcResult<{ printed: boolean }>>
    exportCopy(id: DocumentId): Promise<IpcResult<{ filePath: string }>>
    restore(id: DocumentId, data: Uint8Array): Promise<IpcResult<OpenDocumentDTO>>
  }
  pages: {
    rotate(
      id: DocumentId,
      pageIndices: number[],
      delta: RotationDelta
    ): Promise<IpcResult<OpenDocumentDTO>>
    remove(id: DocumentId, pageIndices: number[]): Promise<IpcResult<OpenDocumentDTO>>
    reorder(id: DocumentId, order: number[]): Promise<IpcResult<OpenDocumentDTO>>
    duplicate(id: DocumentId, pageIndices: number[]): Promise<IpcResult<OpenDocumentDTO>>
    insert(id: DocumentId, atIndex: number): Promise<IpcResult<OpenDocumentDTO>>
    extract(id: DocumentId, pageIndices: number[]): Promise<IpcResult<{ filePath: string }>>
  }
  annotations: {
    burn(id: DocumentId, annotations: Annotation[]): Promise<IpcResult<OpenDocumentDTO>>
    pickImage(): Promise<IpcResult<{ dataBase64: string; format: 'png' | 'jpg' }>>
  }
  security: {
    protect(id: DocumentId, options: ProtectOptions): Promise<IpcResult<{ filePath: string }>>
  }
  optimize: {
    lossless(id: DocumentId): Promise<IpcResult<OpenDocumentDTO>>
    rebuildFromImages(
      id: DocumentId,
      pages: RasterPage[],
      baseRevision: number
    ): Promise<IpcResult<OpenDocumentDTO>>
  }
  convert: {
    beginExport(
      baseName: string,
      format: ImageFormat,
      total: number
    ): Promise<IpcResult<{ exportId: string; dir: string }>>
    writeImage(exportId: string, pageNumber: number, data: Uint8Array): Promise<IpcResult<void>>
    endExport(exportId: string): Promise<IpcResult<{ dir: string; count: number }>>
    imagesToPdf(pageSize: ImagePageSize): Promise<IpcResult<{ filePath: string }>>
  }
  forms: {
    list(id: DocumentId): Promise<IpcResult<FormFieldDTO[]>>
    fill(
      id: DocumentId,
      values: FormFieldValue[],
      flatten: boolean
    ): Promise<IpcResult<OpenDocumentDTO>>
    create(id: DocumentId, fields: NewFormField[]): Promise<IpcResult<OpenDocumentDTO>>
  }
  ocr: {
    extract(lang: OcrLang, images: string[]): Promise<IpcResult<{ text: string }>>
    searchable(
      id: DocumentId,
      lang: OcrLang,
      pages: OcrInputPage[],
      baseRevision: number
    ): Promise<IpcResult<OpenDocumentDTO>>
    saveText(text: string): Promise<IpcResult<{ filePath: string }>>
  }
  stamp: {
    apply(id: DocumentId, config: StampConfig): Promise<IpcResult<OpenDocumentDTO>>
  }
  redact: {
    apply(id: DocumentId, pages: RedactedPage[], baseRevision: number): Promise<IpcResult<OpenDocumentDTO>>
  }
  combine: {
    merge(): Promise<IpcResult<{ filePath: string; pageCount: number }>>
    split(id: DocumentId, everyN: number): Promise<IpcResult<{ dir: string; count: number }>>
  }
  compare: {
    pick(): Promise<IpcResult<{ dataBase64: string; fileName: string }>>
  }
  separations: {
    render(
      id: DocumentId,
      pageNumber: number,
      dpi: number,
      mode: SeparationMode
    ): Promise<IpcResult<{ space: SeparationSpace; tiffBase64: string }>>
    exportFiles(
      files: { name: string; pngBase64: string }[]
    ): Promise<IpcResult<{ dir: string; count: number }>>
    exportGray(id: DocumentId): Promise<IpcResult<{ filePath: string; ink: InkCoverage | null }>>
  }
  system: {
    /** Devuelve la ruta en disco de un File arrastrado (Electron webUtils). */
    getPathForFile(file: unknown): string
    /** Plataforma del SO ('darwin' | 'win32' | 'linux'). */
    platform: string
  }
  app: {
    /** Informa al main de si el documento tiene cambios sin guardar (para el aviso al cerrar). */
    setDirty(dirty: boolean): void
    /** Revela un archivo en el explorador del SO (Finder / Explorador). */
    reveal(filePath: string): void
    /** Reproduce el sonido de alerta del sistema (p. ej. clic fuera de un modal). */
    beep(): void
    /** Ruta del manual de usuario empaquetado, o null si no existe. */
    manualPath(): Promise<string | null>
    /** true SOLO la primera vez que se abre la app tras instalar (deja una marca). */
    firstRun(): Promise<boolean>
    /** Recoge los PDFs que el SO pidió abrir antes de montar la UI (y marca listo). */
    takePendingOpen(): Promise<string[]>
    /** De una lista de rutas (p. ej. los recientes), las que siguen existiendo en disco. */
    existingPaths(paths: string[]): Promise<string[]>
    /** Escucha aperturas de PDF solicitadas por el SO mientras la app corre. Devuelve unsubscribe. */
    onOpenPath(cb: (path: string) => void): () => void
    /**
     * El usuario cerró la ventana con cambios sin guardar: el renderer confirma que
     * lo recibió (`closeRequestAck`), resuelve cada documento y responde con
     * `closeRequestDone(true)` para cerrar o `false` si se canceló.
     */
    onCloseRequested(cb: () => void): () => void
    closeRequestAck(): void
    closeRequestDone(approved: boolean): void
    /** Diálogo nativo de cambios sin guardar. Devuelve la acción elegida. */
    confirmUnsaved(opts: {
      message: string
      detail: string
      saveLabel: string
    }): Promise<'save' | 'cancel' | 'discard'>
    /**
     * Documentos abiertos en esta ventana, en orden. Con ellos el main evita abrir dos
     * veces el mismo archivo en dos ventanas y cierra los que quedan al cerrarla.
     */
    setDocuments(docs: WindowDocumentDTO[]): void
    /**
     * Si el archivo ya está abierto en OTRA ventana, la trae al frente con esa pestaña
     * activa y devuelve true: no hay que abrirlo otra vez.
     */
    focusDocument(filePath: string): Promise<boolean>
    /** Abre una ventana nueva, vacía. */
    newWindow(): void
  }
  /** Mover pestañas entre ventanas (arrastrándolas o con el menú de la pestaña). */
  tabs: {
    /** Empezó a arrastrarse una pestaña: el main prepara la ventana de reserva. */
    prewarm(): void
    /** Geometría de la barra de pestañas de esta ventana (cuando cambia). */
    reportStrip(strip: TabStripDTO): void
    /**
     * La pestaña arrastrada sale de la barra: el main muestra una ventana con ella bajo
     * el puntero (`detached`) o, si es la única de la ventana, mueve la ventana entera
     * (`window`; `none` si no se puede, p. ej. en pantalla completa). Resuelve cuando la
     * captura de la ventana ya está hecha.
     */
    detach(info: TabDetachDTO): Promise<IpcResult<'detached' | 'window' | 'none'>>
    /** El puntero se movió (pestaña fuera de su barra). */
    dragMove(point: TabPointDTO): void
    /** La pestaña separada vuelve a la barra de su ventana (se oculta la ventana nueva). */
    reattach(): void
    /** Se soltó (o se canceló con Esc) la pestaña separada de su barra. */
    dragEnd(info: TabDragEndDTO): Promise<IpcResult<TabDragOutcome>>
    /** (Ventana de reserva) pestaña provisional y captura mientras se arrastra; null = nada. */
    onPreview(cb: (preview: TabPreviewDTO | null) => void): () => void
    /** Pestaña de otra ventana sobre la barra de esta: dónde caería (null = ya no está). */
    onDropPreview(cb: (preview: TabDropPreviewDTO | null) => void): () => void
    /** El main entrega una pestaña a esta ventana. */
    onAdopt(cb: (adopt: TabAdoptDTO) => void): () => void
    /** Mueve una pestaña de esta ventana a una ventana nueva. */
    moveToNewWindow(docId: DocumentId): Promise<IpcResult<void>>
    /** Pestaña con la que se abrió esta ventana (si se creó al separar una), o null. */
    takeInitial(): Promise<TabTransferDTO | null>
    /** La pestaña recibida ya se muestra aquí: el main la quita de la ventana de origen. */
    adopted(docId: DocumentId): void
    /** El main pide el estado de una pestaña de esta ventana para moverla a otra. */
    onStateRequest(cb: (request: { requestId: string; docId: DocumentId }) => void): () => void
    /** Respuesta a `onStateRequest` (null si no se pudo, p. ej. cambios sin grabar que fallaron). */
    stateResponse(requestId: string, state: TabStateDTO | null): void
    /** La pestaña ya está en otra ventana: quitarla de esta SIN cerrar el documento. */
    onReleased(cb: (docId: DocumentId) => void): () => void
    /** Se pidió abrir en otra ventana un archivo que está aquí: activar su pestaña. */
    onActivate(cb: (docId: DocumentId) => void): () => void
  }
}
