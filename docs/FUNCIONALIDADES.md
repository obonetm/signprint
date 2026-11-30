# ClinicSign: funcionalidades

Firma biométrica de consentimientos y documentos clínicos en tablet, con sellado PAdES, evidencias verificables y despliegue en las instalaciones del hospital. Estado a 2026-11-29.

## 1. Llegada de documentos
- **Agente de Windows** en los PC clínicos: vigila una carpeta y envía los PDF al servidor. Se instala con un MSI como servicio de Windows (o con `install.bat`) y se identifica con la clave del agente de su departamento, sobre HTTPS. Las versiones nuevas las despliega IT.
- **API REST v1** para el HIS: crear documentos con plantilla, identificador externo y datos del paciente.
- **Asignación automática de plantilla**: reglas por PC de origen o palabra clave, y detección por el texto del PDF. Si no se reconoce, el profesional elige la plantilla.
- **Extracción de datos del paciente** (NHC, DNI, nombre) del texto del PDF.
- **Bandeja en tiempo real** en las tablets, con grupos de quiosco (qué PC envía a qué tablets).
- **Caducidad por plantilla** de los documentos sin firmar, con aviso en la bandeja antes de caducar.

## 2. Firma en la tablet
- **Aplicación web instalable (PWA)** para tablets genéricas, en modo quiosco.
- **Captura biométrica**: trazo, presión, inclinación, tiempos y tipo de puntero (dedo o lápiz), cifrada en la tablet y ligada al documento y al campo.
- **Varios firmantes**: paciente, representante legal, testigo, intérprete y profesional, con la identificación de cada uno (documento y método de verificación).
- **Traspaso de la tablet**: el profesional la entrega bloqueada en el documento, el firmante solo puede leer y firmar sus campos, y la recupera con su PIN.
- **Lectura completa obligatoria** por plantilla, lupa y lectura en voz alta.
- **Idiomas del firmante**: castellano, catalán e inglés, con atributos de accesibilidad.
- **Denegación del consentimiento**: negativa firmada o verbal (con el motivo); el PDF sale marcado como «Consentimiento denegado».
- **Revocación posterior** (Ley 41/2002, art. 8.5): documento de revocación que firma el paciente, vinculado al original. El PDF original no se toca.
- **Niveles de evidencia** por campo (N1 a N3), con exigencia de lápiz y justificación cuando no se alcanza el nivel.
- **Cola sin conexión**: firmas cifradas en la tablet que se envían al recuperar la red.

## 3. Plantillas
- **Editor visual** sobre el PDF: firma, iniciales, texto, número, desplegable, casilla, nombre y fecha automáticos.
- Para cada campo: firmante, quién lo rellena, si es obligatorio y nivel de evidencia mínimo.
- Plantillas globales (SuperAdmin) y por departamento.

## 4. Sellado, evidencias y verificación
- **Firma PAdES** con el certificado de sello del hospital, único para todos los departamentos, que se sube desde SuperAdmin.
- **Sello de tiempo** obligatorio de una TSA, con TSA de respaldo; si ninguna responde, el documento queda «pendiente de sello» y se reintenta solo.
- **PAdES B-LT** por defecto (sello de tiempo e información de validación) y **B-LTA** con sello de archivo y **renovación automática** antes de que caduque; cada versión anterior se conserva.
- **Autovalidación** del PDF sellado antes de entregarlo; si falla, no se entrega y IT puede reintentar.
- **Hoja de evidencias** al final del PDF y `evidence.json` incrustado: huellas, firmantes, nivel de evidencia, tablet (nombre y número de serie), traspasos, decisión del paciente y texto informativo mostrado.
- **Código Seguro de Verificación (CSV) y QR** en cada página.
- **Página pública `/verificar`**: estado, sello y firmantes, y comprobación en el navegador de que la copia del paciente es la original (también las copias anteriores a una renovación).
- **Custodia de la clave biométrica** repartida entre 3 custodios (hacen falta 2), con una herramienta para el peritaje y el acta de cadena de custodia.

