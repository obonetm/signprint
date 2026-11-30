# Pendientes para el piloto

Estado a 2026-11-30. Son las tareas de personas (IT, DPO, Dirección) para arrancar el piloto; las de desarrollo están en
[PENDIENTES.md](PENDIENTES.md). **Bloqueante** = sin esto no se puede empezar el piloto. **Recomendado** = conviene tenerlo, pero el piloto puede arrancar sin ello.

Responsables: **Desarrollo** (equipo del producto), **IT** (sistemas del hospital), **DPO** (Delegado de Protección de Datos), **Dirección / Servicio** (servicio clínico del piloto).

## 1. Infraestructura

| # | Tarea | Responsable | Prioridad |
|---|---|---|---|
| 1.1 | Servidor Linux con Docker y Docker Compose (o una máquina virtual). La CI construye las imágenes y prueba la BD, la copia y la restauración en Docker, pero el despliegue completo no se ha probado en un servidor del hospital | IT | Bloqueante |
| 1.2 | Primer despliegue con `setup-install.sh`, comprobación con `verify-containers.sh` y E2E contra el Docker (15 pruebas) | Desarrollo + IT | Bloqueante |
| 1.3 | Nombre DNS interno, certificado HTTPS del hospital (cadena completa en `secrets/tls_cert` y clave en `secrets/tls_key`) y `PUBLIC_BASE_URL` (también es la base del QR de verificación) | IT | Bloqueante |
| 1.4 | Cortafuegos de salida: las TSA configuradas en SuperAdmin → «Sello de tiempo» y las URL OCSP/CRL de la CA (B-LT, el nivel por defecto, las consulta). Si aplica, también el colector del SIEM y el destino de los webhooks | IT | Bloqueante (TSA) |
| 1.5 | Destino de las copias de seguridad (NAS) y un soporte aparte para las claves; contraseñas en el gestor de IT; cron diario configurado | IT | Bloqueante |
| 1.6 | **Primer ensayo de restauración** (`restore.sh --drill`) y de recuperación a un instante en el servidor del piloto. La CI ya los ejecuta cada semana (`restore-test.sh` y `--pitr`) | IT + Desarrollo | Bloqueante |
| 1.7 | Versión etiquetada para el piloto en el repositorio de GitHub | Desarrollo | Bloqueante |
| 1.8 | Publicar `/verificar` fuera de la red, si el paciente debe poder verificar desde casa (`nginx-verify-public.conf.example`) | IT | Recomendado |

## 2. Licencia, secretos y certificados

| # | Tarea | Responsable | Prioridad |
|---|---|---|---|
| 2.1 | `license.key` del hospital | Desarrollo | Bloqueante |
| 2.2 | Certificado de sello del hospital (.p12) cargado en SuperAdmin → «Certificado de sello» y comprobado (caducidad, uso de clave) | IT | Bloqueante |
| 2.3 | Servicio de sello de tiempo: contratar dos TSA cualificadas (ADR-0002) y configurarlas, con sus credenciales y raíces, en SuperAdmin → «Sello de tiempo» (ADR-0017) | IT + Dirección | Bloqueante |
| 2.4 | Probar el nivel PAdES elegido (`B-LT` por defecto, o `B-LTA`) con la TSA y la CA reales (solo se ha probado con la PKI de prueba) | IT + Desarrollo | Recomendado |
| 2.5 | Ceremonia de custodia de la clave biométrica: generar la clave con `tools/biometric-escrow` y entregar 3 partes a 3 custodios (DPO, IT, Dirección) | DPO + IT | Bloqueante |
| 2.6 | Configuración inicial en `https://<servidor>/setup` con el token de `secrets/first_run_token`: primer SuperAdmin y contraseña del departamento por defecto. Después, una cuenta SuperAdmin por técnico de informática (panel → «Cuentas SuperAdmin», ADR-0018) | IT | Bloqueante |
| 2.7 | Decidir `ADMIN_2FA_REQUIRED=true` y activar la verificación en dos pasos en todas las cuentas SuperAdmin | IT | Recomendado |

## 3. Legal y protección de datos

| # | Tarea | Responsable | Prioridad |
|---|---|---|---|
| 3.1 | EIPD revisada y firmada por el DPO (`docs/EIPD_FIRMA_BIOMETRICA.md`) | DPO | Bloqueante |
| 3.2 | Revisión jurídica de los textos que verá el paciente: información antes de firmar (RGPD art. 13), denegación y revocación | DPO + Jurídico | Bloqueante |
| 3.3 | Texto de información al paciente cargado en Configuración | IT | Bloqueante |
| 3.4 | Registro de actividades de tratamiento y, si procede, contrato de encargado del tratamiento con el proveedor | DPO | Bloqueante |
| 3.5 | Confirmar el plazo de conservación (5 años desde la firma; `RETENTION_YEARS`) frente a la normativa autonómica | DPO | Recomendado |
| 3.6 | Firma cualificada: decidir si hace falta en algún documento del piloto | Dirección + Jurídico | Recomendado |

