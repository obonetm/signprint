# Reglas del proyecto — ClinicSign

Firma de documentos clínicos en tablet, on-premise, para hospitales. Un error aquí puede exponer datos de pacientes o
invalidar firmas con valor legal: ante la duda, para y pregunta; nunca improvises en seguridad.

## Prohibido
- Leer o versionar secretos, `.env`, certificados reales, bases de datos o PDF reales (la PKI de `tests/pki` es solo para tests).
- Escribir en logs datos de pacientes, vectores biométricos, tokens, contraseñas o claves.
- Criptografía propia: usa WebCrypto, cryptography, pyHanko o librerías auditadas.
- Desactivar, saltar o borrar tests, bajar umbrales o relajar ESLint, TypeScript estricto, ruff, la CSP o las cabeceras de seguridad;
  `any`, `@ts-ignore` o `# type: ignore` sin justificarlo.
- Llamar a servicios externos reales (TSA, HIS, OCSP) desde los tests: usa la PKI y los simuladores de `tests/`.
- Dependencias nuevas sin justificarlas en la PR; AGPL/GPL, nunca sin decisión expresa.

## Cómo se trabaja
- **Una sola sesión trabajando a la vez** en el repositorio. Nada de sesiones en paralelo o en la nube salvo que la persona lo pida.
- Una rama desde `main` actualizado y **una PR por bloque de trabajo** (varios commits), en borrador hasta que esté terminada.
  Nunca push a `main`, `--force` ni `--admin`. Se actualiza con `git merge origin/main` (sin rebase). La fusión la autoriza una persona.
- Antes de pedir la fusión: la CI en verde y tests para todo comportamiento nuevo. Comprueba en local lo que puedas antes de subir.
  Si renombras un job de la CI, actualiza también el ruleset «Proteger main» de GitHub.
- Lo que falta está en `docs/PENDIENTES.md`: al terminar algo, quítalo de ahí. El detalle va en el commit o la PR, no en documentos aparte.
- ADR (`docs/adr/`) solo para lo difícil de revertir: criptografía, contratos (`docs/contracts/`), modelo de datos, seguridad,
  cumplimiento o licencias. Las decisiones se piden a la persona en una línea, con una recomendación.

## Convenciones
- Código en inglés; comentarios, mensajes, commits, PR y documentación en castellano.
- La administración es del SuperAdmin (rol «IT» dentro de un departamento); los profesionales firman (ADR-0018). Nunca «admin».
- Estado del documento solo con `backend/src/domain/documentState.ts`. Consultas con contexto de departamento (RLS, ADR-0011):
  `runAsTenant(tenantId, fn)` o, solo si cruza departamentos por diseño, `runAsSystem(motivo, fn)`.
- Configuración nueva: valídala en `backend/src/config-schema.ts` o `python-pdf-engine/settings.py` y regenera `.env.example`.
- Migraciones reversibles (con `down.sql`). Tablet: `docs/DISENO_TABLET.md`, sin modo oscuro.
- Si cambia algo visible para IT: `docs/GUIA_IT.md` y `.env.example` al día. Entorno de desarrollo: `docs/DESARROLLO.md`.
