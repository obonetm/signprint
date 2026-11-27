import { useEffect, useState, useRef, type SVGProps } from 'react';
import api from '../../lib/api';
import { Rnd } from 'react-rnd';
import { Document, Page, pdfjs } from 'react-pdf';
import { Loader2, PenTool, Type, CheckSquare, X } from 'lucide-react';
import type { EvidenceLevel } from '../../features/signatures/biometrics/evidence';
import type { DocSignerRole } from '../../features/signatures/signers';
import { FIELD_TYPE_LABEL, isSignatureType, type FieldType } from '../../features/signatures/fields';
import { TEMPLATE_CANVAS_WIDTH } from '../../features/signatures/geometry';

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
 'pdfjs-dist/build/pdf.worker.min.mjs',
 import.meta.url,
).toString();

/** B2: todos los tipos de campo (frontend-tablet/src/features/signatures/fields.ts). */
export type ElementType = FieldType;

export interface TemplateElement {
 id: string;
 type: ElementType;
 x: number;
 y: number;
 width: number;
 height: number;
 page: number;
 /** B2: texto visible del campo */
 label?: string;
 /** B2: obligatorio (texto, número, desplegable, casilla, grupo de opciones) */
 required?: boolean;
 /** B2 (desplegable) */
 options?: string[];
 /** B2 (radio) */
 group?: string;
 value?: string;
 /** B2 (número) */
 min?: number;
 max?: number;
 /** A3 (solo firma): nivel mínimo de evidencia exigido */
 minEvidenceLevel?: EvidenceLevel;
 /** A3 (solo firma): admitir firmar por debajo del mínimo con justificación auditada */
 allowEvidenceOverride?: boolean;
 /** B1 (solo firma): quién firma este campo; sin rol, el paciente */
 signerRole?: DocSignerRole;
 /** B1 (solo firma): el firmante puede no firmar */
 signerOptional?: boolean;
 /** B3 (campos de valor): quién lo rellena en la tablet; sin él, el profesional */
 filledBy?: DocSignerRole;
}

/**
 * PDF que se entrega a react-pdf. Un archivo local se usa tal cual; una URL del servidor se descarga con el
 * cliente `api` (lleva la sesión y el departamento): la ruta de descarga exige `Authorization`, que react-pdf
 * no envía por su cuenta. `undefined` mientras descarga; `null` si la descarga falla.
 */
function usePdfFile(source: string | File | null): File | Blob | null | undefined {
 const [blob, setBlob] = useState<{ url: string; data: Blob | null } | null>(null);
 const url = typeof source === 'string' ? source : null;

 useEffect(() => {
 if (!url) return;
 let active = true;
 api.get<Blob>(url, { responseType: 'blob' })
 .then(res => { if (active) setBlob({ url, data: res.data }); })
 .catch((err: unknown) => {
 console.error('[TemplatePdfCanvas] Error descargando el PDF de la plantilla:', err);
 if (active) setBlob({ url, data: null });
 });
 return () => { active = false; };
 }, [url]);

 if (source === null || source instanceof File) return source;
 return blob?.url === url ? blob.data : undefined;
}

function PdfLoading() {
 return (
 <div className="flex justify-center items-center h-[1131px] w-[800px] text-text-neutral bg-white">
 <Loader2 size={32} className="animate-spin"/>
 </div>
 );
}

function PdfError() {
 return (
 <div className="flex flex-col justify-center items-center h-[1131px] w-[800px] text-red-500 bg-red-50">
 <p className="font-semibold">Error al cargar el PDF.</p>
 <p className="text-sm mt-1 text-red-400">Es posible que el archivo ya no exista en el servidor.</p>
 </div>
 );
}

interface TemplatePdfCanvasProps {
 pdfSource: string | File | null;
 elements: TemplateElement[];
 onUpdateElement: (id: string, partial: Partial<TemplateElement>) => void;
 onRemoveElement: (id: string) => void;
 currentPage: number;
 setCurrentPage: (updater: number | ((prev: number) => number)) => void;
}

