import '../test-db';
import dgram from 'dgram';
import { removeTestDb } from '../test-db';
import { makeTenant, prisma } from '../helpers';
import { appendAuditEntry, audit, withAuditTransaction } from '../../services/audit.service';

/** F2 · Envío de la auditoría al SIEM por syslog: tras el commit, sin descripción (datos personales) por defecto. */
describe('F2 · SIEM (syslog)', () => {
  const env = { ...process.env };
  let server: dgram.Socket;
  const received: string[] = [];

  beforeAll(async () => {
    server = dgram.createSocket('udp4');
    server.on('message', msg => received.push(msg.toString()));
    await new Promise<void>(r => server.bind(0, '127.0.0.1', () => r()));
    process.env.SIEM_SYSLOG_HOST = '127.0.0.1';
    process.env.SIEM_SYSLOG_PORT = String(server.address().port);
  });
  afterAll(async () => {
    process.env = { ...env };
    server.close();
    await prisma.$disconnect(); removeTestDb();
  });
  const waitFor = async (n: number) => { for (let i = 0; i < 50 && received.length < n; i++) await new Promise(r => setTimeout(r, 20)); };

  it('envía cada registro confirmado en formato RFC 5424 con JSON, sin la descripción', async () => {
    const { tenant } = await makeTenant();
    received.length = 0;
    await audit({ tenantId: tenant.id, eventType: 'LOGIN_FAILED', operatorId: 'ENF-01', description: 'Ana García: PIN incorrecto' });
    await waitFor(1);
    expect(received).toHaveLength(1);
    const line = received[0];
    expect(line).toMatch(/^<132>1 \S+ \S+ clinical-print-sign \d+ LOGIN_FAILED - \{/); // local0.warning
    const json = JSON.parse(line.slice(line.indexOf('{')));
    expect(json).toMatchObject({ tenantId: tenant.id, event: 'LOGIN_FAILED', operator: 'ENF-01', chainSeq: 1 });
    expect(line).not.toContain('Ana García');
  });

  it('no envía lo que se deshace (transacción fallida)', async () => {
    const { tenant } = await makeTenant();
    received.length = 0;
    await expect(withAuditTransaction(tenant.id, async (tx) => {
      await appendAuditEntry(tx, { tenantId: tenant.id, eventType: 'SETTING_CHANGED', operatorId: 'IT', description: 'x' });
      throw new Error('rollback');
    })).rejects.toThrow('rollback');
    await new Promise(r => setTimeout(r, 200));
    expect(received).toHaveLength(0);
  });
});
