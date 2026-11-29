# Entorno de desarrollo

## Docker en sesiones de Claude Code en la nube
Antes de `docker compose`, comprueba `docker info`. Si el demonio no responde, arráncalo y espera:

```bash
(dockerd > /tmp/dockerd.log 2>&1 &) && timeout 90 bash -c 'until docker info >/dev/null 2>&1; do sleep 2; done'
```

En un Mac, abre Docker Desktop.
