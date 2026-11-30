import dgram from 'dgram';
import fs from 'fs';
import net from 'net';
import tls from 'tls';
import os from 'os';
import type { AuditLog } from '@prisma/client';
import { logger } from '../lib/logger';
import { config } from '../config-schema';

/**
 * F2 · Envío del registro de auditoría al SIEM del hospital por syslog (RFC 5424, mensaje JSON).
 *
 * - Se envía cada registro cuando su transacción ya ha hecho commit (nunca uno que luego se deshace).
 * - Sin datos personales: tipo de evento, departamento, operador (código interno), documento (UUID),
 *   posición y hash en la cadena. La descripción (puede llevar nombres) solo con SIEM_INCLUDE_DESCRIPTION=true.
 * - UDP (por defecto), TCP o TCP con TLS (RFC 5425, ADR-0020) con reconexión y cola acotada; nunca bloquea ni hace
 *   fallar la petición. Con TLS se valida el certificado del colector (SIEM_SYSLOG_CA_FILE o las CA del sistema).
 * - ADR-0020: las anclas (AUDIT_CHAIN_SEALED) llevan siempre su descripción (rango, raíz Merkle y hash del ancla, sin
 *   datos personales): son la copia de las anclas fuera del servidor.
 *
 * Variables: SIEM_SYSLOG_HOST (vacío = desactivado), SIEM_SYSLOG_PORT (514), SIEM_SYSLOG_PROTOCOL (udp|tcp),
 * SIEM_INCLUDE_DESCRIPTION (false), SIEM_APP_NAME (clinicsign).
 * Los logs técnicos (stdout, JSON) se envían con el driver de logging de Docker (guía de IT).
 */

const FACILITY_LOCAL0 = 16;
const SEVERITY = { warning: 4, notice: 5, info: 6 } as const;
const MAX_QUEUE = 1000;
const WARNING_EVENTS = new Set(['LOGIN_FAILED', 'TSA_UNAVAILABLE', 'DOCUMENT_SEAL_PENDING', 'DOCUMENT_SEAL_FAILED', 'TSA_PENDING_ALERT', 'INTELLIGENCE_FAILED', 'EVIDENCE_LEVEL_OVERRIDE', 'AUDIT_EXPORTED', 'IMPERSONATION']);
/** ADR-0020: la descripción del ancla es la copia externa de la raíz; no lleva datos personales. */
const ALWAYS_WITH_DESCRIPTION = new Set(['AUDIT_CHAIN_SEALED']);
const NOTICE_EVENTS = new Set(['AUDIT_CHAIN_SEALED', 'SECRET_CHANGED', 'API_KEY_CREATED', 'API_KEY_REVOKED', 'WEBHOOK_CHANGED', 'BIOMETRIC_KEY_ROTATED', 'CERTIFICATE_UPLOADED', 'SETTING_CHANGED', 'DOCUMENT_DELETED', 'CONSENT_REJECTED', 'CONSENT_REVOKED', 'TSA_CONFIG_CHANGED']);

interface SiemConfig { host: string; port: number; protocol: 'udp' | 'tcp' | 'tls'; caFile?: string; includeDescription: boolean; appName: string }

function siemConfig(): SiemConfig | null {
  const host = config.siemSyslogHost;
  if (!host) return null;
  return {
    host,
    port: config.siemSyslogPort,
    protocol: config.siemSyslogProtocol,
    caFile: config.siemSyslogCaFile,
    includeDescription: config.siemIncludeDescription,
    appName: config.siemAppName.replace(/\s/g, '-').slice(0, 48),
  };
}

