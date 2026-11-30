# Firma biométrica de documentos clínicos — base técnica para la EIPD y el informe jurídico

Fecha: 2026-11-26 · Funcionalidad F7 · Estado: **borrador técnico para revisión**

Los identificadores entre paréntesis (A1 a F7) son funcionalidades: su nombre está en el anexo de
[FUNCIONALIDADES.md](FUNCIONALIDADES.md). Los M y L son hallazgos de la [auditoría de seguridad](SECURITY_AUDIT.md).

> **Qué es y qué no es este documento.** Lo ha preparado el equipo de desarrollo a partir del código. Describe con exactitud qué datos trata el sistema, dónde, cómo los protege y qué límites tiene. **No es asesoramiento jurídico** ni sustituye a la Evaluación de Impacto (EIPD) que debe firmar el responsable del tratamiento con el Delegado de Protección de Datos (DPO), ni al informe de la asesoría jurídica. Las partes que les corresponden están marcadas **[DPO]**, **[Asesoría]** o **[IT]**. Las referencias al código permiten comprobar cada afirmación.
>
> Describe el sistema **con las tareas A1–A5 del plan incorporadas** (escritas pero aún sin ejecutar en un entorno real a la fecha de este borrador). Antes de firmar la EIPD hay que confirmar que esa versión es la que está en producción.

---

## 1. Descripción sistemática del tratamiento (RGPD art. 35.7.a)

### 1.1 Finalidad
Recoger la firma manuscrita, en tablet, de documentos clínicos generados por los sistemas del hospital (consentimientos informados, informes, autorizaciones) y conservar el documento firmado con garantías de integridad y de autoría. Para el consentimiento informado, la Ley 41/2002 exige la forma escrita en los supuestos de su art. 8.2.

- Responsable del tratamiento: **[DPO]** (el hospital o centro).
- Encargados: **[DPO]** proveedor del software si presta soporte con acceso a datos; prestador del sello de tiempo (TSA), que solo recibe un hash; custodio externo de una parte de la clave biométrica, si lo hay.

### 1.2 Interesados
Pacientes (y, en su caso, representantes legales, testigos e intérpretes: varios firmantes, B1), y profesionales sanitarios que firman o validan.

### 1.3 Datos tratados

| Dato | Ejemplo | Dónde | Protección | Quién accede | Conservación |
|---|---|---|---|---|---|
| Contenido del documento clínico (datos de salud, identificativos) | Consentimiento de anestesia con nombre, DNI, NHC | PDF original y firmado en el volumen del servidor (`uploads/`) | Permisos 0600/0700, nombres en disco sin datos personales (UUID, M9-a), acceso por departamento | Profesionales del departamento con sesión, IT del departamento | Purga a los `RETENTION_YEARS` (hoy 4) — **ver 2.4** |
| Metadatos extraídos del PDF | DNI, apellidos, NHC (para el nombre de descarga) | BD (`Document.extractedMetadata`) | Solo en BD; no en logs (redacción B6) ni en la hoja de evidencias | Igual que el documento | Anonimizados en la purga |
| Imagen de la firma manuscrita | PNG del trazo | Incrustada en el PDF firmado | Sellada (PAdES) | Quien acceda al PDF | Con el PDF |
| **Dinámica de la firma** (x, y, tiempo, presión, inclinación, altitud, acimut, giro, tipo de puntero) | ~50 bytes por muestra, cientos de muestras | Cifrada en la tablet; viaja y se guarda cifrada (BD `encryptedVector` y adjunto `biometric_data` del PDF) | RSA-OAEP-3072 + AES-256-GCM con la **clave de custodia** del departamento; el servidor no puede descifrar (A5) | **Nadie en operación normal.** Solo 2 de 3 custodios juntos, con la herramienta offline y acta | Anonimizada en la purga (`[GDPR_PURGED]`) |
| Resumen de la captura | Tipo de puntero, nº de muestras, frecuencia, si hubo presión variable | En claro en el sobre, en la BD (`evidenceJson`) y en la hoja de evidencias | Integridad: AAD del cifrado y sello PAdES | Profesionales e IT del departamento | Con el documento |
| Datos del profesional | Nombre, código, rol, PIN (hash bcrypt) | BD | PIN con hash; bloqueo por intentos | IT del departamento | Mientras dure el alta **[DPO]** |
| Identificación de los firmantes (B1) | Nombre, tipo y número de documento, cómo se comprobó, relación del representante | BD (`SignatureSlot`); en la hoja de evidencias el número va enmascarado (4 últimos) | Acceso por departamento; no va a la auditoría ni a los logs | Profesionales e IT del departamento (consulta directa en BD: **[IT]**) | Anonimizada en la purga |
| Negativa al consentimiento (B4) | Que el paciente o su representante no consiente y, si lo indica, el motivo (puede revelar datos de salud o creencias) | Motivo: hoja de evidencias del PDF y `Document.evidenceJson`; el sentido de la decisión (`REJECTED`), en `Document.consentDecision` | El motivo no va a la auditoría ni a los logs | Igual que el documento | El motivo se purga con el documento; la decisión se conserva sin datos personales |
| Registro de auditoría | Quién abrió, firmó, descargó, imprimió; justificaciones | BD (`AuditLog`), cadena de hash | Encadenado (M10), sin valores secretos | IT del departamento (consulta y exportación) | Se conserva tras la purga, sin datos personales del paciente |
| Datos técnicos | Identificador de tablet, PC de origen, IP en logs | BD y logs | Logs con redacción de datos personales (B6) | IT | **[IT]** rotación de logs |

