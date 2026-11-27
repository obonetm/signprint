# Clinical Print Sign: funcionalidades

Firma biométrica de consentimientos y documentos clínicos en tablet, con sellado PAdES, evidencias verificables y despliegue en las instalaciones del hospital. Estado a 2026-11-27.

## 1. Llegada de documentos
- **Agente de Windows** en los PC clínicos: vigila una carpeta y envía los PDF al servidor. Se instala desde el propio servidor (`install.bat`, con comprobación de la huella del ejecutable) y se autentica con una clave por departamento.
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
- **Firma PAdES** con el certificado de sellado del departamento o del centro.
- **Sello de tiempo** de una TSA, con política estricta o de contingencia.
- **PAdES B-LTA** opcional (información de validación y sello de archivo), con **renovación automática** antes de que caduque.
- **Hoja de evidencias** al final del PDF y `evidence.json` incrustado: huellas, firmantes, nivel de evidencia, tablet (nombre y número de serie), traspasos, decisión del paciente y texto informativo mostrado.
- **Código Seguro de Verificación (CSV) y QR** en cada página.
- **Página pública `/verificar`**: estado, sello y firmantes, y comprobación en el navegador de que la copia del paciente es la original (también las copias anteriores a una renovación).
- **Custodia de la clave biométrica** repartida entre 3 custodios (hacen falta 2), con una herramienta para el peritaje y el acta de cadena de custodia.

## 5. Seguridad
- Login de departamento con token de dispositivo por tablet, y login del profesional con PIN.
- Bloqueo progresivo por intentos fallidos y límite de peticiones por IP.
- **Verificación en dos pasos (TOTP)** para IT y SuperAdmin, que se puede hacer obligatoria, con códigos de respaldo.
- Cambio obligatorio de las credenciales iniciales.
- Roles: médico, enfermería, IT y SuperAdmin (con impersonación auditada).
- **Inventario de dispositivos**: tablets registradas al conectarse, y pads y puestos de mostrador. Bloquear una tablet perdida la desactiva al momento.
- **Auditoría encadenada** con hash: detecta alteraciones, se verifica desde el panel y se exporta a CSV.
- **Envío al SIEM** por syslog, sin datos personales.
- Contenedores endurecidos (sin root, solo lectura, sin capacidades), secretos como archivos, cabeceras de seguridad y logs sin datos personales.
- Licencia con modo de solo lectura si no es válida.

## 6. Administración
- Varios departamentos aislados entre sí; SuperAdmin para la plataforma.
- Panel de IT: usuarios, plantillas, ajustes de seguridad, certificado, apariencia, dispositivos, integraciones y auditoría.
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
- Despliegue con Docker Compose (backend, motor PDF, frontend y proxy HTTPS) con un script de instalación.
- Copias cifradas de los datos y, por separado, de las claves, con ensayo de restauración.
- Guías de despliegue para IT y de pruebas; pruebas automáticas (backend, motor, tablet y E2E).