export function TemplatePdfCanvas({ 
 pdfSource, 
 elements, 
 onUpdateElement, 
 onRemoveElement,
 currentPage,
 setCurrentPage
}: TemplatePdfCanvasProps) {
 const [numPages, setNumPages] = useState<number>(0);
 const containerRef = useRef<HTMLDivElement>(null);
 const pdfFile = usePdfFile(pdfSource);

 const currentPageElements = elements.filter(el => el.page === currentPage);

 function renderDraggableElement(el: TemplateElement) {
 return (
 <Rnd
 key={el.id}
 bounds="parent"
 position={{ x: el.x, y: el.y }}
 size={{ width: el.width, height: el.height }}
 onDragStop={(_e, d) => {
 onUpdateElement(el.id, { x: d.x, y: d.y });
 }}
 onResizeStop={(_e, _direction, ref, _delta, position) => {
 onUpdateElement(el.id, {
 width: parseInt(ref.style.width, 10),
 height: parseInt(ref.style.height, 10),
 ...position,
 });
 }}
 className={`absolute flex flex-col group ${isSignatureType(el.type) ? 'border-2 border-blue-500 bg-brand-500/10' :
 el.type === 'checkbox' || el.type === 'radio' ? 'border-2 border-emerald-500 bg-emerald-500/10' :
 el.type === 'fecha' || el.type === 'nombre' ? 'border-2 border-dashed border-gray-500 bg-gray-500/10' :
 'border-2 border-purple-500 bg-purple-500/10'
 }`}
 >
 {/* Etiqueta del elemento */}
 <div className="absolute -top-6 left-0 bg-surface-dark text-white text-[10px] px-2 py-0.5 rounded opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-20">
 {FIELD_TYPE_LABEL[el.type]}{el.label ? ` · ${el.label}` : ''} ({Math.round(el.width)}x{Math.round(el.height)})
 </div>

 {/* Botón borrar */}
 <button
 onClick={() => onRemoveElement(el.id)}
 className="absolute -top-3 -right-3 bg-red-500 text-white rounded-full p-1 opacity-0 group-hover:opacity-100 transition-opacity z-20"
 >
 <X size={12} />
 </button>

 {/* Contenido visual placeholder */}
 <div className="flex-1 w-full h-full flex items-center justify-center pointer-events-none opacity-50 relative z-10">
 {isSignatureType(el.type) && <PenTool size={el.type === 'iniciales' ? 16 : 24} className="text-brand-600"/>}
 {(el.type === 'texto' || el.type === 'numero' || el.type === 'desplegable') && <Type size={20} className="text-purple-600"/>}
 {(el.type === 'fecha' || el.type === 'nombre') && <span className="text-[10px] text-gray-600">{el.type === 'fecha' ? 'FECHA' : 'NOMBRE'}</span>}
 {(el.type === 'checkbox' || el.type === 'radio') && <CheckSquare size={16} className="text-emerald-600"/>}
 </div>
 </Rnd>
 );
 }

 return (
 <main className="flex-1 relative overflow-auto bg-surface-strong/50 dark:bg-surface-dark p-8 flex justify-center items-start">
 {!pdfSource ? (
 <div className="flex flex-col items-center justify-center h-full text-text-neutral dark:text-text-secondary mt-20 relative w-full">
 <FileQuestionIcon className="w-24 h-24 mb-4 opacity-50"/>
 <h3 className="text-lg font-medium">No hay vista previa PDF</h3>
 <p className="text-sm mt-1 text-center max-w-sm">
 Sube un documento PDF en el panel lateral para empezar a diseñar. Si estás editando, puedes mover los elementos en el lienzo virtual a ciegas.
 </p>

 {/* Si no hay PDF, permitimos un canvas virtual (A4) de 800x1131 px */}
 <div className="mt-8 border border-dashed border-hairline dark:border-hairline/30 w-[800px] h-[1131px] bg-white absolute top-48 z-0 opacity-20 pointer-events-none">
 </div>

 {/* Capa virtual para arrastrar sin PDF */}
 <div className="absolute top-48 w-[800px] h-[1131px]"ref={containerRef}>
 {currentPageElements.map(el => renderDraggableElement(el))}
 </div>
 </div>
 ) : (
 <div className="relative shadow-black/10 ring-1 ring-black/5 bg-white mx-auto"ref={containerRef}>
 <Document
 file={pdfFile}
 onLoadSuccess={({ numPages }) => setNumPages(numPages)}
 className="flex justify-center"
 loading={<PdfLoading />}
 noData={pdfFile === null ? <PdfError /> : <PdfLoading />}
 error={<PdfError />}
 >
 <Page
 pageNumber={currentPage}
 renderTextLayer={false}
 renderAnnotationLayer={false}
 width={TEMPLATE_CANVAS_WIDTH} // Fijo: las coordenadas de los campos se guardan en este ancho
 className="bg-white"
 />
 </Document>

 {/* Elementos RND Superpuestos */}
 {currentPageElements.map(el => renderDraggableElement(el))}
 </div>
 )}

 {/* Paginación Flotante */}
 {numPages > 1 && (
 <div className="fixed bottom-8 left-1/2 -translate-x-1/2 bg-surface-dark/90 backdrop-blur text-white px-4 py-2 rounded-full flex items-center gap-4 text-sm font-medium z-50">
 <button
 disabled={currentPage <= 1}
 onClick={() => setCurrentPage(p => p - 1)}
 className="hover:text-blue-400 disabled:opacity-50 transition-colors"
 >
 Anterior
 </button>
 <span>Página {currentPage} de {numPages}</span>
 <button
 disabled={currentPage >= numPages}
 onClick={() => setCurrentPage(p => p + 1)}
 className="hover:text-blue-400 disabled:opacity-50 transition-colors"
 >
 Siguiente
 </button>
 </div>
 )}
 </main>
 );
}

function FileQuestionIcon(props: SVGProps<SVGSVGElement>) {
 return (
 <svg {...props} xmlns="http://www.w3.org/2000/svg"width="24"height="24"viewBox="0 0 24 24"fill="none"stroke="currentColor"strokeWidth="2"strokeLinecap="round"strokeLinejoin="round">
 <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/>
 <polyline points="14 2 14 8 20 8"/>
 <circle cx="12"cy="14"r="3"/>
 <path d="M12 17v.01"/>
 </svg>
 )
}
