## Qué cambia

<!-- Resumen en dos o tres frases y, si aplica, los ID del plan o de la auditoría de seguridad (p. ej. T-07.3, M5). -->

## Por qué

<!-- Problema que resuelve o decisión que aplica (con su fecha si la tomó IT, el DPO o Dirección). -->

## Impacto en instalaciones existentes

<!-- Borre lo que no aplique. Si no hay impacto, escriba «Ninguno». -->

- [ ] Migración de base de datos (`prisma/migrations`)
- [ ] Variables nuevas o cambiadas (`.env.example` y `docker-compose.yml` al día)
- [ ] Secretos, claves o certificados que haya que regenerar o volver a subir
- [ ] Sesiones o tablets que haya que volver a iniciar o emparejar
- [ ] Cambio en la API v1, los webhooks o los SDK (afecta a la integración con el HIS)
- [ ] Cambio visible para el profesional o para IT (formación o guía rápida)

## Verificación

Lo que comprueba la CI, y lo que se ha probado a mano:

- [ ] Backend: `npx tsc --noEmit`, `npm run typecheck:tests`, `npm run lint`, `npx jest`
- [ ] Tablet: `npx tsc --noEmit`, `npm run lint`, `npm test`, `npm run build`
- [ ] Motor PDF: `pytest --ignore=tests/integration`
- [ ] Herramienta del custodio: `pytest tests` (si se toca `tools/biometric-escrow` o `shared/`)
- [ ] SDK (TypeScript y .NET), si se tocan la API v1 o los webhooks
- [ ] Tests nuevos que fallan sin el cambio
- [ ] E2E de Playwright: humo en la PR; suite completa a mano si cambia el flujo de firma o de login
- [ ] Probado en navegador o tablet: <!-- qué y dónde -->

## Seguridad y datos

- [ ] `git status` revisado: sin secretos, `.env`, `license.key`, certificados, bases de datos ni PDF de pacientes
- [ ] Los logs y la auditoría nuevos no incluyen datos personales
- [ ] Las rutas nuevas comprueban el rol (IT, profesional) y el departamento en el servidor

## Documentación

- [ ] `docs/PLAN_REMEDIACION.md` (estado de la tarea)
- [ ] `docs/IT_DEPLOYMENT_GUIDE.md`, si cambia algo de operación
- [ ] `README.md` o `docs/GUIA_PRUEBAS.md`, si cambia cómo se instala o se prueba
