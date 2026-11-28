import prisma from '../lib/prisma';
import { AppError } from '../errors';
import { DOCUMENT_STATUS } from '../constants';

/**
 * SEC-7 · «Solicitar PIN al ver documentos firmados», validado en el servidor.
 *
 * Antes era una preferencia de cada tablet (localStorage) que solo comprobaba el cliente. Ahora es un ajuste
 * del departamento que solo IT puede cambiar. Con el ajuste activo, ver (descargar) un documento firmado
 * exige que el token de la petición se haya emitido hace menos de PIN_STEP_UP_SECONDS con el PIN, es
 * decir, que la tablet acabe de pedirlo (PinVerification vuelve a iniciar sesión con el PIN y guarda el token
 * nuevo). Si no, 403 PIN_REQUIRED y la tablet lo pide.
 *
 * Solo afecta a los documentos firmados (COMPLETED): el editor de firma descarga el PDF original de los
 * documentos pendientes y no debe pedir el PIN otra vez. Los firmados no se pueden eliminar (la eliminación
 * solo cancela documentos sin firmar, por el plazo de conservación), así que el borrado no lo comprueba.
 */
export const REQUIRE_PIN_SIGNED_DOCS_SETTING = 'require_pin_signed_docs';
export const PIN_STEP_UP_SECONDS = 120;
export const PIN_REQUIRED_CODE = 'PIN_REQUIRED';

export async function pinRequiredForSignedDocs(tenantId: string): Promise<boolean> {
  const row = await prisma.setting.findUnique({
    where: { tenantId_key: { tenantId, key: REQUIRE_PIN_SIGNED_DOCS_SETTING } },
    select: { value: true },
  });
  return row?.value === 'true';
}

/** `authenticatedAt`: `iat` del token (segundos). Sin él, la sesión no cuenta como recién autenticada. */
export function isRecentAuthentication(authenticatedAt: number | undefined, nowMs = Date.now()): boolean {
  if (authenticatedAt === undefined) return false;
  const age = nowMs / 1000 - authenticatedAt;
  return age >= -5 && age <= PIN_STEP_UP_SECONDS; // 5 s de margen por desfase de reloj
}

/**
 * Lanza 403 PIN_REQUIRED si el departamento exige el PIN, el documento está firmado y la sesión no se acaba de
 * autenticar. Un documento que no existe o no es del departamento no se comprueba aquí: lo rechaza el servicio
 * (404) con el mismo mensaje de siempre.
 */
export async function assertPinForSignedDocument(
  tenantId: string, documentId: string, authenticatedAt: number | undefined,
): Promise<void> {
  if (!(await pinRequiredForSignedDocs(tenantId))) return;
  const doc = await prisma.document.findFirst({ where: { id: documentId, tenantId }, select: { status: true } });
  if (!doc || doc.status !== DOCUMENT_STATUS.COMPLETED) return;
  if (isRecentAuthentication(authenticatedAt)) return;
  throw new AppError('Introduzca su PIN para continuar.', 403, PIN_REQUIRED_CODE);
}
