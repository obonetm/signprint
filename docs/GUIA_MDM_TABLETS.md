# Guía de MDM para las tablets de firma (T-06.4)

Para IT del hospital. Cómo preparar las tablets con el MDM del centro (Intune, Jamf, Workspace ONE u otro) para que
confíen en el certificado del servidor de ClinicSign y queden dedicadas a la firma. La prueba en tablets reales del
centro está en [PENDIENTES.md](PENDIENTES.md): esta guía describe el procedimiento; los nombres exactos de los menús dependen de la
versión de cada MDM.

## Por qué hace falta

La tablet usa el service worker, WebCrypto e IndexedDB del navegador, que solo funcionan en un **contexto seguro**
(HTTPS con un certificado en el que la tablet confía). Con un certificado autofirmado la tablet muestra avisos, el modo
sin conexión falla de forma intermitente y el personal se acostumbra a aceptar avisos de certificado, lo que facilita
un ataque de intermediario. Por eso el servidor usa un certificado de la CA del hospital (ADR-0004) y las tablets
reciben esa CA por el MDM. Nunca se pide al usuario que acepte un aviso de certificado.

## 1. Exportar la raíz de la CA

- **CA del hospital (AD CS, opción preferida del ADR-0004).** Exporte el certificado de la **CA raíz** (no el del
  servidor) en formato DER (`.cer`) o PEM. Si el certificado del servidor lo emite una CA intermedia, basta con
  distribuir la raíz: el servidor ya envía la cadena completa (`secrets/tls_cert`).
- **CA interna propia (T-06.2, si el hospital no tiene AD CS).** Exporte su raíz del mismo modo.
- Compruebe la huella SHA-256 de la raíz antes de distribuirla y anótela:
  ```bash
  openssl x509 -in raiz.pem -noout -fingerprint -sha256
  ```

## 2. Distribuir la raíz a las tablets

### iPadOS (Apple Business Manager + MDM)

1. Cree un perfil de configuración con una carga de **certificado** (en Intune: perfil «Certificado de confianza»;
   en Jamf: carga «Certificate»; o un `.mobileconfig` con una carga `com.apple.security.root`) con la raíz.
2. Asígnelo al grupo de tablets de firma.
3. Un certificado raíz instalado por el MDM es de confianza para TLS sin más pasos. Si alguna vez se instala a mano
   (pruebas), hay que activarlo en Ajustes → General → Información → Ajustes de confianza de certificados.

### Android Enterprise

1. Cree un perfil de **certificado de confianza** con la raíz (en Intune: «Certificado de confianza» para Android
   Enterprise, dispositivo dedicado o totalmente gestionado).
2. Asígnelo al grupo de tablets. Chrome confía en las CA instaladas así para la navegación y para la PWA.

## 3. Tablet dedicada a la firma (modo quiosco)

- **iPadOS:** dispositivos supervisados. Añada un **Web Clip** con la URL del servidor (`https://<servidor>/`) en
  pantalla completa y bloquee el dispositivo en modo de aplicación única (en Intune: perfil de quiosco; en Jamf:
  «Single App Mode»), o use Acceso guiado si el centro no supervisa los iPad.
- **Android Enterprise:** dispositivo dedicado (COSU) con la pantalla de inicio gestionada del MDM (en Intune:
  Managed Home Screen) en modo de aplicación única con Chrome, o con la PWA instalada desde Chrome.
- Deshabilite en ambos la instalación de aplicaciones, las capturas de pantalla y el acceso a los ajustes.

## 4. Bloqueo y borrado remotos

- Código de desbloqueo obligatorio y bloqueo automático tras pocos minutos de inactividad (la aplicación además
  cierra la sesión del profesional por inactividad).
- Cifrado del dispositivo activado (por defecto en iPadOS y en Android con código).
- Procedimiento de pérdida o robo: **bloqueo y borrado remotos** desde el MDM y, en el panel de IT de ClinicSign,
  bloquear la tablet en el inventario (la tablet deja de poder usar la API: 403 `DEVICE_BLOCKED`).

## 5. Comprobaciones tras la distribución

En una tablet de cada modelo, con el perfil ya aplicado:

1. Abra `https://<servidor>/`: el navegador no muestra ningún aviso y el candado indica una conexión segura. Si
   aparece un aviso, la raíz no llegó o el certificado del servidor no incluye el nombre con el que se accede
   (revise el SAN del certificado).
2. Inicie sesión en el departamento y compruebe que se ven los documentos.
3. **Service worker registrado:** desde un ordenador conectado a la tablet, con el inspector remoto (Safari →
   Desarrollo en un Mac para iPad; `chrome://inspect` en Chrome para Android), en Aplicación → Service workers debe
   aparecer el de ClinicSign como activo. En Android también se ve en `chrome://serviceworker-internals`.
4. Desconecte la red, firme un documento de prueba y vuelva a conectarla: la firma se envía sola (modo offline).
5. En el panel de IT del servidor, `/api/health/details` no debe avisar de certificado autofirmado
   (`serverCertificates.tls.selfSigned` en `false`).

## 6. Renovación del certificado del servidor

El panel de IT avisa a 30 días y de forma crítica a 7 días de la caducidad del certificado TLS (T-06.5). Al renovarlo
con la misma CA raíz, las tablets no necesitan cambios: sustituya `secrets/tls_cert` (cadena completa) y
`secrets/tls_key` en el servidor y ejecute `docker compose restart proxy backend`. Si cambia la CA raíz, distribuya la
nueva por el MDM **antes** de cambiar el certificado del servidor.
