import { useEffect, useState } from 'react';
import api from '../lib/api';

/** Ajustes públicos del centro (GET /api/tenants/global-settings, sin sesión). */
export interface GlobalSettings {
  global_center_name?: string;
  global_logo_url?: string;
}

// Una sola petición compartida por todas las pantallas (AUDITORIA DUP-13: antes se pedía en 4 sitios)
let cached: Promise<GlobalSettings> | null = null;

/** Carga los ajustes (una vez por sesión de la página). `refresh` la repite, p. ej. tras cambiarlos. */
export function loadGlobalSettings(refresh = false): Promise<GlobalSettings> {
  if (!cached || refresh) {
    cached = api.get<GlobalSettings>('/api/tenants/global-settings')
      .then(res => res.data ?? {})
      .catch((err: unknown) => {
        cached = null; // un fallo no se queda guardado: la próxima pantalla lo reintenta
        throw err;
      });
  }
  return cached;
}

/** Ajustes públicos del centro; null mientras cargan o si no se pudieron cargar. */
export function useGlobalSettings(): GlobalSettings | null {
  const [settings, setSettings] = useState<GlobalSettings | null>(null);
  useEffect(() => {
    let active = true;
    loadGlobalSettings()
      .then(s => { if (active) setSettings(s); })
      .catch((err: unknown) => console.error('[GlobalSettings] No se pudieron cargar los ajustes del centro:', err));
    return () => { active = false; };
  }, []);
  return settings;
}