## 5. Seguridad
- Login de departamento con token de dispositivo por tablet, y login del profesional con PIN.
- Bloqueo progresivo por intentos fallidos y límite de peticiones por IP.
- **Verificación en dos pasos (TOTP)** para IT y SuperAdmin, que se puede hacer obligatoria, con códigos de respaldo.
- Cambio obligatorio de las credenciales iniciales.
- Roles (ADR-0018): profesionales, que firman todos (categoría médico, enfermero o administrativo), y SuperAdmin, una cuenta por técnico de informática, que administra cada departamento desde su panel con todas las acciones auditadas.
- **Inventario de dispositivos**: tablets registradas al conectarse, y pads y puestos de mostrador. Bloquear una tablet perdida la desactiva al momento.
- **Auditoría encadenada** con hash: detecta alteraciones, se verifica desde el panel y se exporta a CSV.
- **Envío al SIEM** por syslog, sin datos personales.
- Contenedores endurecidos (sin root, solo lectura, sin capacidades), secretos como archivos, cabeceras de seguridad y logs sin datos personales.
- Licencia con modo de solo lectura si no es válida.

## 6. Administración
- Varios departamentos aislados entre sí; SuperAdmin para la plataforma (departamentos, sello de tiempo y certificado de sello del hospital).
- Panel de IT: usuarios, plantillas, ajustes de seguridad, certificado (solo lectura), apariencia, dispositivos, integraciones y auditoría.
- Estado del servicio (`/api/health`, y detalle para IT).
- Impresión de copias en la impresora de planta (CUPS).

## 7. Integración
- **API v1** con especificación OpenAPI 3.1, claves por departamento con permisos y límite de peticiones por clave.
- **Webhooks firmados** (HMAC) en cada cambio de estado, con cola persistente, reintentos y registro de entregas.
- **Clientes** TypeScript y .NET, con verificación de los webhooks.

## 8. Protección de datos
- Conservación configurable (5 años por defecto) y **purga automática** al vencer.
- **Derecho de acceso**: búsqueda por NHC o DNI y exportación en ZIP; explica al paciente por qué no se puede suprimir antes del plazo.
- Información al paciente antes de firmar, registrada en las evidencias.
- EIPD de la firma biométrica documentada.

## 9. Instalación y operación
- Despliegue con Docker Compose (PostgreSQL 16 con aislamiento por departamento, backend, motor PDF, frontend y proxy HTTPS) con un script de instalación.
- Copias cifradas de los datos y, por separado, de las claves, con ensayo de restauración; archivado continuo del WAL y recuperación a un instante (pgBackRest).
- Guías de despliegue para IT y de pruebas; pruebas automáticas (backend, motor, tablet y E2E).

## Anexo: identificadores de funcionalidad (A1 a F7)

El código, los tests y algunas guías citan las funcionalidades por un identificador (por ejemplo «funcionalidad A3» o
«Derechos del paciente (F3)»). Vienen del plan de evolución, ya retirado (sigue en el historial de git). Esta tabla
solo da el nombre de cada uno: lo que está hecho es lo que describe este documento, y el trabajo pendiente está en
[PENDIENTES.md](PENDIENTES.md). Las que no aparecen en las secciones anteriores no están implementadas.

| Id | Funcionalidad |
| --- | --- |
| A1 | Captura enriquecida en la PWA |
| A2 | Sobre biométrico v2 |
| A3 | Niveles de evidencia y política por plantilla |
| A4 | Hoja de evidencias |
| A5 | Custodia de la clave biométrica |
| A6 | Verificación y CSV |
| B1 | Modelo de firmantes |
| B2 | Plantillas con roles y campos ricos |
| B3 | Flujo de traspaso en la tablet |
| B4 | Denegación del consentimiento |
| B5 | Revocación posterior |
| B6 | Caducidad y recordatorios por plantilla |
| B7 | Firma secuencial con sellos intermedios |
| C1 | Registro y emparejamiento de dispositivos |
| C2 | Proveedor WebHID |
| C3 | Puente local en el agente Windows |
| C4 | Puesto de firma de mostrador |
| C5 | Envoltorio nativo Android |
| C6 | Laboratorio y certificación interna |
| C7 | Firma en el móvil del paciente |
| D1 | API REST v1 |
| D2 | Webhooks firmados |
| D3 | Adaptador HL7 v2 / FHIR R4 |
| D4 | Firma embebida |
| D5 | SDK cliente |
| D6 | Impresora virtual real |
| E1 | SSO OpenID Connect |
| E2 | 2FA TOTP |
| E3 | Identificación del profesional con su tarjeta |
| E4 | Firma cualificada del profesional |
| E5 | PAdES B-LTA y renovación |
| F1 | Copias automáticas y restauración |
| F2 | Envío a SIEM |
| F3 | Derechos del interesado |
| F4 | Idiomas y accesibilidad |
| F5 | Firma remota por enlace |
| F6 | Modo ensayos clínicos |
| F7 | EIPD e informe jurídico |
