-- B3: lectura obligatoria del documento completo antes de firmar
ALTER TABLE "Template" ADD COLUMN "requireFullRead" BOOLEAN NOT NULL DEFAULT false;
