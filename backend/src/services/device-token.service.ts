import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { JWT_SECRET } from '../config';

/**
 * Token de dispositivo: lo emite el login de departamento (slug + contraseña) y acredita que la
 * tablet conoce la contraseña del departamento. Es lo único que permite llegar a los endpoints
 * previos al login de profesional (listar operadores, enviar el PIN). El id del departamento es
 * público (/api/tenants/public) y por sí solo ya NO sirve como credencial.
 *
 * Incluye una huella de la contraseña del departamento: al cambiarla, todos los tokens emitidos
 * quedan invalidados.
 *
 * H-2: lleva también la identidad de la tablet (`tid`), generada por el servidor en cada login de
 * departamento. El reclamo guarda esa identidad en `lockedByTabletId` y la firma exige el token de la
 * MISMA tablet: un JWT de profesional copiado no basta para firmar desde otro equipo.
 */

const ISSUER = 'clinical-print-sign-auth';
const AUDIENCE = 'clinical-print-sign-device';

function passwordFingerprint(passwordHash: string): string {
  return crypto.createHash('sha256').update(passwordHash).digest('hex').slice(0, 16);
}

/** Identificador de tablet: lo genera el servidor, el cliente no lo elige. */
export function newTabletId(): string {
  return `TABLET-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

export function signDeviceToken(tenant: { id: string; password: string }, tabletId: string): string {
  return jwt.sign(
    { tenantId: tenant.id, kind: 'device', pv: passwordFingerprint(tenant.password), tid: tabletId },
    JWT_SECRET,
    {
      expiresIn: (process.env.DEVICE_TOKEN_TTL || '30d') as jwt.SignOptions['expiresIn'],
      issuer: ISSUER,
      audience: AUDIENCE,
    }
  );
}

/** Devuelve el contenido del token si es válido para ese departamento (y su contraseña actual); si no, null. */
export function decodeDeviceToken(token: string | undefined, tenant: { id: string; password: string }): { tabletId?: string } | null {
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: AUDIENCE,
    }) as { tenantId?: string; kind?: string; pv?: string; tid?: unknown };

    const valid = decoded.kind === 'device'
      && decoded.tenantId === tenant.id
      && decoded.pv === passwordFingerprint(tenant.password);
    if (!valid) return null;
    // Tokens anteriores a H-2 no llevan tid: siguen valiendo para el login, pero no para firmar
    return { tabletId: typeof decoded.tid === 'string' ? decoded.tid : undefined };
  } catch {
    return null;
  }
}

export function verifyDeviceToken(token: string | undefined, tenant: { id: string; password: string }): boolean {
  return decodeDeviceToken(token, tenant) !== null;
}
