# Etapa 1: Builder (Usamos Debian-slim, que es 100% compatible con Prisma)
FROM node:20-slim AS builder

RUN apt-get update && apt-get install -y openssl cups-client && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma/
# Instalación reproducible desde package-lock.json
RUN npm ci

COPY . .
RUN npx prisma generate
RUN npm run build
# Los scripts de seed se compilan a JS: en producción ya no existe ts-node (devDependency)
RUN npx tsc prisma/seed.ts --outDir dist-seed \
    --module commonjs --moduleResolution node --target es2022 \
    --esModuleInterop --skipLibCheck --types node
RUN npm prune --production

# Etapa 2: Imagen final para producción (También slim)
FROM node:20-slim

RUN apt-get update && apt-get install -y openssl cups-client && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-seed ./dist-seed
COPY --from=builder /app/prisma ./prisma
COPY keys ./keys

EXPOSE 3000

# /app/data contiene la base de datos SQLite (volumen). Se separa de /app/prisma
# para que montar el volumen no oculte el esquema ni las migraciones de la imagen.
ENV DATABASE_URL=file:/app/data/dev.db

RUN mkdir -p uploads data && chown -R node:node /app

USER node

# Arrancamos aplicando migraciones pendientes, sembrando datos por defecto, y levantando el servidor
CMD ["sh", "-c", "npx prisma migrate deploy && node dist-seed/prisma/seed.js && node dist/server.js"]
