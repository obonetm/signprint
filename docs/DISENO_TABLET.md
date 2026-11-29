# Guía de diseño de la tablet

Guía propia de ClinicSign para `frontend-tablet/`. Recoge lo que la tablet ya usa: los tokens están en
`frontend-tablet/src/index.css` (bloque `@theme` de Tailwind v4) y el nombre del producto sale de `PRODUCT_NAME`
(`frontend-tablet/src/lib/brand.ts`). Si cambias un token, cámbialo allí y aquí.

## Principios

- **Claridad clínica.** La pantalla la usan profesionales con prisa y pacientes que no conocen la aplicación: una acción
  principal por pantalla, textos cortos en castellano y estados visibles (pendiente, firmado, pendiente de sello, error).
- **Sin modo oscuro.** Fondo blanco siempre; las superficies oscuras (`surface-dark`) solo para pantallas de bloqueo o
  traspaso al firmante.
- **Táctil primero.** Objetivos de al menos 44 px (en la práctica `h-11` a `h-16`; los botones principales `h-12`).
- **Color con significado.** El azul de marca solo para la acción principal y el estado activo; rojo, ámbar y verde solo
  para error, aviso y éxito. Nunca el color como única señal: acompáñalo de texto o icono.
- **Profundidad por capas, no por sombras.** Tarjetas sobre fondo suave (`surface-soft`) con borde fino (`hairline`);
  sombras solo `shadow-sm` o `shadow-soft` en elementos flotantes (diálogos, menús).

## Tokens

### Color de marca

| Token | Valor | Uso |
| --- | --- | --- |
| `brand-500` | `#0052ff` | Botón principal, enlaces, estado activo, foco |
| `brand-600` | `#003ecc` | Botón principal pulsado o *hover* |
| `brand-50` a `brand-300` | `#eef3ff` … `#85a9ff` | Fondos y bordes de selección suave |
| `brand-800` | `#00267f` | Texto sobre fondos `brand-50`/`brand-100` |

### Estados

| Token | Valor | Uso |
| --- | --- | --- |
| `status-success` | `#05b169` | Firmado, operación correcta |
| `status-warning` | `#f4b000` | Pendiente, por caducar, certificado de prueba |
| `status-error` | `#cf202f` | Error, rechazo, acción destructiva |

Los alias `status-pending`, `status-processing`, `status-completed` y `status-locked` son de componentes antiguos:
no los uses en componentes nuevos.

### Superficies y líneas

| Token | Valor | Uso |
| --- | --- | --- |
| `surface-bg`, `surface-card`, `canvas` | `#ffffff` | Fondo de página y de tarjeta |
| `surface-soft` | `#f7f7f7` | Bandas y fondos de lista |
| `surface-strong` | `#eef0f3` | Botón secundario, chip inactivo |
| `surface-border`, `hairline` | `#dee1e6` | Bordes de tarjetas y separadores |
| `hairline-soft` | `#eef0f3` | Separadores dentro de una tarjeta |
| `surface-dark`, `surface-dark-elevated` | `#0a0b0d`, `#16181c` | Solo pantallas de bloqueo o traspaso |

### Texto

| Token | Valor | Uso |
| --- | --- | --- |
| `text-primary` (`ink`) | `#0a0b0d` | Títulos y texto principal |
| `text-secondary` | `#5b616e` | Texto de apoyo (el más usado) |
| `text-neutral` | `#7c828a` | Metadatos, etiquetas |
| `text-muted` | `#a8acb3` | Marcadores de posición y deshabilitado |

## Tipografía

- Familia: la del sistema (`font-sans` y `font-display`: `system-ui`, que es Roboto en Android, San Francisco en iPad y
  Segoe UI en Windows) y la monoespaciada del sistema (`font-mono`: `ui-monospace`) para identificadores y hashes.
  Títulos con `letter-spacing: -0.03em`.
- **Sin fuentes web.** El producto funciona sin Internet: no se cargan fuentes (ni nada) de terceros, y la CSP no admite
  orígenes externos (lo comprueba `m6-security-headers.test.ts`). Si algún día hace falta una fuente concreta, se sirve
  desde el propio servidor con su licencia.
- Escala: `text-sm` para el cuerpo, `text-xs` para metadatos, `text-lg`/`text-xl` para títulos de sección y
  `text-2xl`/`text-3xl` solo para el título de una pantalla o el PIN.
- Pesos: 400 y 500 para texto, 600 para títulos y botones; 700 solo en cifras destacadas.

## Forma

- Botones y chips: `rounded-full`. Tarjetas y diálogos: `rounded-xl`. Campos de formulario: `rounded-md` o `rounded-lg`.
- Botón principal: `bg-brand-500 text-white`, `hover:bg-brand-600`. Secundario: `bg-surface-strong text-text-primary`.
  Destructivo: `bg-status-error text-white`, siempre con confirmación.

## Accesibilidad

- Contraste mínimo AA: `text-text-muted` no se usa para información necesaria.
- Foco visible en todos los controles (anillo `brand-500`).
- Mensajes de error junto al campo y en lenguaje claro, sin códigos internos.
