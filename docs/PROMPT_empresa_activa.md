# Prompt — Una empresa activa para toda la sesión de TyreControl

Visual de referencia: tres pantallas (el diálogo de entrada, la cabecera con
la empresa fija, y el aviso al abrir un enlace de otra empresa).

---

## 0. Qué pasa hoy

Cada pantalla resuelve la empresa **por su cuenta**, y de tres maneras
distintas:

| Cómo | Pantallas | Qué hace si nadie elige |
|---|---|---|
| Lee `?empresa=` de la URL | `KmFlota`, `PorDondeRuedan`, `RankingKilometraje`, `RevisionVehiculo` | `empresas[0]` — **la primera de la lista** |
| Estado local con su `<select>` | la mayoría (~20) | `empresas[0]`, o «Todas las empresas» |
| Es su tema (gestión de empresas) | `Empresas`, `EmpresaDetalle`, `Delegaciones` | — |

El resultado, medido: trabajando en *Mobilink Tarragona*, al abrir «Vehículos
en bases» aparece **ABRIL LOGISTIC S.L.** No es que se pierda la elección: es
que **nunca hubo una sola elección que perder**. Hay 26 elecciones
independientes y cada pantalla empieza de cero.

En el servidor el criterio ya es correcto y **no hay que tocarlo**:

```ts
// server/tyrecontrol/conciliacion/router.ts
export function empresaDe(solicitante, pedida) {
  if (!solicitante.esSuperadmin) return solicitante.empresaPropia || null;
  return String(pedida ?? "").trim() || solicitante.empresaPropia || null;
}
```

Un usuario que no es super-admin **no puede** pedir otra empresa aunque la
mande: se le da la suya. Y `puedeVerEmpresa()` (`server/tyrecontrol/empresaAcceso.ts`)
comprueba el acceso en cada endpoint que recibe una empresa. Esto es un
problema de **interfaz**, no de permisos.

---

## 1. Lo que se quiere

Una **empresa activa**, una sola, para toda la sesión:

1. Al entrar en TyreControl se pregunta cuál. No se puede seguir sin elegir.
2. Todas las pantallas enseñan esa empresa. Ninguna vuelve a preguntar.
3. Solo se cambia desde **la cabecera**, y el cambio vale para todo.

### Quién ve el diálogo

| Quién | Qué pasa |
|---|---|
| Super-admin | Ve todas las empresas. **Elige al entrar.** |
| Operador (técnico) | Ve las de `tc_operador_empresas` — por defecto, todas. **Elige al entrar.** |
| Cliente (rol `cliente`) | Tiene una sola. **No ve el diálogo**: entra directo y la cabecera la enseña sin «Cambiar». |

Con una sola empresa no se pregunta nunca. Preguntar algo que solo tiene una
respuesta es hacer perder un clic a todo el mundo todos los días.

---

## 2. Decisiones — DECIDIDO (30/11/2026)

Las cuatro confirmadas por Jordi: «sí a todo».

### 2.1 Pregunta en cada entrada, con la última preseleccionada

Al abrir TyreControl (sesión nueva del navegador) se pregunta, **con la última
empresa usada marcada y a un clic**. No se entra en silencio con la de ayer:
quien trabaja con ocho clientes necesita ver en qué empresa está antes de
tocar nada, y el diálogo es ese recordatorio.

Dentro de la misma sesión, navegar entre menús **no vuelve a preguntar**.

*Alternativa descartada:* recordar y no preguntar. Se descarta porque el día
que alguien se deja la sesión abierta de ayer, escribe sobre la empresa
equivocada y no hay forma de saber que lo hizo.

### 2.2 El cambio es global e inmediato

Cambiar desde la cabecera recarga la pantalla en la que estés con la empresa
nueva. Si la pantalla era el detalle de algo que pertenece a la empresa
anterior (una ficha de vehículo, una revisión), se vuelve al listado de esa
pantalla, no se deja una ficha ajena abierta.

### 2.3 Un enlace de otra empresa PREGUNTA, no obedece

