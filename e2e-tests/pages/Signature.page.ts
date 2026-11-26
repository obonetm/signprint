import { Page, Locator } from '@playwright/test';

export class SignaturePage {
  readonly page: Page;
  readonly signatureCanvas: Locator;
  readonly confirmBtn: Locator;
  readonly professionalCanvas: Locator;

  constructor(page: Page) {
    this.page = page;
    // Recuadros de la plantilla E2E (helpers/session.ts: ensureE2ETemplate)
    this.signatureCanvas = page.locator('[data-field-id="e2e-firma-paciente"] canvas');
    this.professionalCanvas = page.locator('[data-field-id="e2e-firma-profesional"] canvas');
    this.confirmBtn = page.locator('#btn-confirm-sign');
  }

  /**
   * Trazo a ritmo humano: con movimientos instantáneos la frecuencia de muestreo saldría disparada y el
   * servidor rechazaría el resumen biométrico (A3).
   */
  async drawSignature(canvas: Locator = this.signatureCanvas) {
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    if (!box) return;
    await this.page.mouse.move(box.x + 20, box.y + box.height / 2);
    await this.page.mouse.down();
    for (let i = 1; i <= 30; i++) {
      await this.page.mouse.move(box.x + 20 + i * ((box.width - 40) / 30), box.y + box.height / 2 + Math.sin(i / 3) * (box.height / 4));
      await this.page.waitForTimeout(16);
    }
    await this.page.mouse.up();
  }

  async confirmSignature() {
    await this.confirmBtn.click();
  }

  /** B1: identificación del firmante (al entregarle la tablet o al confirmar). */
  async identifySigner(index = 0, name = 'Paciente de Prueba') {
    await this.page.fill(`#signer-${index}-name`, name);
    await this.page.selectOption(`#signer-${index}-idtype`, 'NINGUNO');
    await this.page.selectOption(`#signer-${index}-method`, 'SIN_VERIFICAR');
    await this.page.locator('#btn-confirm-signers').click();
  }

  /** B3: entregar la tablet a un firmante (lo identifica y confirma la entrega). */
  async handOverTo(role = 'PATIENT', name = 'Paciente de Prueba') {
    await this.page.locator(`[data-handoff-role="${role}"]`).click();
    await this.identifySigner(0, name);
    await this.page.locator('#btn-begin-handoff').click();
  }

  /** B3: el firmante termina y el profesional recupera la tablet con su PIN. */
  async finishTurnAndUnlock(pin = '1234') {
    await this.page.locator('#btn-finish-turn').click();
    await this.page.locator('#btn-unlock-handoff').click();
    for (const digit of pin) {
      await this.page.getByRole('button', { name: digit, exact: true }).click();
    }
    await this.page.getByRole('button', { name: 'Aceptar' }).click();
  }
}
