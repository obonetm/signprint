import { AGENT_KEY_SETTING } from './agent-key.service';
import { ROLES } from '../constants';
import { REQUIRE_PIN_SIGNED_DOCS_SETTING } from './signed-docs-pin';

/**
 * Política de los ajustes por departamento (tabla Setting):
 *  - Solo se pueden escribir las claves de la lista blanca (no p12_password, p12_not_after ni agent_key_hash,
 *    que tienen sus propios flujos). El envío de documentos por email está DESACTIVADO de momento:
 *    las claves smtp_* ya no son escribibles (ver commit "Elimina el envío de documentos por email").
 *  - Las claves secretas nunca salen por la API: se informa de si están configuradas, no de su valor.
 *    Se mantiene smtp_pass entre ellas por si quedaron filas de instalaciones anteriores.
 *  - Los roles que no son IT solo ven los ajustes públicos.
 */

/**
 * Texto informativo de protección de datos (RGPD art. 13) que la tablet muestra antes de firmar. Lo redacta
 * el DPO; es público para todos los roles del departamento (la tablet del profesional debe poder leerlo) y
 * su versión vigente queda copiada en la hoja de evidencias de cada firma.
 */
export const PRIVACY_NOTICE_SETTING = 'signature_privacy_notice';

export const WRITABLE_SETTING_KEYS = new Set(['center_name', 'printer_name', PRIVACY_NOTICE_SETTING, REQUIRE_PIN_SIGNED_DOCS_SETTING]);
export const SECRET_SETTING_KEYS = new Set(['smtp_pass', 'p12_password', AGENT_KEY_SETTING]);
// SEC-7: público para que la tablet sepa que debe pedir el PIN; solo IT puede cambiarlo (PUT exige IT)
export const PUBLIC_SETTING_KEYS = new Set(['center_name', PRIVACY_NOTICE_SETTING, REQUIRE_PIN_SIGNED_DOCS_SETTING]);

/** El contexto autenticado liga el valor cifrado a SU ajuste y SU departamento. */
export const settingContext = (key: string, tenantId: string): string => `${key}:${tenantId}`;

export interface SettingView { value: string; version: number; configured?: boolean }

/** Vista segura de un ajuste para la API, o null si ese rol no debe verlo. */
export function viewSetting(row: { key: string; value: string; version: number }, role: string): SettingView | null {
  if (role !== ROLES.IT && !PUBLIC_SETTING_KEYS.has(row.key)) return null;
  if (SECRET_SETTING_KEYS.has(row.key)) {
    return { value: '', version: row.version, configured: row.value !== '' };
  }
  return { value: row.value, version: row.version };
}