`…/vehiculos/<id>?empresa=X` con `X` ≠ la activa: no se cambia solo. Se enseña
un aviso con dos botones: «Cambiar a X y abrirlo» o «Quedarme donde estoy».

Un enlace pegado en un correo no sabe en qué estabas tú. Si cambiara la
empresa sin avisar, acabarías mirando —o tocando— los neumáticos de otro
cliente creyendo que son los del que tenías abierto.

### 2.4 Qué pantallas quedan FUERA del bloqueo

Las que tratan de las empresas en sí, o del catálogo común:

- `Empresas`, `EmpresaDetalle` — la lista de empresas es su tema.
- `Delegaciones` — se gestionan por empresa, pero desde la ficha de empresa.
- `CatalogoNeumaticos`, `Medidas`, `PreciosMedida` — el catálogo es común.
- `Configuracion` — ajustes de plataforma.

**Esta lista hay que confirmarla pantalla a pantalla antes de programar.** No
se marca ninguna más como exenta sin decirlo.

### 2.5 «Todas las empresas» desaparece

En las pantallas que hoy ofrecen «Todas las empresas» como filtro
(`Neumaticos`, `AlmacenUsados`, `MontajesActuales`…), esa opción se va: con
una empresa activa, un listado de todas contradice el bloqueo. Quien necesite
ver varias, cambia de empresa.

En los formularios de alta, la empresa es la activa y **no se puede elegir
otra**: es la mitad de los neumáticos creados en la empresa equivocada.

### 2.6 La APK no se toca

Esto es solo el panel web. La APK tiene su propio flujo y su propio perfil.

---

## 3. Cómo se implementa

### 3.1 Un contexto, no 26 estados

Un `EmpresaActivaContext` junto a `TyreAuthContext`
(`src/modules/tyrecontrol/contexts/`), que expone:

```ts
{
  empresaId: string;          // nunca vacío una vez dentro
  empresa: Empresa;           // nombre, para la cabecera
  empresas: Empresa[];        // las que este usuario puede ver
  puedeCambiar: boolean;      // false si solo tiene una
  cambiar(id: string): void;  // la cambia para todo
}
```

Y un hook `useEmpresaActiva()`. **Una pantalla no vuelve a cargar la lista de
empresas ni a tener su propio `empresaId`**: lo pide al contexto.

### 3.2 Dónde se guarda

Una **cookie de sesión** por usuario (`tc_empresa_activa_<userId>`) para la
sesión en curso, y `localStorage` para recordar la última y preseleccionarla.
Por usuario: dos personas en el mismo navegador no se heredan la empresa.

*Cambió al construirlo.* El plan decía `sessionStorage`, pero es **por
pestaña**: abrir una ficha en pestaña nueva volvería a preguntar, y se abre
una ficha en pestaña nueva veinte veces al día. La cookie de sesión la
comparten todas las pestañas y muere al cerrar el navegador, que es
exactamente «una sesión».

### 3.3 El guardia

El layout de TyreControl (`layouts/TyreLayout.tsx`) no renderiza el contenido
hasta que hay empresa activa. Mientras no la haya, el diálogo. Sin cerrar
posible salvo «Salir».

### 3.3 bis El guardia falla ABIERTO

Esto es comodidad de interfaz, no seguridad (la seguridad es del servidor).
Si la lista de empresas no carga, tarda más de ocho segundos o no hay
usuario, **no se bloquea nada**: cada pantalla sigue como hasta ahora. Un
guardia que puede dejar fuera a todo el mundo por una petición colgada es
peor que no tener guardia.

### 3.4 La URL

Se mantiene `?empresa=` **solo como entrada**: al llegar con una distinta,
2.3. Las pantallas dejan de escribirla al cambiar de filtro, porque ya no hay
selector que cambiar.

*Cambió al construirlo.* Lo vigila un envoltorio por pantalla
(`ConEmpresaActiva`), no el layout. Las pantallas sin convertir usan ese
mismo `?empresa=` como su propio selector y lo escriben al cambiar de empresa
en su desplegable: vigilarlo desde el layout las bloquearía con un aviso cada
vez que alguien usa el desplegable de siempre.

