import { defineConfig, devices } from '@playwright/test';
import { FRONTEND_URL } from './helpers/env';

/**
 * E2E de ClinicSign (https://playwright.dev/docs/test-configuration). Necesitan el backend con el seed de demostración,
 * el motor PDF y la tablet ya arrancados (ver README y el job `e2e` de la CI): Playwright no los levanta. Las URL y
 * las credenciales se configuran en helpers/env.ts.
 */
export default defineConfig({
  testDir: './tests',
  /* Run tests in files in parallel */
  // Todas las pruebas comparten la sesión de IT y la tablet de demo: en paralelo se pisan los documentos abiertos
  fullyParallel: false,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,
  /* Opt out of parallel tests on CI. */
  workers: 1,
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  // T-09.3: en la CI, informe HTML (artefacto) y salida por líneas en el log del job
  reporter: process.env.CI ? [['html', { open: 'never' }], ['list']] : 'html',
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base de `page.goto('/…')`: la tablet (E2E_BASE_URL o E2E_FRONTEND_URL) */
    baseURL: FRONTEND_URL,

    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: 'on-first-retry',
  },

  /* Configure projects for major browsers */
  projects: [
    { name: 'setup', testMatch: '**/*.setup.ts' },
    {
      name: 'chromium',
      use: { 
        ...devices['Desktop Chrome'],
        storageState: 'playwright/.auth/it.json',
      },
      dependencies: ['setup'],
    },
  ],
});
