# Street View dentro del mapa del recorrido (opción 1)

El mapa del recorrido de una furgoneta (`/flota/recorrido/:objectno`) ya tiene
un botón **Street View** en cada parada. Sin clave abre Google Maps en otra
pestaña (opción 2, la que funciona hoy). Con clave, la vista de calle sale
**dentro de la propia ficha de la parada** (opción 1).

El código ya está preparado. Para activar la opción 1 solo hace falta:

1. Una clave de Google **solo para la Maps Embed API**, restringida a los
   dominios de la aplicación.
2. Ponerla en Render, en la variable `VITE_GOOGLE_MAPS_EMBED_KEY`, y volver a
   desplegar.

Si la variable está vacía o no existe, todo sigue como en la opción 2.

## Lo importante antes de empezar

- **No reutilizar `GOOGLE_MAPS_API_KEY`.** Esa clave la usa el servidor (rutas
  y geocodificación) y no está pensada para ir en el navegador. La de Street
  View sí va en el navegador: cualquiera que abra la página puede verla. Por eso
  tiene que ser **otra clave**, limitada a la Embed API y a nuestros dominios.
  Así, aunque alguien la copie, no le sirve fuera de nuestras páginas ni para
  otra API de Google.
- Se puede crear en el **mismo proyecto de Google Cloud** donde está la clave
  del servidor. Así ya tiene la facturación configurada.
- Las variables `VITE_` se leen **al compilar**. Cambiarla en Render sin volver
  a desplegar no tiene efecto.

## Dominios de la aplicación

| Entorno    | Dominio                                  |
|------------|------------------------------------------|
| Producción | `https://app.mobilink.es`                |
| Producción | `https://sea-tarragona.onrender.com`     |
| Staging    | `https://mobilink-staging.onrender.com`  |

## Texto para pegar en ChatGPT

> Necesito crear una clave de API de Google Maps para incrustar **Street View**
> en una página web con un `<iframe>` de la **Maps Embed API**
> (`https://www.google.com/maps/embed/v1/streetview?key=...&location=lat,lng`).
> Ya tengo un proyecto en Google Cloud con facturación activada y otra clave de
> Maps que usa mi servidor; **no quiero tocar esa**, quiero una nueva solo para
> esto.
>
> Guíame paso a paso, con los nombres exactos de los menús de la consola de
> Google Cloud (console.cloud.google.com), para:
>
> 1. Comprobar en qué proyecto estoy y que tiene la facturación activa.
> 2. Activar la **Maps Embed API** en ese proyecto (sin activar otras APIs que
>    no hagan falta).
> 3. Crear una **clave de API nueva** con el nombre «Mobilink – Street View
>    (navegador)».
> 4. Restringirla:
>    - **Restricción de aplicación:** «Sitios web» (referentes HTTP), con
>      exactamente estas entradas:
>      `https://app.mobilink.es/*`,
>      `https://sea-tarragona.onrender.com/*`,
>      `https://mobilink-staging.onrender.com/*`.
>    - **Restricción de API:** solo «Maps Embed API».
> 5. Poner un **límite de cuota diario** razonable para la Maps Embed API
>    (por ejemplo, unas 2.000 cargas al día) y una **alerta de presupuesto**
>    en la facturación, para enterarme si algo se dispara.
> 6. Decirme si la Maps Embed API en modo Street View tiene coste según la
>    tabla de precios actual de Google, y dónde lo compruebo.
> 7. Probar la clave: una URL de ejemplo que pueda abrir en el navegador para
>    ver que funciona. Explícame qué error saldría si la restricción de
>    dominio la bloquea (al abrirla fuera de mis dominios), para no confundirlo
>    con una clave mal creada.
>
> Al final, recuérdame que **no** debo pegar la clave en chats, correos ni
> documentos compartidos: solo en la variable de entorno del servidor de
> despliegue.

## Después de tener la clave

1. **Staging primero.** En Render, servicio de staging → *Environment* →
   añadir `VITE_GOOGLE_MAPS_EMBED_KEY` con la clave → *Save* → desplegar.
   Abrir `/flota`, entrar en una furgoneta, elegir una parada y pulsar
   **Street View**: debe salir la vista de calle encima de la ficha.
2. **Producción**, cuando staging esté bien: lo mismo en el servicio de
   producción. Se aplica en el siguiente despliegue.
3. **Si algo falla**, se borra la variable y se vuelve a desplegar. El botón
   vuelve a abrir Google Maps en otra pestaña.

## Si en vez de la vista sale un aviso de Google dentro del recuadro

Google indica el motivo dentro del propio recuadro. Los casos habituales:

- **La API no está activada** en el proyecto de la clave: activar la Maps
  Embed API (paso 2).
- **El dominio no está permitido**: revisar que el dominio desde el que se
  abre está en la lista de referentes, con `/*` al final.
- **Abrir la URL de la vista suelta**, fuera de la aplicación, también da
  error de dominio. Es la restricción funcionando: hay que probar desde la
  aplicación.
- Si en ese punto no hay fotos de Street View (un recinto cerrado, un camino
  privado), no sale la vista aunque la clave esté bien. En ese caso, el botón
  **Google Maps** de la ficha sigue sirviendo.
