import prisma from '../lib/prisma';
import { audit } from './audit.service';

/**
 * SEC-9: IT puede dar por revisado el aviso de «documentos sellados con el CERTIFICADO DE PRUEBAS».
 *
 * Se guarda la fecha del reconocimiento por departamento (ajuste interno, no escribible por
 * PUT /api/settings) y se registra en la auditoría. El aviso solo cuenta los documentos sellados así
 * después de esa fecha: si se vuelve a sellar alguno con el certificado de pruebas, reaparece.
 * El aviso de que el motor ESTÁ sellando con el certificado de pruebas no se puede dar por revisado:
 * desaparece al configurar un certificado real.
 */
export const TEST_CERTIFICATE_ACK_SETTING = 'test_certificate_ack_at';

export async function getTestCertificateAck(tenantId: string): Promise<Date | null> {
  const row = await prisma.setting.findUnique({
    where: { tenantId_key: { tenantId, key: TEST_CERTIFICATE_ACK_SETTING } },
    select: { value: true },
  });
  const date = row ? new Date(row.value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

/** Marca como revisados los documentos sellados con el certificado de pruebas hasta ahora. */
export async function acknowledgeTestCertificate(tenantId: string, operatorId: string, documents: number): Promise<Date> {
  const now = new Date();
  await prisma.setting.upsert({
    where: { tenantId_key: { tenantId, key: TEST_CERTIFICATE_ACK_SETTING } },
    update: { value: now.toISOString(), version: { increment: 1 } },
    create: { tenantId, key: TEST_CERTIFICATE_ACK_SETTING, value: now.toISOString() },
  });
  await audit({
    tenantId, eventType: 'TEST_CERTIFICATE_ACKNOWLEDGED', operatorId,
    description: `Aviso de certificado de pruebas revisado: ${documents} documento(s) sellado(s) con él hasta ahora.`,
  });
  return now;
}
