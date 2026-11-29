# Reglas del proyecto — ClinicSign

Producto de firma de documentos clínicos en tablet, on-premise, para hospitales.
Los errores aquí pueden exponer datos de pacientes o invalidar firmas con valor legal.
Ante la duda, para y pregunta; nunca improvises en seguridad.

Estas reglas valen para cualquier persona o sesión de Claude Code que trabaje en el repositorio.

## Fuentes de verdad
- Plan de trabajo y estado de cada tarea: docs/PLAN_REMEDIACION.md.
- Historial de las tareas ya hechas (decisiones y detalles): docs/historial-tareas/.
- Decisiones: docs/adr/. Lo que depende de un ADR no `aceptada` espera a que una persona lo acepte.
- Contratos: docs/contracts/. No los cambies sin un ADR.

## Cambios
- Trabaja en una rama creada desde main actualizado y entra por PR. Nunca hagas push a `main`.
- `main` está protegida por el ruleset «Proteger main» (comprobado el 2026-11-29): sin borrado ni push forzado, solo por PR
  con los hilos de revisión resueltos y con checks obligatorios (filtro, backend, frontend, motor PDF, custodio e imágenes
  Docker; un job que el filtro salta cuenta como superado). La fusión la hace o la autoriza una persona, con la CI en verde.
  Si cambias el nombre de un job de la CI, actualiza también el ruleset.
- Si el plan contradice el código real, no lo fuerces: documenta la discrepancia y pregunta.

## Definición de hecho (antes de pedir la fusión)
- `npx tsc --noEmit` y `npm run lint` limpios en backend/ y frontend-tablet/.
- `npx jest`, `npm test` y `pytest` en verde; tests nuevos para todo comportamiento nuevo.
- `docker compose up -d --build` y `./scripts/verify-containers.sh` en verde cuando se toque el despliegue.
- Rama actualizada con main (`git fetch origin main && git merge origin/main`; nunca rebase ni `git push --force`)
  y tests repetidos tras la actualización.
- Documentación afectada actualizada (README, docs/IT_DEPLOYMENT_GUIDE.md, .env.example, Anexo C).
- PR con la plantilla de .github/pull_request_template.md: qué cambia, por qué, impacto, verificación y riesgos.

## Prohibido
- Desactivar, saltar o borrar tests (`skip`, `only`, `xfail` nuevos) o bajar umbrales de cobertura.
- Relajar ESLint, TypeScript estricto, ruff, la CSP, HSTS o las cabeceras de seguridad.
- Usar `any` nuevo, `// @ts-ignore` o `# type: ignore` sin justificarlo en el PR.
- Añadir dependencias sin justificar en el PR: para qué, licencia, mantenimiento y alternativa.
  Prohibidas las licencias AGPL/GPL nuevas sin ADR.
- Leer o versionar secretos, .env, certificados reales, bases de datos o PDF reales
  (la PKI de prueba de tests/pki es solo para tests). Excepción (decisión del 2026-11-29): en una máquina de
  desarrollo se pueden generar secretos locales nuevos (`openssl rand`, como `setup-install.sh`) para levantar
  los contenedores, sin mostrar ni registrar sus valores y sin tocar secretos que ya existan.
- Escribir en logs datos de pacientes, vectores biométricos, tokens, contraseñas o claves.
- Implementar criptografía propia: usa WebCrypto, cryptography, pyHanko o librerías auditadas.
- Cambiar contratos de docs/contracts/ o el Anexo A sin un ADR aceptado.
- `git push --force` a ramas ajenas o usar `--admin`.
- Llamar a servicios externos reales (TSA, HIS, OCSP) desde tests: usa la PKI y simuladores de tests/.

## Docker en sesiones de Claude Code en la nube
Antes de `docker compose`, comprueba `docker info`. Si el demonio no responde, arráncalo y espera:
`(dockerd > /tmp/dockerd.log 2>&1 &) && timeout 90 bash -c 'until docker info >/dev/null 2>&1; do sleep 2; done'`
En un Mac, abre Docker Desktop.

## Terminología y diseño
- Usa siempre «IT» en lugar de «admin» para el rol o perfil de administración del sistema (regla de .agents/AGENTS.md).
- Interfaz de la tablet: sigue la guía visual de .agents/coinbase-DESIGN.md y los tokens de frontend-tablet/src/index.css. No hay modo oscuro.
- El nombre del producto es ClinicSign: en el código sale de `PRODUCT_NAME` (backend/src/constants.ts y frontend-tablet/src/lib/brand.ts).

## Estilo
- TypeScript estricto; Python tipado y ruff. Nombres de código (variables, funciones, tipos, archivos) en inglés;
  comentarios, mensajes al usuario, commits, PR y documentación en castellano (decisión del 2026-11-28, como el código actual).
- Configuración nueva: valídala en backend/src/config-schema.ts (zod) o python-pdf-engine/settings.py (pydantic) y añádela al Anexo C.
- Cambios de estado de documento: solo mediante backend/src/domain/documentState.ts (ADR-0009).
- Base de datos con RLS (ADR-0011): toda consulta necesita contexto. Fuera de una petición HTTP de un departamento, usa
  `runAsTenant(tenantId, fn)` o, solo si cruza departamentos por diseño, `runAsSystem(motivo, fn)` (backend/src/lib/tenant-context.ts).
- Migraciones: una por PR, reversible, con nombre descriptivo.
