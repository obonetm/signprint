# Auditoría de seguridad — ClinicSign

Auditoría del 2026-10-27 sobre `backend/`, `python-pdf-engine/`, `windows-agent/`, `frontend-tablet/`, `docker-compose.yml`,
`nginx-proxy.conf` y los scripts de instalación, con pruebas de concepto contra una copia aislada. **Todos los hallazgos
están corregidos.** Este documento se conserva solo como índice: sus identificadores los citan el código, los tests
(`backend/src/__tests__/security/`) y la EIPD. El estado vigente de la seguridad está en
[PLAN_REMEDIACION.md](PLAN_REMEDIACION.md). El informe completo, con las pruebas y los arreglos de cada hallazgo, está en
el historial de git de este archivo.

| ID | Gravedad | Hallazgo | Corrección | Tests |
| --- | --- | --- | --- | --- |
| C1 | Crítica | Lectura de datos de pacientes sin autenticación | Sesión obligatoria y token de dispositivo | `c1-*` |
| C2 | Crítica | Secreto del agente de ingesta por defecto | Clave por departamento, guardada con hash y rotable | `c2-*` |
| C3 | Crítica | Credenciales por defecto conocidas | Secretos iniciales aleatorios y `/setup` con token (T-09.1) | `c3-*` |
| C4 | Crítica | Escalada horizontal entre departamentos (rol IT) | Usuarios y rutas acotados por departamento | `c4-*` |
| H1 | Alta | Sin límite de intentos ni bloqueo | Bloqueo de cuenta y limitador por IP en los logins | `h1-*` |
| H2 | Alta | Secretos expuestos a cualquier rol | Ajustes enmascarados y lista blanca de escritura | `h2-*` |
| H3 | Alta | Firma por un operador distinto del que reclamó | El firmante debe ser quien reclamó | `h3-*` |
| H4 | Alta | Instalador `install.bat`: inyección y sin integridad | Listas blancas y comprobación del SHA-256 del ejecutable | `h4-*` |
| H5 | Alta | Motor PDF sin autenticación | `X-Engine-Key` obligatoria y sin root | `test_security.py`, `h5-h7-*` |
| H6 | Alta | Sockets sin autenticación y error de sala | JWT en el handshake y sala por departamento | `h6-*` |
| H7 | Alta | Sellado degradable en silencio | Sin certificado no se sella; nunca un PDF sin firma | `test_security.py`, `h5-h7-*` |
| H8 | Alta | Dependencias con vulnerabilidades conocidas | Actualizadas; `npm audit` y `pip-audit` en la CI | CI |
| H-1 | Alta (fase 5) | Secretos iniciales sin cambio obligatorio | `mustChangeSecret` y pantalla de cambio forzoso | `f5-h1-*` |
| H-2 | Alta (fase 5) | Firma desde una tablet distinta de la que reclamó | Identidad de tablet en el token de dispositivo | `f5-h2-*` |
| M1 | Media | Cifrado débil de la contraseña del `.p12` | AES-256-GCM con scrypt; validación del certificado al subirlo | `m1-*` |
| M2 | Media | Errores internos expuestos | Manejador global de errores con referencia por petición | `m2-*` |
| M3 | Media | Telemetría sin autenticación ni límites | Token de dispositivo, límites de tamaño y de peticiones | `m3-*` |
| M4 | Media | Plantilla de otro departamento asignable | Comprobación del departamento en la transacción | `m4-*` |
| M5 | Media | Sesión sin revocación y caché de la API en el service worker | `tokenVersion` y sin caché de `/api/` | `m5-*` |
| M6 | Media | Cabeceras de seguridad ausentes | CSP, HSTS y cabeceras en nginx | `m6-*` |
| M7 | Media | DoS por subidas y análisis de PDF | Límites de tamaño y análisis en un worker con tiempo máximo | `m7-*` |
| M8 | Media | Correo con adjunto a cualquier destinatario | Envío por correo eliminado | `m8-*` |
| M9 | Media | Datos personales en nombres de archivo; la purga no borraba los PDF | Nombres con UUID (M9-a); la purga borra los PDF (M9-b) | `m9a-*` |
| M10 | Media | Auditoría insuficiente | Eventos nuevos, cadena de hash por departamento, consulta y exportación | `m10-*` |
| M11 | Media | Contenedores con root y secretos en variables | Solo lectura, sin capacidades y Docker secrets | `m11-*` |
| B1 | Baja | `/api/health` público demasiado detallado | Detalle solo para IT en `/api/health/details` | `f5-b1-*` |
| B2 | Baja | Licencia comprobada solo al arrancar | Comprobación periódica y modo de solo lectura | `f5-b2-*` |
| B3 | Baja | CORS permisivo en el modo standalone (retirado) | Lista de orígenes y comparación del puerto | `f5-b3-*` |
| B4 | Baja | Enumeración de usuarios | Resuelto con C1 | `c1-*` |
| B5 | Baja | Secretos débiles y archivos legibles | umask 077 y permisos de los secretos | `f5-b5-*` |
| B6 | Baja | Logs con datos personales | Logger único con redacción | `b6-logger`, `test_logging.py` |
| L7 | Baja | TSA caída sin política definida | `TSA_POLICY` y evento `TSA_UNAVAILABLE` | `l7-*`, `test_tsa_policy.py` |
| L8 | Baja | `CUPS_SERVER` sin validar | Lista blanca de caracteres | `l8-l9-*` |
| L9 | Baja | Perfil global modificable por cualquier IT | Solo el administrador global | `l8-l9-*` |
