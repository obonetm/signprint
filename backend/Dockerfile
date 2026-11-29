# Etapa 1: Builder (Usamos Debian-slim, que es 100% compatible con Prisma)
FROM node:22-slim AS builder

RUN apt-get update && apt-get install -y openssl cups-client && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma/
# Instalación reproducible desde package-lock.json
RUN npm ci

COPY . .
RUN npx prisma generate
# Cliente del esquema SQLite anterior: solo para la migración de datos (T-02.4, src/tools/migrate-sqlite-to-pg.ts)
RUN npx prisma generate --schema prisma/legacy-sqlite/schema.prisma
RUN npm run build
# Los scripts de seed se compilan a JS: en producción ya no existe ts-node (devDependency)
RUN npx tsc prisma/seed.ts --outDir dist-seed \
    --module commonjs --moduleResolution node --target es2022 \
    --esModuleInterop --skipLibCheck --types node
RUN npm prune --production

# Etapa 2: Imagen final para producción (También slim)
FROM node:22-slim

RUN apt-get update && apt-get install -y openssl cups-client && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-seed ./dist-seed
COPY --from=builder /app/prisma ./prisma
COPY keys ./keys

EXPOSE 3000

# La base de datos es PostgreSQL (servicio db de docker-compose): docker-entrypoint.sh compone DATABASE_URL
# con la contraseña del Docker secret db_password.
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
# Migraciones, rol de la aplicación y datos iniciales: los ejecuta el servicio db-migrate (ADR-0011)
COPY --chmod=755 db-migrate.sh /app/db-migrate.sh

RUN mkdir -p uploads && chown -R node:node /app

USER node

# El servidor. Las migraciones y los datos iniciales los aplica antes el servicio db-migrate (/app/db-migrate.sh)
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "dist/server.js"]
