# Mobilink Driver · piloto, activación y reversión

> **Nada de esto se ha ejecutado en producción.** Es el procedimiento para
> cuando se autorice. Envíos reales: **desactivados**.

## 1. Entorno del piloto (sin afectar a ningún cliente)

El aislamiento del módulo es **por taller** (Assist) y **por central** (Central
Pro). El piloto se hace en producción, pero sobre un taller o una central que no
atiende a nadie:

| Producto | Qué hace falta | Cómo |
|---|---|---|
| Assist | Un taller de pruebas en `assist_talleres` | Alta desde el panel de talleres, o con la migración manual de abajo. Las asistencias de prueba se crean en ese taller |
| Central Pro | Una central de pruebas, o la única que hay con solo asistencias de prueba | `settings.mobilinkDriver.activo = true` solo en esa central |
| Envío | Ninguno | Canal **«Copiar enlace»**. El operador pasa el enlace al móvil de pruebas a mano (correo propio, AirDrop, QR…) |

```sql
-- MIGRACIÓN MANUAL (NO ejecutada). Taller de pruebas para el piloto.
INSERT INTO assist_talleres (nombre, telefono, activo, "createdAtMs", "updatedAtMs")
VALUES ('PRUEBAS Mobilink Driver', NULL, true,
        (extract(epoch from now())*1000)::bigint, (extract(epoch from now())*1000)::bigint)
RETURNING id;   -- ese id va a DRIVER_ASSIST_TALLERES
```

