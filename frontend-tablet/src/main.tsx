import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

import { GlobalErrorBoundary } from './components/layout/GlobalErrorBoundary'

import { TenantProvider } from './contexts/TenantContext'
import { Toaster } from './components/ui/Toaster'

// Bloqueo global de menús contextuales para experiencia tipo Kiosko
window.addEventListener('contextmenu', (e) => e.preventDefault());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <GlobalErrorBoundary>
      <TenantProvider>
        <App />
      </TenantProvider>
      <Toaster />
    </GlobalErrorBoundary>
  </StrictMode>,
)

// ── Service Worker registration (PWA Offline-First) ───────────────────────
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        console.log('[SW] Registrado con éxito. Scope:', reg.scope);
      })
      .catch((err) => {
        console.warn('[SW] Error en el registro:', err);
      });
  });
}
