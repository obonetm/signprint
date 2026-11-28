/**
 * CFG-7: nombre único del producto en la tablet. Los identificadores técnicos (base IndexedDB
 * `ClinicalPrintSignDB`, emisor de los JWT, formato `cps-evidence`) no cambian: cambiarlos rompería
 * la cola sin conexión, las sesiones o la verificación de documentos ya firmados.
 */
export const PRODUCT_NAME = 'ClinicSign';
