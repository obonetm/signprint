# Verificador de la auditoría (`tools/audit-verify`)

Comprueba **sin el servidor** que la auditoría de un departamento no se ha tocado (ADR-0020). Sirve a IT, al DPD, a un
auditor externo o a un perito: solo necesita la exportación y, para fiarse del sello de tiempo, las raíces de la TSA.

## Qué comprueba

1. **La cadena de eventos:** cada evento enlaza con el anterior y su hash corresponde a su contenido. Detecta registros
   alterados, borrados e intercalados.
2. **Las anclas:** cada hora el servidor calcula la raíz Merkle (RFC 6962) de los eventos nuevos y la encadena. Si alguien
   rehace la cadena entera (cosa posible para quien controla la base de datos), deja de coincidir con las anclas.
3. **El sello de tiempo de cada ancla** (RFC 3161): que sella exactamente esa ancla y, con `--raices-tsa`, que lo firmó la
   TSA de confianza. Avisa si se selló más de 24 h después de crear el ancla.
4. **La copia externa** (`--anclas-externas`): las anclas que salieron al SIEM o una exportación anterior tienen que
   estar en la exportación. Es lo que impide que quien controla el servidor rehaga también las anclas.

## Uso

1. En la tablet o el navegador, como SuperAdmin administrando el departamento: Auditoría → exportación verificable
   (`GET /api/audit/export.json`). Se descarga `auditoria-<departamento>-<fecha>.json`.
2. En cualquier equipo con Python 3.11 o posterior:

```bash
python -m venv .venv && . .venv/bin/activate      # en Windows: .venv\Scripts\activate
pip install -r requirements.txt
python audit_verify.py auditoria-cirugia-2026-12-01.json --raices-tsa raices-tsa.pem --anclas-externas siem.log
```

- `--raices-tsa`: el PEM con la raíz del prestador de sellado de tiempo (la misma que se cargó en la pantalla «Sello de
  tiempo»).
- `--anclas-externas`: el registro del SIEM o del servidor syslog con las líneas `AUDIT_CHAIN_SEALED` (llevan
  «ancla <hash>»), o una exportación anterior guardada fuera del servidor.

Sale con **0** si todo es correcto, **1** si algo falla (lo explica cada línea `ERROR`) y **2** si no puede leer los
archivos.

## Tests

```bash
pip install -r requirements-dev.txt
python -m pytest tests -q
```

Usan la PKI de prueba de `tests/pki/` (solo pruebas). Los vectores comprueban que el cálculo es el mismo que el del
backend (`audit.service.ts` y `audit-anchor.service.ts`).