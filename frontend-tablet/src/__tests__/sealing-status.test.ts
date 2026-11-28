import { describe, expect, it } from 'vitest';
import { canAcknowledge, parseSealingStatus, sealingWarning } from '../lib/sealing-status';

/** AUDITORIA SEC-9: aviso a IT del sellado con el certificado de pruebas del motor. */
describe('SEC-9 · aviso de certificado de pruebas', () => {
  it('lee `sealing` del detalle de /api/health y tolera respuestas sin él o rotas', () => {
    expect(parseSealingStatus({ sealing: { testCertificate: true, testCertificateDocuments: 3 } })).toEqual({ testCertificate: true, testCertificateDocuments: 3 });
    expect(parseSealingStatus({ sealing: { testCertificate: 'true', testCertificateDocuments: -1 } })).toEqual({ testCertificate: false, testCertificateDocuments: null });
    expect(parseSealingStatus({ status: 'ok' })).toBeNull();          // backend anterior a SEC-9
    expect(parseSealingStatus(null)).toBeNull();
  });

  it('sin certificado de pruebas ni documentos afectados no hay aviso', () => {
    expect(sealingWarning(null)).toBeNull();
    expect(sealingWarning({ testCertificate: false, testCertificateDocuments: 0 })).toBeNull();
    expect(sealingWarning({ testCertificate: false, testCertificateDocuments: null })).toBeNull();
  });

  it('avisa mientras el motor selle con el certificado de pruebas', () => {
    expect(sealingWarning({ testCertificate: true, testCertificateDocuments: 0 })).toMatch(/CERTIFICADO DE PRUEBAS.*no tienen validez legal/);
    expect(sealingWarning({ testCertificate: true, testCertificateDocuments: 2 })).toContain('2 documentos de este departamento');
    expect(sealingWarning({ testCertificate: true, testCertificateDocuments: 1 })).toContain('1 documento de este departamento se ha sellado así');
  });

  it('sigue avisando de los documentos ya sellados aunque el motor ya tenga un certificado real', () => {
    const text = sealingWarning({ testCertificate: false, testCertificateDocuments: 4 });
    expect(text).toContain('4 documentos');
    expect(text).toContain('volver a firmarlos');
  });

  it('solo se puede dar por revisado con un certificado real y documentos pendientes', () => {
    expect(canAcknowledge({ testCertificate: false, testCertificateDocuments: 2 })).toBe(true);
    expect(canAcknowledge({ testCertificate: true, testCertificateDocuments: 2 })).toBe(false);   // el motor sigue sellando así
    expect(canAcknowledge({ testCertificate: false, testCertificateDocuments: 0 })).toBe(false);
    expect(canAcknowledge(null)).toBe(false);
  });
});