## 4. Servicio piloto y contenidos

| # | Tarea | Responsable | Prioridad |
|---|---|---|---|
| 4.1 | Elegir el servicio y los documentos del piloto (por ejemplo, 2-3 consentimientos de uso frecuente) | Dirección / Servicio | Bloqueante |
| 4.2 | Tabla de plantillas y niveles de evidencia, aprobada | Servicio + DPO | Bloqueante |
| 4.3 | Crear las plantillas reales: campos, roles de firmante, lectura completa obligatoria, caducidad, reglas de asignación por PC o palabra clave | IT + Desarrollo | Bloqueante |
| 4.4 | Dar de alta a los profesionales en su departamento, con su categoría (médico, enfermero o administrativo; todos firman) y PIN inicial, que cada uno cambia en el primer acceso. Lo hace el SuperAdmin desde «Administrar» el departamento | IT | Bloqueante |
| 4.5 | Qué PC envía a qué tablets (grupos de tablets en Dispositivos) | IT | Recomendado |
| 4.6 | Comprobar los idiomas del paciente (castellano, catalán, inglés) y si hacen falta más | Servicio | Recomendado |

## 5. Dispositivos

| # | Tarea | Responsable | Prioridad |
|---|---|---|---|
| 5.1 | Tablets reales: prueba de firma con lápiz, cola sin conexión y Wi-Fi del servicio | IT + Desarrollo | Bloqueante |
| 5.2 | MDM en las tablets ([guía](GUIA_MDM_TABLETS.md)): confianza en el certificado del servidor, PWA instalada, aplicación fijada y borrado remoto. Sin MDM, la confianza TLS y el borrado remoto quedan débiles | IT | Bloqueante |
| 5.3 | Inventario: nombre y número de serie de cada tablet en Configuración → Dispositivos (salen en la hoja de evidencias) | IT | Recomendado |
| 5.4 | Agente de Windows en los PC clínicos del servicio: MSI con el ID del departamento y la clave del agente (sin certificado propio, ADR-0019) y bioPDF con licencia del hospital ([guía](GUIA_DESPLIEGUE_AGENTE.md)); prueba de envío (no se ha probado en un Windows real) | IT | Bloqueante |
| 5.5 | Impresión: servidor CUPS o impresora de planta, si se entrega copia en papel | IT | Recomendado |

## 6. Integraciones (opcionales en el piloto)

| # | Tarea | Responsable | Prioridad |
|---|---|---|---|
| 6.1 | HIS por la API v1: clave de API, envío de documentos y webhook de firmados; `WEBHOOK_ALLOWED_HOSTS` | IT + Integración | Recomendado |
| 6.2 | SIEM: `SIEM_SYSLOG_HOST` y driver de logs de Docker | IT / Seguridad | Recomendado |
| 6.3 | Probar el cliente .NET contra el HIS, si lo usa (la CI solo lo compila) | Desarrollo | Recomendado |

## 7. Aceptación, formación y operación

| # | Tarea | Responsable | Prioridad |
|---|---|---|---|
| 7.1 | Pruebas de aceptación con las verificaciones de `docs/GUIA_PRUEBAS.md` en el entorno del piloto: ciclo completo, traspaso, denegación, revocación, verificación por CSV | Desarrollo + Servicio | Bloqueante |
| 7.2 | Formación breve: profesionales (flujo de firma y traspaso) e IT (panel, inventario, copias, incidencias) | Desarrollo | Bloqueante |
| 7.3 | Guía rápida de una página para el profesional | Desarrollo | Recomendado |
| 7.4 | Procedimientos: tablet perdida (bloquear en el inventario), servicio caído (vuelta al papel), petición de derechos del paciente (exportación F3), recuperación de una cuenta con 2FA (otro SuperAdmin puede quitársela, ADR-0018) | IT + DPO | Bloqueante |
| 7.5 | Monitorización de `/api/health` y alertas del log (TSA caída, fallo de copia) | IT | Recomendado |
| 7.6 | Criterios de éxito y métricas: documentos firmados, tiempo por firma, incidencias, satisfacción, firmas en papel evitadas | Dirección / Servicio | Bloqueante |
| 7.7 | Calendario: duración del piloto, punto de revisión intermedio y decisión de despliegue | Dirección | Bloqueante |
