import { runAsSystem } from '../lib/tenant-context';
import type { DbClient } from '../lib/prisma';
import { CryptoError, decryptString, encryptString, isLegacyCiphertext, isV2Ciphertext } from '../utils/crypto';
import { settingContext } from '../services/settings-security';

/**
 * Migra al formato actual (AES-GCM + contexto) los secretos guardados antes de M1:
 *  - p12_password en AES-CBC sin autenticar,
 *  - smtp_pass en AES-CBC (prefijo enc1:) o directamente en claro.
 * Es idempotente: lo que ya está en v2 no se toca. Lo que no se pueda descifrar se deja como está y se avisa
 * (suele indicar un CRYPTO_SECRET distinto); no se borra ni se sobrescribe.
 */
async function upgradeLegacyCiphertextsUnscoped(
  prisma: DbClient,
  log: Pick<Console, 'log' | 'warn'> = console
): Promise<{ upgraded: number; failed: number }> {
  const rows = await prisma.setting.findMany({ where: { key: { in: ['p12_password', 'smtp_pass'] } } });
  let upgraded = 0;
  let failed = 0;

  for (const row of rows) {
    if (!row.value || isV2Ciphertext(row.value)) continue;

    try {
      let plain: string;
      if (row.key === 'p12_password') {
        if (!isLegacyCiphertext(row.value)) continue;           // formato desconocido: no se toca
        plain = decryptString(row.value);
      } else if (row.value.startsWith('enc1:')) {
        plain = decryptString(row.value.slice('enc1:'.length));
      } else {
        plain = row.value;                                       // smtp_pass guardada en claro
      }

      await prisma.setting.update({
        where: { tenantId_key: { tenantId: row.tenantId, key: row.key } },
        data: { value: encryptString(plain, settingContext(row.key, row.tenantId)) },
      });
      upgraded++;
    } catch (error) {
      failed++;
      log.warn(`[Cifrado] No se pudo migrar ${row.key} del departamento ${row.tenantId}: ${error instanceof CryptoError ? error.message : String(error)}`);
    }
  }

  if (upgraded > 0) log.log(`[Cifrado] ${upgraded} secreto(s) migrados al formato AES-GCM.`);
  return { upgraded, failed };
}

/** Trabajo global (ADR-0011): se ejecuta con el rol app_superadmin. */
export const upgradeLegacyCiphertexts: typeof upgradeLegacyCiphertextsUnscoped = (...args) => runAsSystem('arranque: migrar cifrados antiguos', () => upgradeLegacyCiphertextsUnscoped(...args));
