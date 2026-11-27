import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

import { GlobalErrorBoundary } from './components/layout/GlobalErrorBoundary'

import { TenantProvider } from './contexts/TenantContext'
import { AuthProvider } from './contexts/AuthContext'
import { Toaster } from './components/ui/Toaster'
import { VerifyPage } from './pages/verify/VerifyPage'

// A6: /verificar es una página pública independiente: sin sesión, sin departamento, sin modo quiosco
// y sin Service Worker (puede publicarse sola por el proxy, sin el resto de la aplicación).
const isVerifyPage = window.location.pathname.replace(/\/+$/, '') === '/verificar'

if (isVerifyPage) {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <GlobalErrorBoundary>
        <VerifyPage />
      </GlobalErrorBoundary>
    </StrictMode>,
  )
} else {
  // Bloqueo global de menús contextuales para experiencia tipo Kiosko
  window.addEventListener('contextmenu', (e) => e.preventDefault());

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <GlobalErrorBoundary>
        <TenantProvider>
          <AuthProvider>
            <App />
          </AuthProvider>
        </TenantProvider>
        <Toaster />
      </GlobalErrorBoundary>
    </StrictMode>,
  )
}

// ── Service Worker registration (PWA Offline-First) ───────────────────────
if ('serviceWorker' in navigator && import.meta.env.PROD && !isVerifyPage) {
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
