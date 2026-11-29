import { isAgentOffline, isWorkingHours } from '../../services/agent.service';

/** T-05.6: alerta de agentes que llevan más de 24 h sin conectar, en horario laboral. */
describe('T-05.6 · estado de los agentes', () => {
  const h = (n: number) => n * 3600 * 1000;
  const now = new Date('2026-12-02T10:00:00Z'); // miércoles; 11:00 en Madrid (invierno)

  it('un agente activo sin conectar más de 24 h está desconectado', () => {
    const createdAt = new Date(now.getTime() - h(100));
    expect(isAgentOffline({ status: 'ACTIVE', lastSeenAt: new Date(now.getTime() - h(25)), createdAt }, now)).toBe(true);
    expect(isAgentOffline({ status: 'ACTIVE', lastSeenAt: new Date(now.getTime() - h(23)), createdAt }, now)).toBe(false);
  });

  it('si nunca conectó, cuenta desde su registro', () => {
    expect(isAgentOffline({ status: 'ACTIVE', lastSeenAt: null, createdAt: new Date(now.getTime() - h(30)) }, now)).toBe(true);
    expect(isAgentOffline({ status: 'ACTIVE', lastSeenAt: null, createdAt: new Date(now.getTime() - h(2)) }, now)).toBe(false);
  });

  it('un agente revocado no genera alerta', () => {
    expect(isAgentOffline({ status: 'REVOKED', lastSeenAt: null, createdAt: new Date(now.getTime() - h(500)) }, now)).toBe(false);
  });

  it('horario laboral: lunes a viernes de 07:00 a 20:00 en la zona horaria configurada', () => {
    expect(isWorkingHours(new Date('2026-12-02T10:00:00Z'), 'Europe/Madrid')).toBe(true);   // miércoles 11:00
    expect(isWorkingHours(new Date('2026-12-02T05:30:00Z'), 'Europe/Madrid')).toBe(false);  // 06:30
    expect(isWorkingHours(new Date('2026-12-02T19:30:00Z'), 'Europe/Madrid')).toBe(false);  // 20:30
    expect(isWorkingHours(new Date('2026-12-05T10:00:00Z'), 'Europe/Madrid')).toBe(false);  // sábado
    expect(isWorkingHours(new Date('2026-12-06T10:00:00Z'), 'Europe/Madrid')).toBe(false);  // domingo
  });
});