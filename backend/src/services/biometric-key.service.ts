import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import prisma from '../lib/prisma';
import { AppError } from '../errors';
import { ensurePrivateDirSync, PRIVATE_FILE_MODE } from '../utils/secure-fs';
import { logger } from '../lib/logger';
import { bindingAad, parseBinding, type BiometricBinding } from './biometric-binding';
import { appendAuditEntry, withAuditTransaction } from './audit.service';

/**
 * Claves para el cifrado híbrido del vector biométrico de la firma.
 *
 * A5 · custodia: la clave con la que cifran las tablets es la clave PÚBLICA de custodia del departamento
 * (tabla BiometricKey), importada por IT. Su privada se genera y se reparte (Shamir 2 de 3) fuera del
 * servidor con tools/biometric-escrow; el servidor no puede descifrar esos vectores.
 *
 * Clave del servidor (anterior a A5): si el departamento no tiene clave de custodia se usa el par que el
 * servidor genera en BIOMETRIC_KEYS_DIR, como antes. Para pasarla a custodia (guía de IT): repartir la
 * privada con la herramienta, importar su pública como clave de custodia, dejar solo
 * `biometric_legacy_public.pem` y fijar BIOMETRIC_SERVER_KEY=false para que no se vuelva a generar.
 *
 * Sobre: base64(JSON{ v?, keyId?, encryptedKey, iv, ciphertext, binding? }) donde
 *   encryptedKey = RSA-OAEP(SHA-256) de la clave AES-256 (32 bytes)
 *   ciphertext   = AES-256-GCM (WebCrypto: datos cifrados + etiqueta de 16 bytes)
 *   v = 2        → `binding` en claro y usado como AAD (vinculación al documento, A2)
 *   sin v        → sobre v1 (sin vinculación), solo para documentos reclamados antes de A2
 */

const PRIVATE_KEY_FILE = 'biometric_private.pem';
const LEGACY_PUBLIC_FILE = 'biometric_legacy_public.pem';
const MAX_ENVELOPE_CHARS = 2 * 1024 * 1024;
const GCM_TAG_BYTES = 16;
const GCM_IV_BYTES = 12;
export const MIN_RSA_BITS = 3072;
const MAX_LABEL = 100;

export type KeyCustody = 'escrow' | 'server';

export interface PublicKeyInfo {
  keyId: string;
  pem: string;
  custody: KeyCustody;
}

export interface BiometricEnvelope {
  v: 1 | 2;
  keyId?: string;
  encryptedKey: string;
  iv: string;
  ciphertext: string;
  /** Solo en v2: vinculación al documento, también AAD del cifrado. */
  binding?: BiometricBinding;
}

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function resolveKeysDir(): string {
  return process.env.BIOMETRIC_KEYS_DIR || path.join(os.homedir(), '.clinical-print-sign', 'keys');
}

/** Identificador de una clave pública: SHA-256 del SPKI DER (16 primeros hex). Igual en tools/biometric-escrow. */
export function keyIdOf(publicKey: crypto.KeyObject): string {
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(der).digest('hex').slice(0, 16);
}

/** Periodo durante el que se aceptan vectores cifrados con una clave sustituida (firmas en cola offline). */
export function keyGraceMs(env: NodeJS.ProcessEnv = process.env): number {
  const hours = Number(env.BIOMETRIC_KEY_GRACE_HOURS);
  return (Number.isFinite(hours) && hours >= 0 ? hours : 72) * 60 * 60 * 1000;
}

class BiometricKeyServiceClass {
  /** Solo si la clave del servidor (anterior a A5) sigue aquí con su privada. */
  private privateKey: crypto.KeyObject | null = null;
  private legacy: { keyId: string; pem: string } | null = null;

