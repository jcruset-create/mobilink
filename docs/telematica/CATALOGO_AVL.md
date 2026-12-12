# Catálogo AVL

Qué significa cada identificador de E/S que envía el FMC650 y cómo se lee su
valor. Código: `server/telematica/catalogo/`.

Estado: **desarrollado y probado con pruebas automáticas. Ningún
identificador validado con un equipo real.**

## 1. Dos capas

| Capa | Fichero | Qué contiene | Quién la cambia |
|---|---|---|---|
| Tabla oficial | `fmc650.generado.ts` | Los 1.265 identificadores publicados por Teltonika, con tamaño, tipo, rango, multiplicador y unidad **tal cual**, erratas incluidas | Se regenera con `scripts/telematica-generar-catalogo.py`; no se edita a mano |
| Revisiones | `catalogo.ts` | Los identificadores estudiados uno a uno: nombre en castellano, factor y unidad que entrega Mobilink, clase de odómetro y de dónde sale cada afirmación | A mano, con su prueba |

Origen: <https://wiki.teltonika-gps.com/view/FMC650_Teltonika_Data_Sending_Parameters_ID>,
consultada el 6 de diciembre de 2026. No se copian las descripciones del
fabricante.

## 2. Reglas

- **No se inventa nada.** Un identificador que no está en la tabla oficial se
  devuelve en crudo con `conocido: false`.
- El multiplicador oficial con asterisco (p. ej. «0.01*» de las temperaturas
  BLE) remite a una nota de la página: no se aplica, se marca
  `multiplicador_ambiguo`.
- Un factor oficial que nadie ha revisado se aplica, pero marcado
  `factor_oficial_sin_revisar`.
- Datos binarios y de texto (hex, ASCII) no se convierten en número.
- El signo se aplica con el tamaño **real** con el que llegó el valor. Si no
  coincide con el publicado, se avisa.
- Cada valor interpretado lleva `validadoEnHardware: false`. Cambiará
  identificador a identificador, con el equipo delante.
- El receptor **no usa** el catálogo: guarda el crudo. Corregir el catálogo
  reinterpreta todo el histórico.

## 3. Revisados

| AVL | Nombre | Llega en | Se entrega en | Clase |
|---|---|---|---|---|
| 239 | Contacto | 0/1 | — | |
| 240 | Movimiento | 0/1 | — | |
| 21 | Cobertura móvil | 0–5 | — | |
| 200 | Modo de reposo | 0–3 | — | |
| 24 | Velocidad | km/h | km/h | |
| 181, 182 | PDOP, HDOP | ×10 | — | |
| 66 | Tensión de alimentación | mV | V | |
| 67 | Tensión de la batería interna | **mV** | V | |
| 68 | Corriente de la batería interna | mA | mA | |
| 216 | Odómetro total del equipo | m | km | acumulado del equipo |
| 199 | Odómetro del trayecto | m | km | trayecto |
| 192 | Odómetro del vehículo (tacógrafo/FMS) | m | km | real (candidato) |
| 48 | Origen de los datos del tacógrafo | 4 = FMS | — | |
| 36 | Kilometraje del cuadro (adaptador) | m | km | real, según modelo |
| 16 | Kilometraje contado por el adaptador | m | km | acumulado |

## 4. Erratas de la tabla oficial

| Dónde | Qué | Qué hacemos |
|---|---|---|
| 13412 «EBS Odometer» | Unidad «km/h» | Se conserva. No está revisado: no se interpreta como km hasta que el fabricante aclare la unidad |
| «124451 Auxil ext valve number 9» | Identificador imposible (no cabe en 2 bytes); entre el 12450 y el 12452 | Se aparta en `ERRATAS_FMC650`. No se adivina que sea el 12451 |
| 70, 10879–10904 | Aparecen dos veces (en dos secciones), a veces con «0.4» y «0,4» | Se fusionan; si difirieran en algo más, el generador se pararía |
| Tipos «Unsiged», «Unisgned» | Erratas de escritura | Se leen como «sin signo» |

## 5. Regenerar

1. Descargar la tabla de la página de origen y pasarla a TSV (columnas
   `section id name bytes type min max mult unit`).
2. `python3 scripts/telematica-generar-catalogo.py tabla.tsv server/telematica/catalogo/fmc650.generado.ts`
3. Cambiar la fecha de consulta en la cabecera del generado.
4. `npx vitest run server/telematica/catalogo` y revisar el diff: un cambio de
   unidad o de tamaño en un identificador revisado hay que entenderlo antes de
   aceptarlo.

## 6. Otros fabricantes

El catálogo es por modelo. Para otro equipo se añadirá su tabla generada y sus
revisiones, sin tocar las del FMC650.
