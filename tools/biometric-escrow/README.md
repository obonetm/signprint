# Herramienta del custodio de la clave biométrica

Para el DPO, IT y el custodio externo. **Úsela siempre en un equipo sin red**, nunca en el servidor.

La clave privada con la que se descifra el vector biométrico de las firmas no existe entera en ningún sitio: se reparte en partes (Shamir) y hacen falta 2 de 3 para reconstruirla, solo en memoria y solo durante un descifrado con acta. El servidor solo guarda la clave pública y no puede descifrar. Procedimiento completo en la [guía de IT](../../docs/IT_DEPLOYMENT_GUIDE.md#custodia-de-la-clave-biométrica).

## Instalación

Python 3.11 o superior:

```bash
python -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt
```

## Uso

| Qué | Comando |
|---|---|
| Generar una clave y repartirla (3 partes, umbral 2) | `python escrow.py generate --label "Cirugía 2026" --out ./custodia` |
| Rotar: clave nueva con registro firmado y avalado por la anterior | `python escrow.py rotate --label "Cirugía 2027" --out ./custodia --previous-share parteA.txt --previous-share parteB.txt` |
| Comprobar un registro de rotación | `python escrow.py verify-rotation --record rotacion-<keyId>.json --previous-public public-anterior.pem` |
| Pasar a custodia la clave que generó un servidor anterior (todo en un paso) | `python escrow.py migrate-server-key --keys-dir <KEYS_VOLUME_PATH> --out <carpeta fuera del servidor>` |
| Repartir la clave que generó el servidor (solo el reparto) | `python escrow.py split-existing --private-key biometric_private.pem --label "Servidor" --out ./custodia` |
| Ver el registro de evidencias de un PDF firmado (sin partes) | `python escrow.py inspect --pdf firmado.pdf` |
| Descifrar el vector de un PDF firmado | `python escrow.py decrypt --pdf firmado.pdf --share parte-1.txt --share parte-3.txt --out ./peritaje --case "Diligencias 123/2026" --witness "DPO" --witness "Notario"` |

`generate` y `split-existing` escriben `public.pem` (se importa en el panel IT → Integraciones → *Custodia de la clave biométrica*) y una `parte-N-de-3-<clave>.txt` por custodio. Entregue cada parte a una persona distinta y bórrelas del equipo. Cada parte lleva una comprobación: una parte mal copiada se detecta al usarla.

`decrypt` comprueba, y lo deja en el acta:
- la firma PAdES del PDF (integridad y cobertura del archivo entero; la confianza en el certificado se valida aparte);
- que el sobre es el citado en la hoja de evidencias y que su vinculación (documento, PDF original, imágenes de firma) coincide con la hoja;
- que el descifrado con esa vinculación como AAD es correcto (un vector trasplantado de otro documento no descifra);
- que el resumen de evidencia que la tablet declaró (y con el que el servidor calculó el nivel N1/N2) corresponde a las muestras reales.

Genera `registro-biometrico.json`, un CSV de muestras por firma (canales t, x, y, presión, inclinación, altitud, acimut, giro) y `acta-custodia.txt`/`.json` con los hashes de todo. Devuelve 0 si todo cuadra, 2 si hay incidencias (el acta las detalla) y 1 si no se pudo descifrar. **Los archivos de salida contienen datos biométricos**: trátelos como tales y destrúyalos al terminar el peritaje.

Pendiente: exportación binaria ISO/IEC 19794-7 (requiere validar contra el texto de la norma); hoy las muestras se entregan en CSV/JSON con los mismos canales.

## Tests

```bash
pip install -r requirements-dev.txt && python -m pytest tests -q
```
