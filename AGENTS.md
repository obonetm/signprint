# Reglas para agentes — ClinicSign

Producto de firma de documentos clínicos en tablet, on-premise, para hospitales.
Los errores aquí pueden exponer datos de pacientes o invalidar firmas con valor legal.
Ante la duda, para y pregunta (issue `necesita-humano`); nunca improvises en seguridad.

## Fuentes de verdad
- Plan y órdenes de cada tarea: docs/PLAN_REMEDIACION.md
- Estado de las tareas: docs/agents/BACKLOG.md en la rama agents/estado (solo lo edita el orquestador)
- Diario de tu tarea: docs/agents/state/<ID>.md (créalo desde _PLANTILLA.md si no existe)
- Decisiones: docs/adr/. Una tarea que depende de un ADR no `aceptada` está bloqueada.
- Contratos: docs/contracts/. No los cambies sin un ADR.

## Al empezar o reanudar una tarea (SIEMPRE)
1. Lee este archivo, la sección de tu tarea en el plan y docs/agents/state/<ID>.md.
2. Si existe la rama pd-XX/<ID>, cámbiate a ella y lee `git log` de la rama.
3. Continúa exactamente desde "Siguiente paso". No repitas pasos que ya tienen commit.
4. Si no hay diario, créalo: copia los criterios de aceptación de la orden como checklist.

## Durante la tarea
- Trabaja solo en tu rama pd-XX/<ID>, creada desde main actualizado. Nunca hagas push a main.
- Solo modificas archivos de tu ámbito (ver tu definición en .claude/agents/).
- PUNTO DE CONTROL después de cada paso lógico y como máximo cada 20 minutos:
  a) `git commit -m "wip(<ID>): <qué>"` y `git push`
  b) añade la fila al registro del diario y reescribe "Siguiente paso" con UNA acción concreta.
- Si la orden contradice el código real, no la fuerces: documenta la discrepancia, marca
  la tarea como bloqueada en tu diario y abre un issue `necesita-humano`.

## Si se agota el límite de uso, de tokens o la ventana de contexto
- No abandones la tarea ni la des por terminada. No intentes "acabar rápido" saltando pasos.
- Si notas que te acercas al límite, haz un punto de control inmediato.
- Cuando se restablezca el límite (Claude Code continúa solo, o el script
  scripts/agents/run-orchestrator.sh te relanza), vuelve a la sección "Al empezar o reanudar".
- Tras una compactación de contexto, relee tu diario antes de seguir.

## Definición de hecho (todo, antes de abrir el PR)
- Criterios de aceptación de la orden cumplidos, uno a uno, marcados en el diario.
- `npx tsc --noEmit` y `npm run lint` limpios en backend/ y frontend-tablet/.
- `npx jest`, `npm test` y `pytest` en verde; tests nuevos para todo comportamiento nuevo.
- `docker compose up -d --build` y `./scripts/verify-containers.sh` en verde.
- Rama actualizada con main (`git fetch origin main && git merge origin/main`; nunca rebase: no se permite
  `git push --force`) y tests repetidos tras la actualización.
- Documentación afectada actualizada (README, docs/IT_DEPLOYMENT_GUIDE.md, .env.example, Anexo C).
- PR con: resumen, decisiones, riesgos, cómo probarlo a mano y checklist de aceptación.
  Título `<ID>: <título>`; etiquetas `agente`, `fase-X` y, si procede, `seguridad` o `esquema`.

## Prohibido
- Desactivar, saltar o borrar tests (`skip`, `only`, `xfail` nuevos) o bajar umbrales de cobertura.
- Relajar ESLint, TypeScript estricto, ruff, la CSP, HSTS o las cabeceras de seguridad.
- Usar `any` nuevo, `// @ts-ignore` o `# type: ignore` sin justificarlo en el PR.
- Añadir dependencias sin justificar en el PR: para qué, licencia, mantenimiento y alternativa.
  Prohibidas las licencias AGPL/GPL nuevas sin ADR.
- Leer, crear o versionar secretos, .env, certificados reales, bases de datos o PDF reales.
- Escribir en logs datos de pacientes, vectores biométricos, tokens, contraseñas o claves.
- Implementar criptografía propia: usa WebCrypto, cryptography, pyHanko o librerías auditadas.
- Cambiar contratos de docs/contracts/ o el Anexo A sin un ADR aceptado.
- `git push --force` a ramas ajenas, fusionar PR con revisión H, o usar `--admin`.
- Llamar a servicios externos reales (TSA, HIS, OCSP) desde tests: usa la PKI y simuladores de tests/.

## Fusión: siempre la hace una persona
`main` no tiene protección de rama (repositorio privado en el plan gratuito de GitHub). Por eso
ningún agente fusiona PR, ni siquiera las que solo exigen CI. Cuando la CI está en verde y la
revisión de seguridad (si la pide la tarea) no tiene hallazgos críticos ni altos, el orquestador
pone la etiqueta `listo-para-fusionar` y una persona la fusiona. Nunca hagas push a `main`.

## Herramientas de GitHub y Docker según dónde corras
- **GitHub.** Si `gh` funciona (`gh auth status`), úsalo. En las sesiones de Claude Code en la nube
  no se usa `gh`: usa las herramientas de GitHub de la sesión (crear y leer PR, issues y etiquetas,
  estado de la CI). Para listar las PR de los agentes, lista las PR del repositorio y filtra por la
  etiqueta `agente`. Una etiqueta que no existe se crea al ponerla en una PR o un issue.
- **Docker.** Antes de `docker compose`, comprueba `docker info`. Si el demonio no responde y estás en
  una sesión en la nube, arráncalo y espera a que responda:
  `(dockerd > /tmp/dockerd.log 2>&1 &) && timeout 90 bash -c 'until docker info >/dev/null 2>&1; do sleep 2; done'`
  En un Mac, abre Docker Desktop.
- **Ramas.** En la nube solo se suben las ramas `pd-*` de las tareas y `agents/estado`; nunca `main`.

## Terminología y diseño
- Usa siempre «IT» en lugar de «admin» para el rol o perfil de administración del sistema (regla de .agents/AGENTS.md).
- Interfaz de la tablet: sigue la guía visual de .agents/coinbase-DESIGN.md y los tokens de frontend-tablet/src/index.css. No hay modo oscuro.
- El nombre del producto es ClinicSign: en el código sale de `PRODUCT_NAME` (backend/src/constants.ts y frontend-tablet/src/lib/brand.ts).

## Estilo
- TypeScript estricto; Python tipado y ruff. Nombres de código (variables, funciones, tipos, archivos) en inglés;
  comentarios, mensajes al usuario, commits, PR y documentación en castellano (decisión del 2026-11-28, como el código actual).
- Configuración nueva: valídala en config.ts (zod) o settings.py (pydantic) y añádela al Anexo C.
- Cambios de estado de documento: solo mediante backend/src/domain/documentState.ts.
- Migraciones: una por PR, reversible, con nombre descriptivo. Solo si tu tarea tiene Esquema = Sí.
