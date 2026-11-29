import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Backend al que reenvía el proxy de `vite` y de `vite preview` (preview hereda server.proxy). Por defecto el
// backend de desarrollo en el 3000; el job E2E de la CI sirve la tablet en el 3000 y mueve el backend a otro puerto.
const apiTarget = process.env.API_PROXY_TARGET || 'http://localhost:3000'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
  ],
  server: {
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
      // Tiempo real (documentos nuevos): sin esto, en desarrollo el socket nunca conectaba («Sin conexión»)
      '/socket.io': {
        target: apiTarget,
        changeOrigin: true,
        ws: true,
      },
      // Ejecutable del agente de Windows que enlaza el instalador (como /downloads/ en nginx-proxy.conf)
      '/downloads': {
        target: apiTarget,
        changeOrigin: true,
      },
    }
  }
})
