# Ceremonia de claves biométricas

Procedimiento para generar, repartir, rotar y usar la clave privada que protege los datos biométricos de las firmas
(T-01.4, PD-01, ADR-0001). La clave privada **nunca** está en el servidor (T-01.1): se genera en un equipo sin red,
se reparte en 3 partes entre custodios distintos y hacen falta 2 para usarla. Cada departamento tiene su propia
clave.

Herramienta: [`tools/biometric-escrow`](../tools/biometric-escrow/README.md) (`escrow.py`).

## 1. Roles

| Rol | Quién (ejemplo) | Qué hace |
| --- | --- | --- |
| Custodio 1 | DPD (delegado de protección de datos) | Guarda la parte 1 |
| Custodio 2 | Responsable de IT | Guarda la parte 2 |
| Custodio 3 | Dirección médica o gerencia | Guarda la parte 3 |
| Operador | Técnico de IT (puede ser un custodio) | Maneja el equipo y la herramienta |
| Testigo | Persona ajena a los custodios (p. ej. secretaría de dirección o auditoría interna) | Comprueba los pasos y firma el acta |

La custodia es interna (decisión del 2026-11-26): las tres partes las guardan personas distintas del centro y en
lugares distintos.

## 2. Material

- Un **equipo sin red**: portátil con Wi-Fi y Bluetooth desactivados y sin cable de red, con Python 3.11 y la
  herramienta instalada (`pip install -r tools/biometric-escrow/requirements.txt`, hecho antes de desconectarlo).
- Un **USB nuevo** para sacar `public.pem` y el registro de rotación.
- **Tres sobres** opacos con lacre o sobres de seguridad numerados, y una impresora conectada por cable al equipo (o
  bolígrafo para copiar las partes a mano).
- Dos copias impresas del **acta** (sección 6).

## 3. Generar la primera clave de un departamento

1. Reúna a los tres custodios, el operador y el testigo. El testigo anota la hora de inicio en el acta.
2. El operador comprueba en voz alta que el equipo no tiene red (icono de red desconectado, Wi-Fi y Bluetooth
   apagados). El testigo lo verifica.
3. El operador ejecuta:
   `python escrow.py rotate --label "<Departamento> <año>" --out ./ceremonia`
   (sin `--previous-share`: es la primera clave). Se crean `public.pem`, tres `parte-N-de-3-<keyId>.txt` y
   `rotacion-<keyId>.json`.
4. El operador lee en voz alta el `keyId` (16 caracteres); el testigo lo anota en el acta.
5. Para cada custodio: el operador imprime (o el custodio copia a mano) **solo su parte**, la mete en su sobre, lo
   cierra y lo firma por fuera junto con el testigo. El custodio anota en el acta dónde guardará el sobre (caja
   fuerte, armario con llave… **lugares distintos** para cada parte).
6. El operador copia al USB **solo** `public.pem` y `rotacion-<keyId>.json`.
7. El operador borra la carpeta `./ceremonia` del equipo y vacía la papelera. El testigo lo comprueba.
8. En el panel de IT de ClinicSign → Integraciones → *Custodia de la clave biométrica*: IT pega `public.pem` y
   activa la clave. Comprueba que el `keyId` que muestra el panel es el del acta.
9. Todos firman el acta. El original se archiva con la documentación de seguridad del centro; el registro de rotación
   se guarda junto al acta.

## 4. Rotar la clave (nueva clave avalada por la anterior)

Se hace al cambiar un custodio, si una parte puede estar comprometida o según la política del centro.

1. Igual que los pasos 1 y 2 de la sección 3. Dos custodios de la clave **anterior** traen sus sobres.
2. El operador abre los dos sobres delante del testigo y ejecuta:
   `python escrow.py rotate --label "<Departamento> <año>" --out ./ceremonia --previous-share parteA.txt --previous-share parteB.txt`
   La herramienta reconstruye la clave anterior solo en memoria, genera la nueva y firma el registro de rotación con
   las dos (la anterior **avala** a la nueva).
3. Compruebe el registro: `python escrow.py verify-rotation --record ./ceremonia/rotacion-<keyId>.json --previous-public <public.pem anterior>`
   debe decir `CORRECTO`.
4. Siga los pasos 4 a 9 de la sección 3 con la clave nueva. Las partes de la clave anterior **se conservan**: sin
   ellas no se podrán descifrar las firmas antiguas. Vuelven a sus sobres (nuevos, firmados) y a su lugar.
5. Las tablets que tenían firmas pendientes cifradas con la clave anterior pueden enviarlas durante el periodo de
   gracia (`BIOMETRIC_KEY_GRACE_HOURS`, 72 h por defecto).

## 5. Descifrar un vector biométrico (peritaje)

Solo con una orden o motivo documentado (resolución judicial, reclamación…).

1. Reúna a dos custodios de la clave con la que se firmó el documento (el `keyId` figura en la hoja de evidencias del
   PDF), al operador y al testigo, en el equipo sin red.
2. `python escrow.py decrypt --pdf firmado.pdf --share parteA.txt --share parteB.txt --out ./peritaje --case "<expediente>" --witness "<nombre del testigo>"`
3. La herramienta comprueba el sello PAdES del PDF, que el vector corresponde a ese documento y que el resumen de
   evidencia cuadra con las muestras, y escribe `acta-custodia.txt`. Imprima y firme esa acta.
4. Entregue solo lo que pida la orden. Borre `./peritaje` del equipo cuando el perito lo haya recibido.

## 6. Plantilla de acta

```
ACTA DE CEREMONIA DE CLAVE BIOMÉTRICA — ClinicSign
Tipo:            [ ] Generación   [ ] Rotación   [ ] Descifrado (expediente: ______________)
Departamento:    ______________________________   Fecha: ____/____/______
Hora de inicio:  ______   Hora de fin: ______   Lugar: _____________________________
keyId nuevo:     ________________   keyId anterior (rotación/descifrado): ________________
Equipo sin red comprobado (sin Wi-Fi, Bluetooth ni cable):  [ ] Sí   Comprueba (testigo): __________

Parte  Custodio (nombre y cargo)          Lugar donde se guarda el sobre        Nº de sobre  Firma
1      ________________________________   ___________________________________   ________     ________
2      ________________________________   ___________________________________   ________     ________
3      ________________________________   ___________________________________   ________     ________

public.pem importado en el panel de IT y keyId comprobado: [ ] Sí   Por: ______________________
Carpeta de trabajo borrada del equipo: [ ] Sí   Comprueba (testigo): __________________________
Incidencias: ______________________________________________________________________________

Operador: ____________________   Testigo: ____________________
```

## 7. Limitaciones conocidas

- **Memoria del equipo.** Python no garantiza borrar la clave de la memoria al terminar: por eso se usa un equipo
  sin red que se apaga al acabar la ceremonia.
- **Reparto Shamir.** Hoy está implementado en la propia herramienta (con tests). Está decidido sustituirlo por una
  librería auditada (decisión del 2026-11-29); se hará en una tarea aparte manteniendo la lectura de las partes ya
  repartidas.
- **Pruebas en tablet real.** Falta comprobar en las tablets del centro el rendimiento de RSA-OAEP de 4096 bits.