**Calificación de la dinámica de la firma.** Las características dinámicas de la firma manuscrita son datos personales resultantes de un tratamiento técnico específico relativos a una característica de comportamiento de la persona (RGPD art. 4.14). Que sean «categoría especial» (art. 9.1) depende de si se tratan *para identificar de manera unívoca* a la persona. En operación normal el sistema **no** las usa para identificar a nadie (no hay comparación automática de firmas): se conservan cifradas como evidencia para un eventual cotejo pericial. **[DPO/Asesoría]** decidir la calificación; este borrador aplica el **criterio conservador** y las trata como categoría especial. En cualquier caso la EIPD es obligatoria por el tratamiento a gran escala de datos de salud (art. 35.3.b).

### 1.4 Flujo
```
PC clínico ──PDF──▶ servidor (cola del departamento) ──▶ tablet del departamento
                                                         │ el profesional abre el documento con su PIN:
                                                         │   el servidor entrega un nonce de un solo uso (A2)
                                                         │ el paciente firma; la tablet captura la dinámica (A1),
                                                         │   la cifra con la clave pública de custodia ligándola al
                                                         │   documento, al PDF, al nonce y a la imagen (A2/A5)
servidor ◀── imagen + sobre cifrado + resumen ───────────┘
  │ comprueba vinculación, nivel de evidencia (A3) y política de la plantilla
  │ motor PDF: incrusta firmas, hoja de evidencias y adjuntos (A4), sella PAdES con el certificado del
  │   departamento + sello de tiempo de la TSA (solo sale un hash hacia la TSA)
  └ guarda el PDF firmado; la auditoría encadenada guarda su SHA-256
```
Todo ocurre en la red del hospital (despliegue on-premise). La única salida a Internet es la petición a la TSA, que contiene un hash, no datos personales. Sin conexión la tablet guarda la firma cifrada en una cola local (IndexedDB) hasta que vuelve la red.

---

## 2. Necesidad y proporcionalidad (art. 35.7.b)

### 2.1 Base jurídica — **[Asesoría/DPO]**
Opciones que suelen valorarse y que deben decidirse aquí, no en el código:
- Para el documento y su firma: obligación legal de documentar el consentimiento (Ley 41/2002) y la prestación de asistencia sanitaria (RGPD art. 6.1.c/6.1.e y 9.2.h).
- Para conservar la dinámica de la firma como prueba: su necesidad para acreditar la autoría frente a una impugnación (p. ej. art. 9.2.f o la misma base que el documento), o el consentimiento explícito (art. 9.2.a) si la asesoría concluye que es la única base válida. Si fuera el consentimiento, el sistema debe permitir firmar **sin** guardar la dinámica (ver 2.3).

### 2.2 Minimización ya incorporada
- La dinámica se cifra **antes de salir de la tablet** y nadie la descifra en operación normal (A5). Con custodia, ni IT ni el proveedor pueden leerla.
- Ni los nombres de archivo en disco, ni los logs, ni los eventos en tiempo real, ni la hoja de evidencias llevan datos del paciente (M9-a, B6, L4, A4).
- El servidor no necesita la biometría para decidir: calcula el nivel de evidencia con un resumen estadístico sin muestras (A3).
- Purga automática con anonimización al vencer el plazo (M9-b).

### 2.3 Alternativas menos intrusivas
- La plantilla decide el nivel mínimo de cada firma (A3). Para documentos de bajo riesgo puede no exigirse ninguno.
- **Pendiente de decisión [DPO]:** que la plantilla pueda indicar «sin dinámica» (solo imagen de la firma) para los documentos en los que la asesoría considere desproporcionado conservarla. Hoy la tablet siempre envía la dinámica si hay trazo. Es un cambio pequeño en el código si se decide.

