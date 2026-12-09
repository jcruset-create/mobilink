# Mobilink Driver · entrada de build propia para el portal del conductor

PR independiente, apilado sobre el #867. **Toca la configuración común de build
(`vite.config.ts`)**: necesita autorización expresa.

## Problema

El portal (`/conductor`) se servía desde la SPA del panel. `main.tsx` importa
`App` de forma estática, así que el conductor descargaba **todo el panel**
(unos 2,3 MB sin comprimir) antes de ver la pantalla de seguridad.

## Qué cambia

| Fichero | Cambio |
|---|---|
| `conductor.html` (nuevo) | HTML mínimo: `no-referrer`, `noindex` y el fondo de la marca para que no haya un destello blanco |
| `src/conductor.tsx` (nuevo) | Monta solo React y `DriverPortalPage` |
| `vite.config.ts` | **Solo con `VITE_DRIVER_ACTIVO=1`** añade la segunda entrada (`rollupOptions.input`) |
| `server/driver/index.ts` | Con el módulo encendido, `GET /conductor` sirve `dist/conductor.html`. Si el fichero no existe, sigue a la SPA como siempre |
| `server/index.ts` | Le pasa la carpeta `dist` a `montarDriver` (1 línea) |

En el #867, que es código del propio módulo, ya están el mapa con carga
diferida, la base de la API sin dependencias del panel y las fotos preparadas en
el móvil.

## Análisis de impacto

| Situación | Efecto en el panel y en las demás apps |
|---|---|
| `VITE_DRIVER_ACTIVO` sin definir (producción hoy) | **Ninguno.** El build sale **idéntico byte a byte** al del #867 (comprobado con `diff -r` de las dos carpetas `dist`) |
| `VITE_DRIVER_ACTIVO=1` | El `index.html` del panel referencia 10 ficheros en vez de 8: el CSS de Leaflet pasa a un fichero propio y aparece un auxiliar de 1,8 kB. Mismo peso total (3455 kB). El *chunk* de entrada pasa a llamarse `main-*.js` en lugar de `index-*.js` (los nombres ya llevaban hash; nada los referencia a mano) |
| Build en Render (entorno de compilación, ver «Recursos» abajo) | Se añade una entrada pequeña. El build local tarda lo mismo (unos 14 s el `vite build`). Pico de memoria medido en local: ver «Memoria del build» |
| Apps Capacitor / APK | No usan esta entrada; su build no define `VITE_DRIVER_ACTIVO` |
| Rutas del servidor | `/conductor` solo se intercepta con `DRIVER_ACTIVO=1` y si existe el fichero |

## Mediciones

Medido con Playwright (Chromium, perfil iPhone 13) contra el servidor real y la
base de pruebas, **sin compresión** (el entorno local no comprime).

| Red (perfil de DevTools) | Antes: SPA del panel | Después: entrada propia |
|---|---|---|
| Buena | 0,67 s · ~2,3 MB | **0,14 s** · 336 kB |
| 3G rápida (562 ms, 1,44 Mb/s) | 7,0 s | **3,4 s** |
| 3G lenta (2 s, 400 kb/s) | 24 s | **10,9 s** |

**Producción comprime.** `sea-tarragona.onrender.com` responde con
`content-encoding: br` (Cloudflare). Con gzip -9 el portal baja de 370 kB a
**123 kB** y el panel de 3477 kB a 843 kB.

Es una **estimación**, no una medición: en 3G lenta la descarga del portal
pasaría de unos 7 s a unos 2,5 s, más la latencia.

## Memoria del build (Fase 1.3)

Pico de memoria residente de todo el árbol de procesos de `npm run build`
(`tsc -b && vite build`), muestreado cada 50 ms. Contenedor Linux de 4 CPU y
16 GB, 05/12/2026:

| Build | Ronda 1 | Ronda 2 |
|---|---|---|
| `main` | 1946 MB | 2034 MB |
| #867, módulo apagado | 1932 MB | 1979 MB |
| #872, módulo apagado | 2050 MB | 1959 MB |
| #872, `VITE_DRIVER_ACTIVO=1` | 2013 MB | 2023 MB |

Solo la fase `vite build`, que es la que más memoria pide (`tsc -b` llega a
~1,6 GB), tres veces cada una:

| | Medidas | Media |
|---|---|---|
| `main` | 1983 · 1951 · 1983 MB | **1972 MB** |
| #872 apagado | 1935 · 1966 · 2004 MB | **1968 MB** |
| #872 encendido | 1973 · 1992 · 2008 MB | **1991 MB** (+19 MB, +1 %) |

Conclusiones sobre el build:

- **Apagado, el #872 no cambia el build de producción.** La salida es
  idéntica byte a byte a la del #867 y la memoria es la misma, dentro del
  ruido (±40 MB).
- **Encendido**, la segunda entrada sube el pico unos 19 MB (un 1 %), dentro
  del ruido.

## Recursos: ejecución y compilación son cosas distintas

| | Qué es | Qué hay (05/12/2026) | Qué le afecta el #872 |
|---|---|---|---|
| **Ejecución** | La máquina del servicio `mobilink` que sirve el panel y la API | **Plan Standard: 1 CPU y 2 GB de RAM**, comprobado en el panel de Render por el responsable y por la API (`plan: standard`) | **Nada.** El #872 cambia cómo se empaqueta el JavaScript, que el servidor solo sirve como ficheros estáticos. La memoria del proceso no cambia |
| **Compilación** | Las máquinas aparte donde Render ejecuta `npm install` y `npm run build` (su *build pipeline*). No comparten memoria con el servicio | La API de Render devuelve `buildPlan: starter` para el servicio de producción. Según la documentación oficial, el nivel *Starter* son **2 CPU y 8 GB de RAM**, y un build se cancela si los supera. **Falta confirmarlo en el panel**: Workspace → Settings → Build Pipeline | Unos 19 MB más de pico sobre unos 2 GB. Con 8 GB de techo hay margen de sobra. Si el nivel fuera otro, el margen sería el que dé ese nivel |

Notas:

- El comentario de `vite.config.ts` (anterior a este PR) dice que el build
  «corre con la RAM del plan del servicio (Starter = 512 MB)». No cuadra ni
  con el plan actual (Standard) ni con la documentación del *build pipeline*,
  que dice que el build no usa los recursos del servicio. No se ha cambiado:
  es código existente y no afecta al funcionamiento.
- El **build de `main` ya pide unos 2 GB** y Render lo compila hoy, lo que
  encaja con el nivel *Starter*.
- **Estado del #872**: técnicamente compatible con los recursos conocidos.
  Queda solo confirmar el nivel del *build pipeline* en el panel. Producción
  no se ve afectada mientras `VITE_DRIVER_ACTIVO` no esté definida.

## Margen pendiente (no hecho)

- Unos 125 kB del *chunk* de animaciones (`framer-motion`) se descargan porque
  Rollup ha colocado ahí el `jsx-runtime` de React. Evitarlo exige pasar
  `manualChunks` a forma de función, lo que reorganizaría los *chunks* de todo
  el panel. No compensa sin otra autorización.

## Reversión

Revertir este PR o compilar sin `VITE_DRIVER_ACTIVO`. Sin `conductor.html`, el
servidor sigue sirviendo el portal desde la SPA, como en el #867.
