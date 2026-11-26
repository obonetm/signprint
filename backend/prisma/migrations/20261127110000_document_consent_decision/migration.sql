-- B4: sentido de la decisión del interesado (null = otorgado; 'REJECTED' = denegado)
ALTER TABLE "Document" ADD COLUMN "consentDecision" TEXT;