### 2.4 Plazo de conservación — **decidido: 5 años** (2026-11-26)
**Aplicado:** el sistema conserva 5 años desde la firma (`RETENTION_YEARS`, por defecto 5) y después purga y anonimiza. Antes eran 4 por decisión del DPO del 2026-11-01. Lo que sigue explica por qué se cambió. La Ley 41/2002 (art. 17.1) fija un mínimo de **cinco años desde la fecha del alta** de cada proceso asistencial para la documentación clínica, y la normativa autonómica puede ampliarlo. Si el consentimiento forma parte de la historia clínica, 4 años desde la firma podría quedarse corto. El DPO debe confirmar el plazo y si se cuenta desde la firma o desde el alta (el sistema hoy lo cuenta desde la firma; contar desde el alta requeriría recibir la fecha de alta del HIS, tarea D3).

### 2.5 Información a los interesados (art. 13) — **[DPO]**
**Implementado (2026-11-26):** IT guarda en Configuración → General → *Información al paciente antes de firmar* el texto que redacte el DPO (hasta 2000 caracteres). La tablet lo muestra en la parte superior del editor de firma, con «Leer todo», también sin conexión (queda en caché). Cada firma copia en su hoja de evidencias el texto vigente con su SHA-256 e indica si la tablet confirmó haber mostrado ese mismo texto. Si no hay texto configurado, la tablet no muestra nada y la hoja lo hace constar. Falta que el DPO redacte el texto. Texto de partida, que el panel ofrece y que no deja guardar sin completar los corchetes:

> *Al firmar en esta tablet se registran la imagen de su firma y la forma en que firma (velocidad, presión, inclinación). Estos datos se cifran en el momento y solo pueden consultarse, con garantías y por personas autorizadas, si fuera necesario acreditar la autenticidad de la firma. Responsable: [hospital]. Más información y ejercicio de derechos: [enlace / punto de atención].*

### 2.6 Derechos — **[DPO]**
- Acceso: el documento firmado se puede descargar; la dinámica solo con el procedimiento de custodia (acta).
- Supresión: limitada mientras dure la obligación legal de conservación.
- Oposición/limitación: **[Asesoría]** según la base jurídica elegida.
- Herramienta de exportación por paciente: planificada (F3).

---

## 3. Riesgos para los derechos y libertades (art. 35.7.c) y medidas (art. 35.7.d)

Valoración preliminar (probabilidad × impacto) hecha por el equipo técnico, **a revisar por el DPO**. «Residual» es el riesgo que queda con las medidas ya implementadas.

