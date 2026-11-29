# ADR-0014: Dónde guarda el agente Windows la clave privada de su certificado

- **Estado:** propuesta
- **Fecha de la propuesta:** 2026-11-29
- **Quién decide:** obonetm (responsable del producto). El 2026-11-29 manifestó su acuerdo con la opción A en otra
  sesión de trabajo; **una persona debe marcarla «aceptada» al fusionar la PR** (este ADR no la da por aceptada).
- **Tareas que condiciona:** T-05.4 (servicio y MSI) y T-05.5b (actualizador), que usan la identidad del agente.

## Contexto y problema

PD-05 da a cada PC su propio certificado de cliente (mTLS, T-05.1/T-05.2) para poder revocar un equipo sin afectar al
resto. El plan pide que la clave privada viva «en el almacén de certificados de Windows, no exportable, con TPM si hay».
El agente es Node (ADR-0005) y Node necesita la clave **en memoria** para negociar TLS: usar una clave no exportable del
almacén exigiría un módulo nativo o un ayudante en .NET que firme en nombre del proceso.

## Opciones consideradas

### Opción A: archivo cifrado con DPAPI de máquina y ACL restringida
- La clave EC P-256 se genera en el propio PC (nunca sale de él) y se guarda en
  `C:\ProgramData\ClinicalPrintSign\agent.key.dpapi`, cifrada con DPAPI en ámbito `LocalMachine` (inútil si se copia a
  otro equipo), en un directorio cuya ACL solo admite a `SYSTEM` y a la cuenta virtual del servicio
  (`NT SERVICE\ClinicSignAgent`), sin herencia.
- DPAPI e `icacls` se invocan desde Node a través de PowerShell/Windows: sin módulos nativos ni dependencias nuevas.
- Riesgo residual: un administrador local o un malware con privilegios puede pedir a DPAPI que descifre la clave en ese
  mismo equipo. Se mitiga con certificado de 1 año, revocación individual (T-05.1) y la alerta de 24 h sin conectar
  (T-05.6). La clave de un PC robado o clonado no sirve en otro.

### Opción B: almacén de Windows (CNG/KSP), no exportable y con TPM
- A favor: la clave no se puede extraer ni siquiera con privilegios; el TPM la ata al hardware.
- En contra: exige un módulo nativo de Node o un ayudante .NET, más superficie de mantenimiento y una cadena de
  compilación distinta; no se puede probar sin PC con TPM. Contradice la decisión de ADR-0005 de seguir con Node.

## Recomendación

Opción A, dejando abierta la vía a la B.

## Decisión

Pendiente de que una persona marque este ADR como aceptada. La implementación (`windows-agent/agent-identity.js`) sigue
la opción A.

## Consecuencias

- Desviación respecto al plan (almacén de Windows y TPM): queda anotada en T-05.4 de `docs/PLAN_REMEDIACION.md`.
- Vía de migración: si el agente se reescribe en .NET (ADR-0005 lo permite si el tamaño o el antivirus dan problemas),
  se pasa al almacén de Windows con TPM y se registran de nuevo los agentes.
- `restrictDirectory` concede primero y quita la herencia después, para no dejar el directorio sin ninguna entrada de
  acceso si una cuenta no existe. La cuenta virtual del servicio solo existe con el servicio registrado: el MSI instala el
  servicio antes de registrar el agente.
- Probado en Windows de desarrollo: cifrado y descifrado con DPAPI de máquina, y ACL con `icacls`. **No probado:** que la
  cuenta virtual `NT SERVICE\ClinicSignAgent` resuelva en un servicio real de WinSW.

## Referencias

- `windows-agent/agent-identity.js`, `windows-agent/test/agent-identity.test.js`
- ADR-0005 (lenguaje del agente), `docs/PLAN_REMEDIACION.md` (PD-05)
