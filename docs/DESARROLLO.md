# Entorno de desarrollo

## Docker en sesiones de Claude Code en la nube
Antes de `docker compose`, comprueba `docker info`. Si el demonio no responde, arráncalo y espera:

```bash
(dockerd > /tmp/dockerd.log 2>&1 &) && timeout 90 bash -c 'until docker info >/dev/null 2>&1; do sleep 2; done'
```

En un Mac, abre Docker Desktop.

## Dónde va cada cosa

**Tablet (`frontend-tablet/src/`):**
- `features/<dominio>/` (firmas, documentos, plantillas, departamentos): lógica, hooks y componentes de ese dominio.
- `components/<rol o pantalla>/` (`it`, `superadmin`, `auth`, `dashboard`, `layout`) y `components/ui/`: pantallas por
  rol y piezas de interfaz genéricas. El rol de administración se llama IT, también en carpetas y archivos.
- `pages/` (vistas que carga el router), `hooks/` y `contexts/` (transversales: sesión, red, socket) y `lib/` (utilidades
  sin interfaz).

**Tests del backend (`backend/src/__tests__/`):** una carpeta por el documento que define el identificador del test
(auditoría de seguridad, auditoría de código, funcionalidades o plan); ver su
[README](../backend/src/__tests__/README.md).