| # | Riesgo | Medidas implementadas (referencia) | Riesgo residual y medidas pendientes |
|---|---|---|---|
| R1 | Acceso a la dinámica de la firma por un administrador del servidor o un atacante que lo comprometa | Cifrado en la tablet con la clave pública de custodia; el servidor no tiene la privada (A5, [biometric-key.service.ts](../backend/src/services/biometric-key.service.ts)); reparto Shamir 2 de 3 ([tools/biometric-escrow](../tools/biometric-escrow/README.md)) | **Bajo** una vez migrada la clave. Mientras un departamento use la clave del servidor, **alto**: el panel y el log lo avisan. Pendiente: hacer la migración (guía de IT) |
| R2 | Uso de una firma capturada para otro documento (trasplante) | Vinculación al documento, al PDF original, al nonce del reclamo y a la imagen, como AAD del cifrado (A2) | Bajo |
| R3 | Firma atribuida a un profesional que no la hizo | PIN personal con bloqueo, sesión revocable, firma solo desde la tablet y por el profesional que abrió el documento (H1, H2, H3, M5) | Medio: el PIN puede compartirse. Pendiente: tarjeta NFC o SSO (E1, E3) |
| R4 | Identidad del paciente no verificada por el sistema | El documento lo genera el HIS para un paciente concreto; el profesional presencia la firma. **B1:** cada firmante (paciente, representante, testigo, intérprete) queda registrado con su nombre, documento y cómo lo comprobó el profesional; el documento completo solo en la BD, enmascarado en la hoja de evidencias | Bajo-medio: la comprobación la hace el profesional (no hay lectura automática del DNI); «sin verificar» es una opción y queda registrada. **[DPO]** valorar si se permite y en qué casos |
| R5 | Modificación del documento firmado | Sello PAdES del departamento sobre todo el archivo, sello de tiempo de la TSA, hoja de evidencias y SHA-256 del PDF en la auditoría encadenada (L7, A4) | Bajo. Si la TSA no responde con `TSA_POLICY=fallback` el PDF sale sin sello de tiempo y queda auditado (`TSA_UNAVAILABLE`) |
| R6 | Manipulación o borrado del registro de auditoría | Cadena de hash por departamento, verificación desde el panel (M10) | Medio: no detecta el truncado del final de la cadena. Pendiente: anclar periódicamente la cadena fuera del sistema (PD-08 del plan de remediación) |
| R7 | Pérdida de las partes de custodia (vectores irrecuperables) | Umbral 2 de 3; las partes se verifican al usarlas | Medio. Pendiente **[DPO]**: procedimiento escrito de custodia, sustitución de custodios y prueba periódica de recuperación |
| R8 | Evidencia de poca calidad (firma con el dedo donde haría falta lápiz) | Niveles N1/N2 medidos en el servidor, mínimo por plantilla, justificación auditada (A3) | Bajo. Pendiente **[Dirección médica]**: nivel por tipo de documento |
| R9 | Tablet manipulada que inventa muestras o declara un resumen falso | Tokens de dispositivo; el custodio recalcula las estadísticas al descifrar y el acta señala cualquier diferencia (A3/A5) | Medio: se detecta a posteriori, no en el momento. Pendiente: tablets gestionadas en modo quiosco (MDM) y dispositivos dedicados opcionales (fase C) |
| R10 | Datos personales en logs, nombres de archivo o eventos | Redacción en logs (B6), nombres UUID (M9-a), eventos mínimos (L4), hoja de evidencias sin datos del paciente (A4) | Bajo |
| R11 | PDF de un paciente en la tablet equivocada | Cola por departamento y por grupo de quiosco (L1); el PDF se muestra completo antes de firmar. **B3:** antes de entregar la tablet el profesional identifica al firmante y ve «Entregue la tablet a: <nombre>» junto al nombre del documento; el firmante trabaja en modo bloqueado (solo ese documento y sus campos) y la tablet solo vuelve al profesional con su PIN | Bajo-medio: la comprobación sigue siendo humana, pero ahora es un paso explícito |
| R12 | Conservación más allá de lo necesario, o menos de lo exigido | Purga automática configurable (M9-b) | **Depende de 2.4** |
| R13 | Robo del servidor o de sus discos | Permisos restrictivos; secretos fuera de la BD; biometría cifrada | Medio. Pendiente **[IT]**: cifrado de disco del servidor y de las copias |
| R14 | Datos en la tablet (cola sin conexión) | La firma pendiente se guarda cifrada; al cerrar sesión se borra la caché (M5-a) | Bajo-medio. Pendiente **[IT]**: bloqueo y cifrado del dispositivo por MDM |
| R15 | Indisponibilidad (TSA, servidor, red) | Cola sin conexión en la tablet y en el agente; política de TSA configurable (L7) | Bajo |
| R16 | Divulgación por la verificación pública del CSV (A6) | La consulta `/verificar` no devuelve nombres, números de documento ni identificadores internos: solo estado, departamento, tipo de documento, fecha, roles de los firmantes, huella y certificado de sellado. El CSV tiene 80 bits aleatorios (no se puede adivinar), consultas limitadas por IP, el PDF se compara en el navegador sin enviarse. Por defecto solo en la red interna | Bajo. Si se publica fuera ([`nginx-verify-public.conf.example`](../nginx-verify-public.conf.example)) **[DPO/IT]**: anotarlo aquí; quien tenga una página del documento (con el CSV) sabe que existe y de qué tipo es |

**Consulta previa (art. 36).** Si tras las medidas el DPO considera que algún riesgo residual sigue siendo alto (en particular R1 mientras no se migre la clave), procede la consulta previa a la AEPD antes de tratar. **[DPO]**

**Esquema Nacional de Seguridad.** Si el centro es público o presta servicio a la Administración, el sistema deberá categorizarse y adecuarse al ENS. **[IT/DPO]**

---

## 4. Informe técnico sobre la firma del paciente y el artículo 26 de eIDAS

Este apartado describe cómo el sistema aborda cada requisito de la firma electrónica avanzada (Reglamento (UE) 910/2014, art. 26) y **qué límites tiene**. La conclusión sobre si la firma del paciente es avanzada corresponde a la asesoría **[Asesoría]**; también si conviene, para algunos documentos, una firma cualificada del profesional (tarea E4).

