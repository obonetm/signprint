# Etapa 1: Compilación de la aplicación React (Vite)
FROM node:22-alpine AS builder

WORKDIR /app

COPY package*.json ./
# Instalación reproducible desde package-lock.json, con las mismas opciones que el CI
RUN npm ci --legacy-peer-deps

COPY . .
RUN npm run build

# Etapa 2: Servidor Nginx SIN privilegios (usuario 101, puerto 8080) con Proxy
FROM nginxinc/nginx-unprivileged:alpine

# Los pasos de construcción necesitan escribir en /etc/nginx: se hacen como root y se vuelve al usuario sin privilegios
USER root

# Copiamos los archivos compilados de React
COPY --from=builder /app/dist /usr/share/nginx/html

# Añadimos el tipo MIME para archivos .mjs (necesario para el worker de pdf.js)
RUN sed -i '/application\/javascript/s/js;/js mjs;/' /etc/nginx/mime.types

# Configuración de Nginx: rutas de la SPA, worker .mjs y cabeceras de seguridad (auditoría M6)
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080

USER 101

CMD ["nginx", "-g", "daemon off;"]