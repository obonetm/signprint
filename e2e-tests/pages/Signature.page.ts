import { Page, Locator } from '@playwright/test';

export class SignaturePage {
  readonly page: Page;
  readonly signatureCanvas: Locator;
  readonly confirmBtn: Locator;

  constructor(page: Page) {
    this.page = page;
    this.signatureCanvas = page.locator('#signature-canvas');
    this.confirmBtn = page.locator('#btn-confirm-sign');
  }

  async drawSignature() {
    const box = await this.signatureCanvas.boundingBox();
    if (box) {
      await this.page.mouse.move(box.x + 50, box.y + 50);
      await this.page.mouse.down();
      await this.page.mouse.move(box.x + 150, box.y + 150);
      await this.page.mouse.up();
    }
  }

  async confirmSignature() {
    await this.confirmBtn.click();
  }

  /** B1: identificación del firmante en el diálogo que aparece al confirmar. */
  async identifySigner(index = 0, name = 'Paciente de Prueba') {
    await this.page.fill(`#signer-${index}-name`, name);
    await this.page.selectOption(`#signer-${index}-idtype`, 'NINGUNO');
    await this.page.selectOption(`#signer-${index}-method`, 'SIN_VERIFICAR');
    await this.page.locator('#btn-confirm-signers').click();
  }
}
