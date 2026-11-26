/** Elemento que se estampa sobre el PDF al firmar (lo aplana el motor Python). */
export interface SignatureElement {
  tipo: 'firma' | 'texto' | 'checkbox';
  pagina: number;
  x: number;
  y: number;
  width: number;
  height: number;
  valor?: string;
  /** B1: id del campo de la plantilla (las firmas lo necesitan para saber de qué firmante son). */
  campoId?: string;
}