  /**
   * Carga la clave del servidor (privada, o solo su pública si ya se pasó a custodia) o la genera si no hay
   * ninguna y BIOMETRIC_SERVER_KEY no es 'false'. Debe llamarse antes de aceptar tráfico.
   */
  init(): void {
    const dir = resolveKeysDir();
    // B5: 0700/0600 también si el directorio o la clave ya existían con permisos más abiertos
    ensurePrivateDirSync(dir);
    const privatePath = path.join(dir, PRIVATE_KEY_FILE);
    const legacyPublicPath = path.join(dir, LEGACY_PUBLIC_FILE);
    this.privateKey = null;
    this.legacy = null;

    const generationAllowed = (process.env.BIOMETRIC_SERVER_KEY ?? '').trim().toLowerCase() !== 'false';
    if (!fs.existsSync(privatePath) && !fs.existsSync(legacyPublicPath) && generationAllowed) {
      const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: MIN_RSA_BITS });
      const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
      // 'wx': nunca sobrescribir una clave existente (se perderían los vectores ya cifrados)
      fs.writeFileSync(privatePath, pem, { mode: PRIVATE_FILE_MODE, flag: 'wx' });
      logger.info(`[BiometricKeys] Par de claves del servidor generado en ${dir}. Páselo a custodia (guía de IT, «Custodia de la clave biométrica»).`);
    }

    if (fs.existsSync(privatePath)) {
      try { fs.chmodSync(privatePath, PRIVATE_FILE_MODE); } catch { /* propietario distinto: se avisa en la guía */ }
      this.privateKey = crypto.createPrivateKey(fs.readFileSync(privatePath, 'utf8'));
      const publicKey = crypto.createPublicKey(this.privateKey);
      this.legacy = { keyId: keyIdOf(publicKey), pem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
      logger.warn('[BiometricKeys] La clave PRIVADA biométrica está en este servidor: quien lo administre puede descifrar la biometría. Pásela a custodia y fije BIOMETRIC_SERVER_KEY=false.');
    } else if (fs.existsSync(legacyPublicPath)) {
      const publicKey = crypto.createPublicKey(fs.readFileSync(legacyPublicPath, 'utf8'));
      this.legacy = { keyId: keyIdOf(publicKey), pem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
      logger.info('[BiometricKeys] Clave del servidor en custodia: solo queda su parte pública.');
    }
  }

  /** Clave del servidor anterior a A5 (null si no hay). */
  getServerKey(): { keyId: string; pem: string } | null {
    return this.legacy;
  }

  /** true si la privada de la clave del servidor sigue en este equipo (pendiente de pasar a custodia). */
  hasServerPrivateKey(): boolean {
    return this.privateKey !== null;
  }

  private activeEscrowKey(tenantId: string) {
    return prisma.biometricKey.findFirst({ where: { tenantId, status: 'ACTIVE' }, orderBy: { createdAt: 'desc' } });
  }

  /** Clave con la que deben cifrar las tablets del departamento. 503 si no hay ninguna. */
  async getPublicKey(tenantId: string): Promise<PublicKeyInfo> {
    const active = await this.activeEscrowKey(tenantId);
    if (active) return { keyId: active.keyId, pem: active.publicPem, custody: 'escrow' };
    if (this.legacy) return { ...this.legacy, custody: 'server' };
    throw new AppError(
      'No hay clave de cifrado biométrico para este departamento: IT debe importar la clave pública de custodia.',
      503,
      'BIOMETRIC_KEY_MISSING'
    );
  }

  /**
   * Comprueba que un sobre se cifró con una clave aceptable para el departamento: la vigente, o una sustituida
   * hace menos de BIOMETRIC_KEY_GRACE_HOURS (firmas que esperaban en la cola offline). 422 si no.
   */
  async assertKeyAccepted(keyId: string | undefined, tenantId: string, now: Date = new Date()): Promise<void> {
    const effective = await this.getPublicKey(tenantId);
    const id = keyId ?? this.legacy?.keyId; // los sobres v1 más antiguos no llevaban keyId: eran de la clave del servidor
    if (id === effective.keyId) return;

    const grace = keyGraceMs();
    const retired = await prisma.biometricKey.findFirst({ where: { tenantId, keyId: id ?? '', status: 'RETIRED' }, orderBy: { retiredAt: 'desc' } });
    if (retired?.retiredAt && now.getTime() - retired.retiredAt.getTime() <= grace) return;

    if (this.legacy && id === this.legacy.keyId && effective.custody === 'escrow') {
      const active = await this.activeEscrowKey(tenantId);
      if (active && now.getTime() - active.createdAt.getTime() <= grace) return;
    }

    throw new AppError(
      'El vector biométrico se cifró con una clave que ya no está vigente. Recargue la sesión de la tablet y vuelva a firmar.',
      422,
      'BIOMETRIC_KEY_OBSOLETE'
    );
  }

  /**
   * Importa la clave PÚBLICA de custodia del departamento (generada con tools/biometric-escrow) y la deja
   * vigente; la anterior pasa a RETIRED. Rechaza claves privadas, no RSA o de menos de MIN_RSA_BITS.
   */
  async importEscrowKey(tenantId: string, publicKeyPem: unknown, label: unknown, operatorId: string) {
    if (typeof publicKeyPem !== 'string' || publicKeyPem.length === 0 || publicKeyPem.length > 10_000) {
      throw new AppError('Pegue la clave pública en formato PEM (-----BEGIN PUBLIC KEY-----).', 400, 'INVALID_PUBLIC_KEY');
    }
    if (/PRIVATE KEY/.test(publicKeyPem)) {
      throw new AppError('Ha pegado una clave PRIVADA. Solo se importa la pública: la privada no debe salir de la custodia.', 400, 'PRIVATE_KEY_REJECTED');
    }
    let publicKey: crypto.KeyObject;
    try {
      publicKey = crypto.createPublicKey(publicKeyPem);
    } catch {
      throw new AppError('La clave pública no es válida (se espera PEM SPKI: -----BEGIN PUBLIC KEY-----).', 400, 'INVALID_PUBLIC_KEY');
    }
    const bits = publicKey.asymmetricKeyDetails?.modulusLength ?? 0;
    if (publicKey.asymmetricKeyType !== 'rsa' || bits < MIN_RSA_BITS) {
      throw new AppError(`La clave debe ser RSA de al menos ${MIN_RSA_BITS} bits.`, 400, 'INVALID_PUBLIC_KEY');
    }
    const keyId = keyIdOf(publicKey);
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    // eslint-disable-next-line no-control-regex -- se quitan a propósito los caracteres de control
    const cleanLabel = typeof label === 'string' ? label.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, MAX_LABEL) || null : null;

    return withAuditTransaction(tenantId, async (tx) => {
      const previous = await tx.biometricKey.findFirst({ where: { tenantId, status: 'ACTIVE' }, orderBy: { createdAt: 'desc' } });
      if (previous?.keyId === keyId) {
        throw new AppError('Esa clave ya es la vigente.', 409, 'KEY_ALREADY_ACTIVE');
      }
      await tx.biometricKey.updateMany({ where: { tenantId, status: 'ACTIVE' }, data: { status: 'RETIRED', retiredAt: new Date() } });
      const created = await tx.biometricKey.create({ data: { tenantId, keyId, publicPem: pem, label: cleanLabel } });
      const before = previous ? `clave de custodia ${previous.keyId}` : this.legacy ? `clave del servidor ${this.legacy.keyId}` : 'ninguna';
      await appendAuditEntry(tx, {
        tenantId,
        eventType: 'BIOMETRIC_KEY_ROTATED',
        operatorId,
        description: `Clave pública de custodia ${keyId}${cleanLabel ? ` («${cleanLabel}»)` : ''} activada para el cifrado biométrico. Anterior: ${before}.`,
      });
      return { keyId: created.keyId, label: created.label, createdAt: created.createdAt, custody: 'escrow' as const };
    });
  }

  /** Estado para el panel de IT: clave vigente, historial y situación de la clave del servidor. */
  async describe(tenantId: string) {
    const keys = await prisma.biometricKey.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      select: { keyId: true, label: true, status: true, createdAt: true, retiredAt: true },
    });
    const active = keys.find(k => k.status === 'ACTIVE') ?? null;
    return {
      custody: active ? 'escrow' : this.legacy ? 'server' : 'none',
      active: active ?? (this.legacy ? { keyId: this.legacy.keyId, label: 'Clave del servidor', status: 'ACTIVE', createdAt: null, retiredAt: null } : null),
      history: keys,
      serverKey: this.legacy ? { keyId: this.legacy.keyId, privateKeyOnServer: this.privateKey !== null } : null,
      graceHours: keyGraceMs() / 3_600_000,
    };
  }

  /** Valida forma y tamaño del sobre sin descifrarlo. Lanza un error 400 si es inválido. La clave la comprueba assertKeyAccepted. */
  validateEnvelope(encoded: unknown): BiometricEnvelope {
    if (typeof encoded !== 'string' || encoded.length === 0 || encoded.length > MAX_ENVELOPE_CHARS) {
      throw badRequest('El vector biométrico cifrado no es válido (tipo o tamaño).');
    }

    let envelope: Record<string, unknown> | null;
    try {
      envelope = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    } catch {
      throw badRequest('El vector biométrico cifrado no es un sobre Base64/JSON válido.');
    }

    const isB64 = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(v);
    if (!envelope || !isB64(envelope.encryptedKey) || !isB64(envelope.iv) || !isB64(envelope.ciphertext)) {
      throw badRequest('El sobre del vector biométrico está incompleto.');
    }
    if (Buffer.from(envelope.iv, 'base64').length !== GCM_IV_BYTES
      || Buffer.from(envelope.ciphertext, 'base64').length <= GCM_TAG_BYTES) {
      throw badRequest('El sobre del vector biométrico tiene un IV o contenido inválido.');
    }
    if (envelope.keyId !== undefined && (typeof envelope.keyId !== 'string' || !/^[0-9a-f]{16}$/.test(envelope.keyId))) {
      throw badRequest('El identificador de clave del sobre no es válido.');
    }
    let v: 1 | 2 = 1;
    let binding: BiometricBinding | undefined;
    if (envelope.v !== undefined) {
      if (envelope.v !== 2) throw badRequest('Versión de sobre biométrico no soportada.');
      v = 2;
      binding = parseBinding(envelope.binding);
    }
    const { encryptedKey, iv, ciphertext, keyId } = envelope;
    return { v, encryptedKey, iv, ciphertext, keyId: typeof keyId === 'string' ? keyId : undefined, binding };
  }

  /**
   * Descifra un sobre con la clave PRIVADA del servidor (solo vectores de la clave anterior a A5 mientras su
   * privada siga aquí). Los vectores de claves de custodia solo los descifra el custodio con tools/biometric-escrow.
   */
  decrypt(encoded: string): unknown {
    const env = this.validateEnvelope(encoded);
    if (!this.privateKey || !this.legacy || (env.keyId !== undefined && env.keyId !== this.legacy.keyId)) {
      throw new AppError('Este vector está cifrado con una clave de custodia: solo puede descifrarlo el custodio (tools/biometric-escrow).', 409, 'ESCROW_ONLY');
    }

    const aesKey = crypto.privateDecrypt(
      { key: this.privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.from(env.encryptedKey, 'base64')
    );
    const data = Buffer.from(env.ciphertext, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, Buffer.from(env.iv, 'base64'));
    decipher.setAuthTag(data.subarray(data.length - GCM_TAG_BYTES));
    // v2: un binding alterado (u otro documento) hace fallar la etiqueta GCM
    if (env.binding) decipher.setAAD(Buffer.from(bindingAad(env.binding), 'utf8'));
    const plain = Buffer.concat([decipher.update(data.subarray(0, data.length - GCM_TAG_BYTES)), decipher.final()]);
    return JSON.parse(plain.toString('utf8'));
  }
}

export const BiometricKeyService = new BiometricKeyServiceClass();