Conviene distinguir dos firmas distintas en cada PDF:
1. **La firma manuscrita digitalizada del paciente** (imagen + dinámica cifrada). Es la que se analiza aquí.
2. **El sello electrónico del departamento** (PAdES con el certificado del centro o del departamento y sello de tiempo de la TSA). Garantiza la integridad y el origen del documento, pero **no es la firma del paciente**.

| Requisito (art. 26) | Cómo lo aborda el sistema | Límites actuales |
|---|---|---|
| **a) Vinculada al firmante de manera única** | La dinámica (ritmo, presión, inclinación, con frecuencia de muestreo medida) es propia de cada persona y permite un cotejo pericial. Se conserva íntegra y cifrada (A1, A5) | Con el dedo (N1) la información es menor que con lápiz (N2); la plantilla puede exigir N2 (A3). Sin dispositivos dedicados no se alcanza N3 (fase C) |
| **b) Permite identificar al firmante** | El cotejo pericial con firmas indubitadas permite atribuir la firma; el documento identifica al paciente porque lo genera el HIS para él; **B1:** cada firmante queda identificado (nombre, documento, método de comprobación, relación si es representante) y el profesional responsable por su sesión | La identificación la declara el profesional; si marca «sin verificar», la fuerza probatoria es menor y así consta en la hoja |
| **c) Creada con medios bajo su control exclusivo, con alto nivel de confianza** | La firma se traza en el momento, en presencia del profesional, en una tablet del departamento; la sesión de firma es de un solo uso (nonce) y la tablet es la que abrió el documento | La tablet es del centro, no del paciente. El control exclusivo se apoya en la presencia y en el procedimiento (**B3:** durante su turno el firmante tiene la tablet bloqueada en el documento y solo puede firmar en sus campos; la hoja de evidencias registra el traspaso, las páginas que vio y si usó la lectura en voz alta); las tablets deberían gestionarse en modo quiosco (MDM) |
| **d) Vinculada a los datos firmados de modo que cualquier modificación ulterior sea detectable** | La dinámica cifrada lleva como AAD el SHA-256 del PDF original y de la imagen de la firma (A2); el PDF final, con la hoja de evidencias y los adjuntos, va sellado PAdES (A4); su SHA-256 queda en la auditoría encadenada | La detección depende de que se conserve el certificado de sellado verificable a largo plazo (renovación del sello de archivo: tarea E5) |

**Evidencias disponibles ante una impugnación.**
1. El PDF firmado. Su firma PAdES se verifica con cualquier lector; además, con el CSV del pie (A6) cualquiera puede comprobar en `/verificar` que su copia es idéntica a la sellada.
2. La hoja de evidencias y el adjunto `evidence.json`: hashes, nivel, tableta, profesional y eslabón de auditoría.
3. La cadena de auditoría del departamento, que contiene el SHA-256 de ese PDF.
4. El descifrado de la dinámica por los custodios, con acta. Así el perito recibe las muestras y la comprobación de que pertenecen a ese documento.

---

## 5. Decisiones y acciones pendientes

| # | Qué | Quién | Bloquea |
|---|---|---|---|
| 1 | ~~Plazo de conservación~~ → 5 años desde la firma (decidido y aplicado). Queda confirmar si basta contarlo desde la firma o hace falta desde el alta | DPO | — |
| 2 | Calificación de la dinámica (art. 9 sí/no) y base jurídica (2.1) | Asesoría + DPO | Firma de la EIPD |
| 3 | Texto informativo (2.5): la pantalla ya está hecha, falta el texto | DPO | Puesta en producción |
| 4 | Documentos «sin dinámica», si procede (2.3) | DPO + Asesoría | — |
| 5 | Custodia **interna** (decidido). Falta nombrar a los 3 custodios, el procedimiento escrito y la prueba de recuperación (R7) | DPO + Dirección | Migración de la clave (R1) |
| 6 | Nivel mínimo por tipo de documento (R8) | Dirección médica | — |
| 7 | Cifrado de disco, MDM de tablets, rotación de logs, ENS (R13, R14) | IT | — |
| 8 | Valoración final de riesgos y, si procede, consulta previa a la AEPD | DPO | Inicio del tratamiento |
| 9 | Informe sobre el art. 26 de eIDAS y conveniencia de firma cualificada del profesional (4) | Asesoría | — |

Tareas de desarrollo que reducen riesgos residuales (B1, identificación del firmante, ya está en código): **E1/E3** (identificación del profesional, R3), **E5** (validación a largo plazo), anclaje externo de la cadena de auditoría (R6), fase **C** (dispositivos dedicados, R9).
