import { Page, Locator } from '@playwright/test';

export class PinPadPage {
  readonly page: Page;
  readonly pinPadHeading: Locator;

  constructor(page: Page) {
    this.page = page;
    this.pinPadHeading = page.getByRole('heading', { name: /Identificación/i });
  }

  async enterPin(pin: string) {
    for (const char of pin) {
      await this.page.getByRole('button', { name: char, exact: true }).click();
    }
  }
}
