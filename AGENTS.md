# Reglas del proyecto — ClinicSign

Producto de firma de documentos clínicos en tablet, on-premise, para hospitales.
Los errores aquí pueden exponer datos de pacientes o invalidar firmas con valor legal.
Ante la duda, para y pregunta; nunca improvises en seguridad.

Estas reglas valen para cualquier persona o sesión de Claude Code que trabaje en el repositorio.

## Fuentes de verdad
- Lo que falta: docs/PENDIENTES.md. Lo ya hecho se consulta en el código, los ADR y el historial de git.
- Decisiones: docs/adr/. Lo que depende de un ADR no `aceptada` espera a que una persona lo acepte.
- Contratos, incluida la máquina de estados: docs/contracts/. No los cambies sin un ADR aceptado.
- Si un documento contradice el código real, no lo fuerces: documenta la discrepancia y pregunta.
- Entorno de desarrollo (Docker, también en la nube): docs/DESARROLLO.md.

## Menos papel
- Trabaja solo lo que una persona te asigna. No añadas tareas a docs/PENDIENTES.md por iniciativa propia.
- Al terminar, quita la tarea de docs/PENDIENTES.md y deja el detalle en el commit o en la PR. Sin informes, diarios ni
  planes aparte.
- ADR solo para decisiones difíciles de revertir: criptografía, contratos, modelo de datos, seguridad, cumplimiento o
  licencias. Lo demás se explica en el commit o en la PR.
- No crees identificadores nuevos (fases, PD-xx, T-xx.y, D-n…): describe las cosas por su nombre. Los que ya cita el
  código se conservan.

## Cambios
- Rama desde main actualizado y entrada por PR. Nunca hagas push a `main`, `git push --force` ni uses `--admin`.
- Una PR no es una tarea: agrupa las tareas relacionadas de un mismo bloque en una sola rama y una sola PR (varios
  commits, uno por tarea), y deja pasar más tiempo entre PR y PR. No abras una PR nueva por cada tarea pequeña.
- `main` está protegida por el ruleset «Proteger main»: solo por PR, con hilos resueltos y checks obligatorios.
  Si cambias el nombre de un job de la CI, actualiza también el ruleset. La fusión la hace o la autoriza una persona.
- Actualiza la rama con `git fetch origin main && git merge origin/main` (nunca rebase) y repite los tests.
- PR con la plantilla de .github/pull_request_template.md.

## Hecho (antes de pedir la fusión)
- Siempre: la CI en verde (tipos, lint, tests, auditoría y licencias) y tests nuevos para todo comportamiento nuevo.
- Si tocas el despliegue (Docker, nginx, scripts): `docker compose up -d --build` y `./scripts/verify-containers.sh`.
- Si cambia algo visible: README, docs/IT_DEPLOYMENT_GUIDE.md y .env.example al día.
- Una PR solo de documentación solo ejecuta el filtro de la CI (los demás jobs quedan omitidos) y no necesita lo anterior.

## Prohibido
- Desactivar, saltar o borrar tests (`skip`, `only`, `xfail` nuevos) o bajar umbrales de cobertura.
- Relajar ESLint, TypeScript estricto, ruff, la CSP, HSTS o las cabeceras de seguridad.
- `any` nuevo, `// @ts-ignore` o `# type: ignore` sin justificarlo en el PR.
- Dependencias nuevas sin justificar en el PR (para qué, licencia, mantenimiento, alternativa). AGPL/GPL nuevas, solo con ADR.
- Leer o versionar secretos, .env, certificados reales, bases de datos o PDF reales
  (la PKI de tests/pki es solo para tests). En desarrollo puedes generar secretos locales nuevos (`openssl rand`,
  como `setup-install.sh`), sin mostrar ni registrar sus valores y sin tocar los que ya existan.
- Escribir en logs datos de pacientes, vectores biométricos, tokens, contraseñas o claves.
- Criptografía propia: usa WebCrypto, cryptography, pyHanko o librerías auditadas.
- Llamar a servicios externos reales (TSA, HIS, OCSP) desde tests: usa la PKI y los simuladores de tests/.

## Convenciones
- IT, no «admin», para el rol de administración del sistema. El nombre del producto sale de `PRODUCT_NAME`
  (backend/src/constants.ts y frontend-tablet/src/lib/brand.ts). Tablet: guía de docs/DISENO_TABLET.md, sin modo oscuro.
- Código (variables, funciones, tipos, archivos) en inglés; comentarios, mensajes al usuario, commits, PR y docs en castellano.
- Configuración nueva: valídala en backend/src/config-schema.ts (zod) o python-pdf-engine/settings.py (pydantic) y
  regenera .env.example (`cd backend && npm run gen:env-example`), que es el catálogo para IT.
- Estado de documento: solo mediante backend/src/domain/documentState.ts (ADR-0009, docs/contracts/estados-documento.md).
- Base de datos con RLS (ADR-0011): toda consulta necesita contexto. Fuera de una petición HTTP de un departamento, usa
  `runAsTenant(tenantId, fn)` o, solo si cruza departamentos por diseño, `runAsSystem(motivo, fn)` (backend/src/lib/tenant-context.ts).
- Migraciones reversibles y con nombre descriptivo. Una PR puede llevar varias migraciones si son del mismo bloque
  de trabajo; no hace falta partirlas en una PR cada una.