Una empresa que no está en la lista del usuario se quita de la URL sin decir
nada: su id no debe servir ni para confirmar que existe.

### 3.5 Sin última usada, nada premarcado

*Salió al probarlo.* La primera versión del diálogo marcaba la primera de la
lista cuando no había «última usada», y un Intro despistado entraba en ella:
el mismo «coge la primera por orden alfabético» que se venía a quitar, con
otro disfraz. Ahora sin última no hay ninguna marcada y «Entrar» está
desactivado; escribir «mob» e Intro sí entra en la que se está viendo.

---

## 4. Trabajo, pantalla a pantalla

No vale un «buscar y reemplazar». Cada una de las ~26 pantallas hay que
mirarla y decidir si su empresa es **alcance** (la quita y usa la activa),
**filtro entre varias** (2.5) o **exenta** (2.4). Son cambios pequeños pero
uno por uno.

Orden sugerido: primero el contexto y el diálogo con dos pantallas
convertidas (`Vehículos en bases` y `Kilómetros por vehículo`), se prueba, y
el resto después. Un PR que toca 26 pantallas de golpe no se puede revisar.

---

### Estado de las entregas

| Entrega | Qué | Estado |
|---|---|---|
| 1 | Contexto, diálogo de entrada, chip de cabecera, aviso de enlace ajeno. Convertidas: **Vehículos en bases** y **Kilómetros por vehículo** | hecha (#821) |
| 2a | Las de **alcance**: la empresa decide qué se carga y no hay más | hecha (#822) |
| 2b | Las de **filtro y formulario**: listas con «Todas las empresas» y altas con su propio desplegable | hecha (#826) |
| 2c | Las que **escriben** (revisión, montajes, importadores) y las que **mezclan todas** sin filtro (inicio, informes, incidencias) | hecha |

### El inventario, pantalla a pantalla

Hecho leyendo cada una, no por nombre. Tres clases, y a cada clase se le hace
una cosa distinta:

- **Alcance** — la empresa decide qué se carga. Se quita el desplegable y se
  usa la activa. Lo único que hay que conservar es lo que hacía el `onChange`
  al cambiar de empresa (soltar la base elegida, cerrar lo abierto).
- **Filtro** — la lista es de varias empresas y la empresa es un filtro más,
  con «Todas». Se fija a la activa y «Todas» desaparece. Si además hay un
  formulario de alta con su propio desplegable, ese también se fija.
- **Exenta** — trata de las empresas en sí, o de algo común a todas.

| Pantalla | Clase | Estado | Nota |
|---|---|---|---|
| Vehículos en bases | alcance | ✅ 1 | soltaba la base elegida |
| Kilómetros por vehículo | alcance | ✅ 1 | leía `?empresa=` |
| Km de la flota | alcance | ✅ 2a | leía `?empresa=` |
| Por dónde ruedan | alcance | ✅ 2a | leía `?empresa=` |
| Conciliación telemática | alcance | ✅ 2a | |
| Propuestas de medida | alcance | ✅ 2a | soltaba el resultado del bloque |
| Unidades por identificar | alcance | ✅ 2a | ahora cierra la unidad abierta |
| Almacén de usados | alcance | ✅ 2a | ahora cierra la goma abierta |
| Control de tacógrafos | alcance | ✅ 2a | soltaba la base elegida |
| Vehículos | filtro + alta | ✅ 2b | el «filtro fijado» conserva delegación, tipo y bajas; la empresa ya no |
| Neumáticos | filtro + alta | ✅ 2b | carga solo los de la activa |
| Operaciones | filtro + alta | ✅ 2b | |
| Intervenciones | filtro + alta | ✅ 2b | |
| Histórico de revisiones | filtro | ✅ 2b | el PDF ya exigía empresa: ahora siempre la tiene |
| Planificación de revisiones | filtro | ✅ 2b | se filtra en la raíz; fuera la pestaña «Por cliente» |
| Lotes de revisión | filtro + alta | ✅ 2b | |
| Revisión de vehículo | alcance, **escribe** | ✅ 2c | buscaba en todas y cambiaba de empresa al elegir uno; ahora busca en la activa |
| Montajes actuales | alcance, **escribe** | ✅ 2c | cierra el montar/desmontar abierto al cambiar |
| Inicio (dashboard) | mezcla todas | ✅ 2c | arrancaba en «Todas las empresas» |
| Disponibles para revisar | mezcla todas | ✅ 2c | no tenía filtro: salían los de todos los clientes |
| Incidencias | mezcla todas | ✅ 2c | no tenía filtro; cierra la que se estuviera resolviendo al cambiar |
| Informes (todos) | filtro propio | ✅ 2c | `useFiltrosInformes`: un solo cambio para Inicio y los informes |
| Importar: informe de tacógrafo | alcance, **escribe** | ✅ 2c | no estaba en el inventario; arrancaba en la primera de la lista |
| Importar: histórico de albaranes | alcance, **escribe** | ✅ 2c | no estaba en el inventario |
| Importar: vehículos, revisiones, CheckPoint, Fleetcheck | exenta | — | la empresa la dice el propio fichero |
| Empresas, ficha de empresa | exenta | — | son su tema |
| Delegaciones | exenta | — | se gestionan por empresa |
| Usuarios | exenta | — | la empresa es un campo del usuario |
| Enlace con almacén | exenta | — | casa empresas con clientes del almacén |
| Catálogo, medidas, precios | exenta | — | común a todas |
| Configuración, tipos de incidencia, plantillas | exenta | — | de plataforma |

### Lo que salió al convertir las de filtro (2b)

- **Alta fija, edición libre.** Al DAR DE ALTA un neumático, un vehículo, una
  operación, una intervención o un lote, la empresa es la activa y no se elige
  otra. Al EDITAR un neumático o un vehículo que ya existe, el desplegable de
  empresa **se mantiene**: es la única forma de corregir uno que se creó donde
  no era, y quitarlo sería perder una capacidad que hoy existe.
- **«Planificación» tenía el filtro a medias.** «Todos los clientes» solo
  valía para las listas; el calendario, los indicadores y «por base» se
  calculaban sobre TODAS las empresas, eligieras la que eligieras. Ahora se
  filtra en la raíz y todas las pestañas heredan. La pestaña «Por cliente»
  —una tarjeta por empresa— desaparece: sería siempre una sola.
- **«Vehículos» ya tenía su propio apaño** para este mismo problema: el
  «filtro fijado», que guardaba el cliente en el navegador para no perderlo al
  ir y volver. Se conserva para delegación, tipo y «ver los de baja»; el
  cliente ya lo lleva la sesión. Una delegación fijada de OTRA empresa no se
  restaura: dejaría la lista vacía sin que se viera por qué.
- **Se descarga menos.** Vehículos, Neumáticos, Planificación y Lotes traían
  los datos de TODAS las empresas y filtraban en el navegador. Ahora piden
  solo los de la activa.

### Lo que salió al convertir las que escriben y las que mezclan (2c)

- **«Revisión de vehículo» cambiaba de empresa sola.** El buscador de
  matrículas buscaba en TODAS las empresas y, al elegir un vehículo de otra,
  cambiaba el desplegable sin decir nada. Es justo lo que esta función quiere
  evitar, y en la pantalla que más escribe. Ahora busca solo en la activa; si
  la matrícula no está, lo dice y recuerda que se cambia en la cabecera.
- **Un enlace a la revisión de un vehículo de otra empresa** (`?vehiculo=`
  sin `?empresa=`) ya no arrastra la empresa: avisa de quién es el vehículo y
  no carga nada. El enlace queda pendiente: si se cambia a esa empresa en la
  cabecera —lo que pide el aviso—, el vehículo se abre entonces. Con
  `?empresa=`, pregunta como en el resto y, al aceptar, abre el vehículo.
- **Inicio e informes no se envuelven en el guardia.** El Inicio es la
  pantalla de aterrizaje y tiene que pintar aunque la lista de empresas no
  cargue. La empresa les llega por `useFiltrosInformes`; si no hay activa,
  vuelve el desplegable «Todas las empresas» de siempre. El gancho ya solo
  guarda las fechas.
- **Los informes ya no suman todas las flotas.** «Todas las empresas» era el
  valor por defecto del super-admin: el ejecutivo, el económico y los demás
  salían agregando todos los clientes. Para ver otro cliente se cambia en la
  cabecera. Un total de TODOS los clientes ya no se puede sacar desde aquí; si
  se echa de menos, es una pantalla aparte y explícita, no un valor por
  defecto.
- **Dos importadores que no estaban en el inventario.** El del tacógrafo
  arrancaba en la PRIMERA empresa de la lista sin que nadie la eligiera, y
  simulaba e importaba ahí. Los dos importan ahora en la activa y la enseñan
  sin dejar cambiarla. Al cambiar en la cabecera sueltan lo simulado y los
  lotes listados: un «Deshacer» de la empresa anterior no puede quedar bajo el
  nombre de la nueva. El resto de «Importar» no cambia: en esos ficheros la
  empresa viene escrita dentro.
- **«Incidencias» y «Disponibles para revisar»** piden solo lo de la activa
  (`listarIncidencias` gana un filtro opcional; quien no lo pasa recibe lo de
  siempre).

Con esto no queda ninguna pantalla de trabajo con desplegable de empresa
propio. Los únicos que quedan son los de las exentas y el de EDITAR un
vehículo o un neumático ya creado.

**Lo que no cubre la prueba de navegador.** Comprueba qué empresa PIDE cada
pantalla y que no le queda desplegable; el backend simulado contesta error,
así que no se ve la pantalla pintando datos. Las conversiones no tocan cómo
se pinta —solo de dónde sale la empresa—, pero es un límite y hay que
decirlo.

**Una pantalla nueva** tiene que leer la empresa de `useEmpresaActiva()` y
envolver su ruta en `<ConEmpresaActiva>`. Si lleva su propio desplegable de
empresas, la cabecera vuelve a mentir en esa pantalla.

### La cabecera ya iba justa

Al medirla para meter el chip salió que **la del super-admin ya estaba rota
por debajo de 1536 px**: a 1280 medía 107 px de alto —el doble— y a 1024
«Salir» quedaba fuera de pantalla. Son los dieciséis iconos de acceso rápido.

No se ha rehecho; se ha comprobado que con el chip **no queda peor en ningún
ancho** (14 anchos de 390 a 2000 px, con nombre de empresa corto y largo), y
de paso queda mejor por debajo de 1440: 53 px siempre. En móvil sigue cortada
como antes. Arreglarla del todo es otro trabajo.

## 5. Criterios de aceptación

1. Entrar en TyreControl como super-admin pide empresa y no deja pasar sin ella.
2. Elegida *Mobilink Tarragona*, las 26 pantallas enseñan Mobilink Tarragona.
   **Ninguna** enseña otra, y ninguna tiene desplegable de empresa propio.
3. Cambiar en la cabecera cambia todas las pantallas.
4. Un usuario de rol `cliente` no ve el diálogo y entra directo a la suya.
5. Abrir un enlace con `?empresa=` de otra empresa pregunta, no cambia solo.
6. Un alta de neumático se crea en la empresa activa y no ofrece otra.
7. Recargar la página (F5) no vuelve a preguntar: la sesión sigue.
8. Cerrar el navegador y volver: pregunta, con la última marcada.

## 6. Ficheros de partida

- `src/modules/tyrecontrol/contexts/TyreAuthContext.tsx` — el perfil y `empresa_id`.
- `src/modules/tyrecontrol/layouts/TyreLayout.tsx` — cabecera y guardia.
- `src/modules/tyrecontrol/pages/*.tsx` — las 26.
- `server/tyrecontrol/conciliacion/router.ts` (`empresaDe`) y
  `server/tyrecontrol/empresaAcceso.ts` — **no se tocan**: el servidor ya
  decide bien quién ve qué.
