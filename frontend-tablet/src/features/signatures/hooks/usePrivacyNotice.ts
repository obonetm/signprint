import { useEffect, useState } from 'react';
import api from '../../../lib/api';
import { sessionStore } from '../../../lib/session';

/** Clave del ajuste (espejo de PRIVACY_NOTICE_SETTING en backend/src/services/settings-security.ts). */
export const PRIVACY_NOTICE_SETTING = 'signature_privacy_notice';

const cacheKey = (tenantId: string | null) => `privacy_notice:${tenantId ?? 'sin-departamento'}`;

function readCache(tenantId: string | null): string | null {
  try {
    return localStorage.getItem(cacheKey(tenantId));
  } catch {
    return null;
  }
}

function writeCache(tenantId: string | null, text: string | null): void {
  try {
    if (text) localStorage.setItem(cacheKey(tenantId), text);
    else localStorage.removeItem(cacheKey(tenantId));
  } catch {
    // almacenamiento bloqueado: se sigue con el valor en memoria
  }
}

/** Extrae el texto del ajuste de la respuesta de GET /api/settings ({ clave: { value, version } }). */
export function noticeFromSettings(data: unknown): string | null {
  const entry = (data as Record<string, { value?: unknown }> | null)?.[PRIVACY_NOTICE_SETTING];
  return typeof entry?.value === 'string' && entry.value.trim() !== '' ? entry.value : null;
}

/**
 * F7 · Texto informativo de protección de datos (RGPD art. 13) del departamento, que se muestra antes de
 * firmar. Lo redacta el DPO y lo guarda IT en Configuración. Se cachea para poder mostrarlo sin conexión.
 * Devuelve el texto exacto (su SHA-256 viaja con la firma y se compara en el servidor).
 */
export function usePrivacyNotice(): string | null {
  const tenantId = sessionStore.get('current_tenant_id');
  const [notice, setNotice] = useState<string | null>(() => readCache(tenantId));

  useEffect(() => {
    let active = true;
    api.get('/api/settings')
      .then(res => {
        const text = noticeFromSettings(res.data);
        writeCache(tenantId, text);
        if (active) setNotice(text);
      })
      .catch(() => {
        // sin conexión: se mantiene el texto en caché
      });
    return () => { active = false; };
  }, [tenantId]);

  return notice;
}
