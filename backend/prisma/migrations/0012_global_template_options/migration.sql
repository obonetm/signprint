-- Opciones completas en plantillas globales (lectura obligatoria, caducidad y palabras clave) para editarlas
-- directamente desde el panel de SuperAdmin y conservarlas al publicar/importar.
ALTER TABLE "GlobalTemplate"
  ADD COLUMN "requireFullRead" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "expirationHours" INTEGER,
  ADD COLUMN "keywords" JSONB NOT NULL DEFAULT '[]';
