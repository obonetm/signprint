import { defineConfig } from 'vitest/config';

// Configuración aparte de vite.config.ts: los tests no necesitan Tailwind ni el proxy de desarrollo
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
  },
});
