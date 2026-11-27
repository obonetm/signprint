/**
 * Geometría del lienzo de firma (AUDITORIA DUP-15). Antes estos números estaban repetidos en el editor de
 * plantillas, el editor de firma, la capa de campos y el motor PDF: si uno cambiaba, las firmas caían fuera de
 * su sitio en el PDF sellado.
 */

/**
 * Ancho de referencia (px) en el que se guardan las coordenadas de los campos de las plantillas. El motor PDF
 * escala desde este mismo valor (python-pdf-engine/main.py, TEMPLATE_CANVAS_WIDTH) y lo comprueba el contrato
 * compartido (shared/contract-vectors.json → geometry.templateCanvasWidth).
 */
export const TEMPLATE_CANVAS_WIDTH = 800;

/** Ancho máximo con el que se muestra el PDF al firmar, y margen que se deja respecto al contenedor. */
export const PDF_DISPLAY_MAX_WIDTH = 600;
export const PDF_DISPLAY_MARGIN = 32;

/** Ancho con el que se pinta el PDF en el editor de firma (y con el que se colocan los campos encima). */
export function pdfDisplayWidth(containerWidth: number): number {
  return containerWidth > 0 ? Math.min(containerWidth - PDF_DISPLAY_MARGIN, PDF_DISPLAY_MAX_WIDTH) : PDF_DISPLAY_MAX_WIDTH;
}