/** Línea syslog RFC 5424 de un registro de auditoría (exportada para los tests). */
export function formatSyslog(row: Pick<AuditLog, 'id' | 'tenantId' | 'eventType' | 'operatorId' | 'documentId' | 'timestamp' | 'description' | 'chainSeq' | 'hash'>, cfg: Pick<SiemConfig, 'includeDescription' | 'appName'>): string {
  const severity = WARNING_EVENTS.has(row.eventType) ? SEVERITY.warning : NOTICE_EVENTS.has(row.eventType) ? SEVERITY.notice : SEVERITY.info;
  const pri = FACILITY_LOCAL0 * 8 + severity;
  const msg = JSON.stringify({
    id: row.id,
    ts: row.timestamp.toISOString(),
    tenantId: row.tenantId,
    event: row.eventType,
    operator: row.operatorId,
    documentId: row.documentId,
    chainSeq: row.chainSeq,
    hash: row.hash,
    ...(cfg.includeDescription || ALWAYS_WITH_DESCRIPTION.has(row.eventType) ? { description: row.description } : {}),
  });
  const host = os.hostname().replace(/\s/g, '-').slice(0, 255) || '-';
  return `<${pri}>1 ${row.timestamp.toISOString()} ${host} ${cfg.appName} ${process.pid} ${row.eventType.slice(0, 32)} - ${msg}`;
}

// ── Transporte ─────────────────────────────────────────────────────────────

let udp: dgram.Socket | null = null;
let tcp: net.Socket | tls.TLSSocket | null = null;
let tcpReady = false;
let reconnectTimer: NodeJS.Timeout | null = null;
const queue: string[] = [];
let dropped = 0;

function sendUdp(cfg: SiemConfig, line: string) {
  if (!udp) {
    udp = dgram.createSocket(net.isIPv6(cfg.host) ? 'udp6' : 'udp4');
    udp.on('error', err => logger.warn({ err }, '[SIEM] Error en el socket UDP'));
    udp.unref();
  }
  const buf = Buffer.from(line);
  udp.send(buf, cfg.port, cfg.host, err => { if (err) logger.warn({ err }, '[SIEM] No se pudo enviar por UDP'); });
}

function connectTcp(cfg: SiemConfig) {
  if (tcp || reconnectTimer) return;
  const socket = cfg.protocol === 'tls'
    ? tls.connect({
      host: cfg.host, port: cfg.port, minVersion: 'TLSv1.2',
      ...(net.isIP(cfg.host) ? {} : { servername: cfg.host }),
      ...(cfg.caFile ? { ca: fs.readFileSync(cfg.caFile) } : {}),
    })
    : net.createConnection({ host: cfg.host, port: cfg.port });
  tcp = socket;
  socket.setKeepAlive(true);
  socket.unref();
  socket.on(cfg.protocol === 'tls' ? 'secureConnect' : 'connect', () => {
    tcpReady = true;
    if (dropped > 0) { logger.warn(`[SIEM] Se descartaron ${dropped} eventos mientras no había conexión`); dropped = 0; }
    while (queue.length && tcpReady) writeTcp(queue.shift()!);
  });
  const retry = () => {
    tcpReady = false;
    tcp = null;
    socket.destroy();
    if (!reconnectTimer) {
      reconnectTimer = setTimeout(() => { reconnectTimer = null; connectTcp(cfg); }, 10_000);
      reconnectTimer.unref();
    }
  };
  socket.on('error', err => { logger.warn({ err: err.message }, '[SIEM] Conexión TCP con el SIEM fallida; se reintentará'); retry(); });
  socket.on('close', retry);
}

/** RFC 6587, octet-counting: «<longitud> <mensaje>». */
function writeTcp(line: string) {
  tcp?.write(`${Buffer.byteLength(line)} ${line}`);
}

function enqueue(line: string) {
  if (queue.length >= MAX_QUEUE) { queue.shift(); dropped++; }
  queue.push(line);
}

/** Envía al SIEM los registros ya confirmados. Nunca lanza. */
export function forwardAuditToSiem(rows: AuditLog[]): void {
  const cfg = siemConfig();
  if (!cfg || rows.length === 0) return;
  try {
    for (const row of rows) {
      const line = formatSyslog(row, cfg);
      if (cfg.protocol === 'udp') sendUdp(cfg, line);
      else if (tcpReady) writeTcp(line);
      else { enqueue(line); connectTcp(cfg); }
    }
  } catch (err) {
    logger.warn({ err }, '[SIEM] Error enviando eventos de auditoría');
  }
}