Hoy (05/12/2026) `assist_panel_users` está vacía y se entra al panel como
superadministrador o con el token. Para crear asistencias **en el taller de
pruebas**, el alta no deja elegir taller (PR #871). Por eso, en el piloto:

- o se le pone el taller a mano a la asistencia de prueba, con una migración
  de una línea con su id;
- o se usa `DRIVER_ASSIST_TALLERES=sin` **solo** mientras no haya ninguna
  asistencia real sin taller abierta. **Hoy no es el caso**, así que no se
  recomienda.

## 2. Activación: qué hace falta para cada cosa

| Ajuste | Dónde | Efecto | ¿Cuándo surte efecto? |
|---|---|---|---|
| `DRIVER_ACTIVO=1` | Render, variable de entorno | Monta rutas, crea tablas y arranca el barrido de fotos | **Reinicio** del servidor (Render reinicia al cambiar una variable) |
| `DRIVER_ASSIST_TALLERES` | Render | Talleres de Assist con el módulo | **Reinicio** |
| `DRIVER_ENVIO_REAL`, `DRIVER_CANAL_SMS`, `DRIVER_CANAL_WHATSAPP`, `DRIVER_WHATSAPP_CONTENT_SID` | Render | Envío real | **Reinicio**. No activar en el piloto |
| `VITE_DRIVER_ACTIVO=1` | Render, variable **de build** | El panel muestra el botón, el bloque y la pestaña; se compila `conductor.html` (con el #872) | **Nuevo build y despliegue** |
| `settings.mobilinkDriver` de una central | Base de datos, `connect_control_centers.settings` | Activa la central y apaga canales para ella | **Al instante**, en la siguiente petición (probado en la integración) |

Para ver el módulo hacen falta las dos variables: con `DRIVER_ACTIVO` sin
`VITE_DRIVER_ACTIVO`, el panel no enseña nada; con `VITE_DRIVER_ACTIVO` sin
`DRIVER_ACTIVO`, el panel lo intenta, recibe la SPA en lugar de JSON y no pinta
el bloque.

### Pasos del piloto

1. Merge con todo apagado, cuando se autorice. No cambia nada.
2. Crear el taller de pruebas y anotar su id.
3. En Render: `DRIVER_ACTIVO=1`, `DRIVER_ASSIST_TALLERES=<id>` y
   `VITE_DRIVER_ACTIVO=1`, y desplegar.
4. Crear una asistencia de prueba en ese taller y una solicitud con «Copiar
   enlace».
5. Seguir el guion del §4 con un iPhone y un Android **físicos**.

## 3. Reversión (comprobada en pruebas)

Ejecutada el 05/12/2026 contra la base de pruebas
(`scratchpad/reversion.sh`) con el servidor del #867:

| Paso | Resultado comprobado |
|---|---|
| Encendido: un enlace pendiente y otro contestado con foto | Los dos responden; la foto se sirve al operador |
| **Apagado** (`DRIVER_ACTIVO` sin definir) y reinicio | Las rutas del módulo dejan de existir: `/api/public/driver/…` y `/api/driver/…` devuelven la SPA, como antes del módulo. **Los datos se conservan: 23 solicitudes, 16 respuestas y 9 fotos antes y después.** El alta de asistencias funciona igual |
| Encendido otra vez | El enlace pendiente **vuelve a funcionar**; la revisión y la foto siguen disponibles |
| Taller fuera de `DRIVER_ASSIST_TALLERES` | Su enlace y su panel dan **404 en el acto**; el resto sigue |

### Qué pasa con cada cosa al desactivar

| | Módulo apagado | Taller o central fuera |
|---|---|---|
| **Solicitudes pendientes** | Siguen en la base; nadie puede verlas ni contestarlas | Igual, solo las de ese taller o central |
| **Enlaces ya enviados** | El conductor ve la página del panel (SPA) en lugar del portal, o «enlace no válido» si está compilado con el #872. No se guarda nada | «Enlace no válido» (404) |
| Al volver a encender | Los enlaces **no caducados** vuelven a funcionar | Igual |
| **Fotos guardadas** | Se quedan en el bucket privado. **El barrido de huérfanas no corre** mientras el módulo esté apagado | Se quedan; el barrido sigue para el resto |
| **Respuestas ya incorporadas** | Lo incorporado al expediente se queda (son las columnas de siempre y la nota) | Igual |

### Volver exactamente a como estaba antes del módulo

1. Quitar `DRIVER_ACTIVO` y `VITE_DRIVER_ACTIVO` en Render y desplegar.
   Comportamiento idéntico al previo (comprobado: mismas respuestas HTTP y
   capturas idénticas píxel a píxel).
2. Opcional, para borrar los datos: las tablas `driver_*` no las usa nada más.
   Borrarlas es una migración manual aparte, **no recomendada** mientras haya
   respuestas incorporadas que quieran conservar su traza.

## 4. Guion de pruebas físicas (por hacer)

Ninguna de estas pruebas se ha hecho en un dispositivo físico; las de
emulación están en `docs/mobilink-driver.md`. Marcar cada fila al hacerla, con
modelo, versión del sistema y del navegador.

| # | Prueba | iPhone · Safari | Android · Chrome | Esperado |
|---|---|---|---|---|
| 1 | Abrir el enlace copiado | ☐ | ☐ | Pantalla de seguridad en menos de 3 s con buena cobertura |
| 2 | Solo ubicación, GPS activado | ☐ | ☐ | Pide permiso, encuentra la posición y la envía en 2 pulsaciones |
| 3 | GPS **desactivado** en el sistema | ☐ | ☐ | Aviso «no hemos podido leer el GPS» y campo de texto |
| 4 | Permiso de ubicación **denegado** | ☐ | ☐ | Aviso de permiso y campo de texto; se puede enviar escribiendo |
| 5 | Corregir el punto tocando el mapa | ☐ | ☐ | El punto se mueve y la fuente pasa a «mapa» |
| 6 | Matrícula: confirmar la existente | ☐ | ☐ | «¿Es esta?» → Sí → Enviar |
| 7 | Matrícula: «No» y escribirla | ☐ | ☐ | Teclado en mayúsculas; se envía la escrita |
| 8 | Foto con **cámara** («Hacer foto») | ☐ | ☐ | Abre la cámara directamente; la foto sube y cuenta 1/6 |
| 9 | Foto desde la **galería** | ☐ | ☐ | Abre la galería; varias a la vez, hasta 6 |
| 10 | Foto HEIC desde la galería (iPhone) | ☐ | — | Sube convertida a JPEG |
| 11 | Foto HEIC en Android (si el móvil guarda HEIF) | — | ☐ | Aviso y propuesta de usar la cámara |
| 12 | Cobertura limitada (zona con 1 raya o modo «3G») | ☐ | ☐ | Carga en menos de 5 s; el envío termina |
| 13 | **Cortar la red** (modo avión) al pulsar Enviar | ☐ | ☐ | Aviso de sin conexión; los datos se quedan |
| 14 | Volver a tener red y reintentar | ☐ | ☐ | Confirmación; en el panel, **una** respuesta |
| 15 | Cerrar el navegador a medias y volver a abrir el enlace | ☐ | ☐ | «Hemos recuperado lo que habías escrito» |
| 16 | Abrir el enlace ya contestado en **otro** móvil | ☐ | ☐ | «Datos recibidos»; no deja reenviar ni enseña los datos |
| 17 | Enlace **caducado** (crear uno de 1 h y esperar) | ☐ | ☐ | «Este enlace no es válido o ha caducado» |
| 18 | Enlace **revocado** desde el panel | ☐ | ☐ | Mismo mensaje, en el acto |
| 19 | **Reenviar** desde el panel y abrir el enlace viejo | ☐ | ☐ | El viejo, no válido; el nuevo, válido |
| 20 | **Solicitud duplicada**: dos solicitudes al mismo conductor | ☐ | ☐ | Cada enlace va con lo suyo; el panel muestra las dos |
| 21 | Modo sol a pleno sol | ☐ | ☐ | Legible sin buscar sombra |
| 22 | Uso con una sola mano (pulgar) | ☐ | ☐ | Botones principales al alcance, abajo |
| 23 | Cambiar de idioma (ca, en, fr, pt) | ☐ | ☐ | Todo traducido, sin textos en castellano |
| 24 | **Recepción en Assist**: revisar, discrepancia, incorporar | ☐ (panel) | | Las marcas son correctas; la discrepancia exige decidir; el expediente se actualiza |
| 25 | **Recepción en Central Pro**: pestaña Conductor, incorporar | ☐ (panel) | | Igual, y el punto kilométrico va a la ubicación detallada |
| 26 | Fotos en la revisión del operador | ☐ (panel) | | Se ven; sin EXIF (comprobar con un visor de metadatos) |

Criterio para dar el piloto por bueno: las 26 filas en verde en los dos móviles,
o anotada y aceptada cada excepción.
