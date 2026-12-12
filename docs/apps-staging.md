# Apps de STAGING: Mobilink Assist y TyreControl

Versiones de pruebas de las dos apps nativas que hablan con **staging** en vez
de con producción, y que se instalan **al lado** de las de producción (no las
sustituyen ni se actualizan encima).

| | Producción (sin cambios) | Staging |
|---|---|---|
| Servidor | `https://sea-tarragona.onrender.com` | `https://mobilink-staging.onrender.com` |
| Supabase (solo TyreControl) | `qhbtpebfkckzmtdcutvv` | `roninkyaqspavnggmdfm` (URL en el repo; clave publicable **pasada al compilar**) |
| Icono | el de siempre | el mismo con **banda naranja «STAGING»** (y fondo adaptativo naranja en Android), generado al compilar |
| Android · Assist | `com.example.sea_tarragona_operario` · «Mobilink Assist» | `com.example.sea_tarragona_operario.staging` · «Mobilink Assist STAGING» |
| Android · TyreControl | `com.seatarragona.tyrecontrol_app` · «Mobilink TyreControl» | `com.seatarragona.tyrecontrol_app.staging` · «Mobilink TyreControl STAGING» |
| iOS · Assist | `com.mobilink.assist` | `com.mobilink.assist.staging` |
| iOS · TyreControl | `com.seatarragona.tyrecontrolApp` | `com.seatarragona.tyrecontrolApp.staging` |
| Aviso «Hay una versión nueva» | activo | **desactivado** (no pide instalar la de producción) |
| Si apunta al otro entorno | no arranca | no arranca |
| Versión | la del pubspec, subida por la CI | la del pubspec tal cual (no se sube) |

## Cómo funciona

Todo cuelga de un único `--dart-define=ENTORNO=staging` al compilar:

- **Dart** (`lib/config.dart` de cada app): `kEsStaging` cambia la URL del
  servidor y, en TyreControl, la de Supabase. **Sin el define, los valores son
  exactamente los de siempre** (lo comprueba `test/config_entorno_test.dart`).
  Cualquier valor que no sea literalmente `staging` es producción.
- **Candado** (`problemaConfiguracionEntorno` en `config.dart`, comprobado lo
  primero de todo en `main.dart`): si la configuración mezcla entornos, la app
  enseña una pantalla roja con el motivo y **no arranca** (no abre datos
  locales ni toca la red). Ver «Imposible conectar con el otro entorno».
- **Icono**: `scripts/apps-staging/generar-iconos-staging.py` parte de los
  iconos de producción que ya hay en el proyecto y escribe una copia con una
  banda naranja «STAGING» **en otra carpeta**; los de producción no se tocan.
  En Android lo llama Gradle; en iOS, el script de preparación.
- **Android** (`android/app/build.gradle.kts`): Flutter pasa los defines a
  Gradle; con `ENTORNO=staging` se añade `applicationIdSuffix = ".staging"` y
  el nombre «… STAGING». El manifiesto lee el nombre de
  `manifestPlaceholders["appLabel"]`, que sin el define vale lo mismo que el
  texto que había antes. Con el define, además, genera los iconos de staging
  en `build/generated/iconos-staging/res` y los añade a los sourceSets de
  `debug`, `profile` y `release`, que mandan sobre `main`. Sin el define ese
  bloque no se ejecuta.
- **Aviso de actualización** (`lib/widgets/aviso_actualizacion.dart`): con
  `ENTORNO=staging` no comprueba nada. `/api/apps/list` habla de las versiones
  de producción y la de pruebas no debe ofrecer la de producción.
- **iOS**: `scripts/apps-staging/preparar-ios-staging.sh` cambia bundle id,
  nombre e icono (`AppIcon-Staging`) en la copia de trabajo justo antes de
  compilar (ver «iOS» abajo).

Para compilar la de staging hace falta **python3 con Pillow ≥ 10.1**
(`python3 -m pip install "pillow>=10.1"`), solo por el icono. Los workflows
de staging lo instalan solos; la compilación de producción no lo necesita.

### Supabase de staging (TyreControl)

- **URL**: `https://roninkyaqspavnggmdfm.supabase.co`, escrita en
  `tyrecontrol_app/lib/config.dart` (`kSupabaseUrlStaging`). No es secreta.
- **Clave publicable** (`sb_publishable_…`): **no está en el repositorio**.
  En staging es obligatoria al compilar:

  ```
  --dart-define=SUPABASE_ANON_KEY=sb_publishable_…
  ```

  Se saca de Supabase → proyecto `mobilink-staging` → *Project Settings → API
  Keys* → **Publishable key**. Es la misma que `VITE_SUPABASE_ANON_KEY` del
  servicio de Render `mobilink-staging`. **Nunca** la *secret* /
  `service_role`: la app la rechaza.

En producción el define se ignora: URL y clave son las de siempre.

Mobilink Assist **no usa Supabase** directamente (el login va por el servidor
Node, que es quien habla con Supabase): solo necesita `ENTORNO=staging`.

### Imposible conectar con el otro entorno

`problemaConfiguracionEntorno()` (en `lib/config.dart` de cada app) se
comprueba **lo primero** en `main.dart`. Si devuelve un motivo, la app enseña
una pantalla roja «Compilación mal configurada» y no hace nada más. En
TyreControl se comprueba otra vez antes de `Supabase.initialize`.

| Compilación | No arranca si… |
|---|---|
| STAGING (las dos) | el servidor no es `mobilink-staging.onrender.com` (p. ej. `sea-tarragona.onrender.com`) |
| STAGING (TyreControl) | el Supabase no es `roninkyaqspavnggmdfm`; falta la clave; la clave es la de producción o un JWT con `ref` de producción |
| PRODUCCIÓN (las dos) | el servidor es `mobilink-staging.onrender.com` |
| PRODUCCIÓN (TyreControl) | el Supabase es `roninkyaqspavnggmdfm` o la clave es un JWT con `ref` de staging |
| Cualquiera (TyreControl) | la clave es de servicio (`sb_secret_…` o JWT con `role: service_role`); alguna URL no es `https://` |

Lo cubren los tests `test/config_entorno_test.dart` de cada app, en los dos
sentidos. Los workflows de staging también rechazan antes de compilar una
`STAGING_SUPABASE_ANON_KEY` vacía, de servicio o igual a la de producción.

### Sesiones y datos separados

Comprobado en el código de las dos apps:

- **Almacenamiento**: `SharedPreferences`, `flutter_secure_storage` (Assist:
  nombre y código del técnico), Hive (`sea_*`, `tc_*`) y la sesión de
  Supabase de TyreControl (`sb-<ref>-auth-token`) viven en el almacén
  privado de cada app. Como el applicationId (Android) y el bundle id (iOS)
  son distintos, staging y producción no ven nada la una de la otra. En iOS
  el Llavero se separa por bundle id porque **ninguna** de las dos apps
  declara `keychain-access-groups` (no tienen fichero `.entitlements`). En
  TyreControl, además, la clave de la sesión lleva la referencia del
  proyecto, distinta en cada entorno.
- **Deep links / esquemas de URL**: ninguna de las dos apps declara esquemas
  propios ni enlaces (ni `intent-filter` con `VIEW`/`<data android:scheme>`
  en Android, ni `CFBundleURLTypes` ni *Associated Domains* en iOS; el único
  `scheme="https"` de TyreControl está en `<queries>`, que sirve para abrir
  PDFs fuera, no para recibir enlaces). No hay nada que pueda abrir la app de
  producción desde la de staging, así que no hace falta un esquema distinto.
  Si algún día se añade uno, la de staging tiene que llevar otro.
- **FileProvider / authorities**: no hay ninguno escrito a mano en los
  manifiestos, así que las dos se pueden instalar a la vez sin conflicto.

## Android

### Desde GitHub Actions (recomendado)

1. Una vez: *Settings → Secrets and variables → Actions → **Variables** →
   New repository variable*: `STAGING_SUPABASE_ANON_KEY` = la clave
   publicable de staging. Solo la necesita TyreControl. (Si existía
   `STAGING_SUPABASE_URL` de una versión anterior, ya no se usa y se puede
   borrar.)
2. *Actions → «Build APKs de staging» → Run workflow*, eligiendo `ambas`,
   `assist` o `tyrecontrol`.
3. Al terminar, en el run, *Artifacts*: `mobilink-assist-staging-<versión>-<commit>.apk`
   y `mobilink-tyrecontrol-staging-….apk`.

El workflow (`.github/workflows/build-staging-apks.yml`) **no** sube versión,
**no** commitea, **no** etiqueta (Codemagic no se entera) y **no** publica
releases (el centro de descargas no las ve). Comprueba con `aapt2` que la APK
lleva el applicationId `.staging`, «STAGING» en el nombre y el icono de
staging (fondo adaptativo `#FF6D00`) antes de dejarla.
Va firmada con la clave de Mobilink, así que cada APK de staging se instala
encima de la anterior de staging.

### En local

```bash
python3 -m pip install "pillow>=10.1"   # una vez, para el icono

cd flutter_app
flutter build apk --release --dart-define=ENTORNO=staging

cd tyrecontrol_app
flutter build apk --release --dart-define=ENTORNO=staging \
  --dart-define=SUPABASE_ANON_KEY=sb_publishable_…
```

(`flutter run --dart-define=ENTORNO=staging …` vale igual para depurar.)

### Instalar

Descargar la APK en la tablet o el móvil (o `adb install …apk`) y aceptar
«instalar apps desconocidas». Sale un **segundo icono** «… STAGING», con la
banda naranja, junto al de producción; los datos de una y otra están separados. Para quitarla, se
desinstala ese icono: la de producción no se toca.

## iOS (Codemagic, solo a mano)

En `codemagic.yaml` hay dos workflows nuevos, **`ios-assist-staging`** y
**`ios-tyrecontrol-staging`**, sin `triggering`: no los lanza ninguna
etiqueta ni ningún push, solo *Start new build* en la web de Codemagic.
Suben a **TestFlight** (interno) una app aparte, «… STAGING».

**Bundle IDs exactos** (los que pone `preparar-ios-staging.sh` y piden los
workflows de Codemagic):

| App | Producción | Staging |
|---|---|---|
| Mobilink Assist | `com.mobilink.assist` | **`com.mobilink.assist.staging`** |
| TyreControl | `com.seatarragona.tyrecontrolApp` | **`com.seatarragona.tyrecontrolApp.staging`** |

**Pasos del usuario, una vez por app, antes del primer build.** Cada app de
staging se da de alta en la **misma cuenta/equipo de Apple** que su app de
producción (la que usa la clave de Codemagic «Mobilink Assist» o «Mobilink
TyreControl»).

1. **Registrar el App ID** — <https://developer.apple.com/account> →
   *Certificates, Identifiers & Profiles* → *Identifiers* → **«+»** →
   *App IDs* → *Continue* → tipo **App** → *Continue*:
   - *Description*: `Mobilink Assist STAGING` (o `TyreControl STAGING`). Sin
     acentos ni símbolos: Apple solo admite letras, números y espacios.
   - *Bundle ID*: **Explicit**, `com.mobilink.assist.staging` (o
     `com.seatarragona.tyrecontrolApp.staging`).
   - *Capabilities*: **las mismas que el App ID de producción**. En el
     repositorio ninguna de las dos apps pide capacidades especiales: no hay
     fichero `.entitlements` ni `SystemCapabilities` en el proyecto. Lo que
     usan (cámara, fotos, ubicación también en segundo plano, Face ID,
     Bluetooth en TyreControl) son permisos del `Info.plist`, no capacidades
     del App ID. Así que se deja lo que Apple marca por defecto. Para estar
     seguro, abrir en la misma lista el App ID de producción
     (`com.mobilink.assist` / `com.seatarragona.tyrecontrolApp`) y marcar lo
     mismo que tenga marcado.
   - *Continue* → *Register*.
2. **Perfil de distribución** — en la misma web, *Profiles* → **«+»** →
   *Distribution* → **App Store Connect** → *Continue* → App ID: el
   `.staging` recién creado → *Continue* → el **certificado de distribución**
   que ya usa producción (el que tiene Codemagic) → *Continue* → nombre
   `Mobilink Assist STAGING App Store` (o `TyreControl STAGING App Store`) →
   *Generate*. No hace falta descargarlo.
3. **Crear la app** — <https://appstoreconnect.apple.com> → *Apps* →
   **«+»** → *New App* (*Nueva app*):
   - *Platforms*: **iOS**.
   - *Name*: **`Mobilink Assist STAGING`** / **`TyreControl STAGING`**. Tiene
     que ser único en toda la App Store: si está cogido, cualquier variante
     sirve (p. ej. `Mobilink TyreControl STAGING`); el nombre que sale en el
     iPhone lo pone el `Info.plist`, no éste.
   - *Primary Language*: **Spanish (Spain)**.
   - *Bundle ID*: el `.staging` del desplegable (sale si el paso 1 está bien).
   - *SKU*: `mobilink-assist-staging` / `tyrecontrol-staging` (texto libre,
     solo interno).
   - *User Access*: *Full Access*.
   - *Create*. No se rellena ficha de tienda: solo se usará TestFlight.
4. **Grupo interno de TestFlight** — en la app recién creada → *TestFlight* →
   *Internal Testing* → **«+»** → nombre `Técnicos STAGING` → activar
   *Enable automatic distribution* → *Create* → *Testers* → «+» → marcar las
   personas (tienen que ser usuarios del equipo de App Store Connect) → *Add*.
   Los workflows suben con `submit_to_testflight: false`, igual que
   producción: con distribución automática, cada build le llega al grupo en
   cuanto Apple termina de procesarlo.
5. **Perfiles en Codemagic** — los workflows piden la firma con
   `ios_signing` (`distribution_type: app_store` + `bundle_identifier` del
   `.staging`), igual que producción. Codemagic la busca entre los ficheros
   de firma del equipo:
   *Codemagic → Teams → (el equipo) → **codemagic.yaml settings** → **Code
   signing identities***:
   - *iOS certificates*: el certificado de distribución de producción ya
     está; no hay que hacer nada.
   - *iOS provisioning profiles* → **Fetch profiles** → elegir la integración
     de App Store Connect (**«Mobilink Assist»** para Assist, **«Mobilink
     TyreControl»** para TyreControl, las mismas de `integrations:` en
     `codemagic.yaml`) → marcar el perfil creado en el paso 2 → *Download
     selected*. Tiene que salir con el bundle id `.staging` y tipo *App
     Store*.

   Si el workflow falla en «Aplicar los perfiles al proyecto Xcode» diciendo
   que no hay `export_options.plist`, es que este paso (o el 1/2) falta.
6. **Variables de Codemagic (solo TyreControl)** — *Codemagic → Teams →
   (el equipo) → Global variables and secrets* (o, en la app de Codemagic,
   *Environment variables*): grupo **`tyrecontrol_staging`** con
   `STAGING_SUPABASE_ANON_KEY` = la clave **publicable** de staging (marcarla
   *Secret* no hace daño). La URL ya no hace falta: está en el código.
   Assist no necesita variables.
7. **Lanzar** — Codemagic → la app → *Start new build* → rama
   `main` (cuando esto esté mergeado) → workflow **`STAGING · Mobilink
   Assist · iOS → TestFlight (manual)`** o **`STAGING · Mobilink TyreControl
   · iOS → TestFlight (manual)`**. Al acabar, instalar desde TestFlight: sale
   un segundo icono «… STAGING» con la banda naranja.

Las claves de App Store Connect ya cargadas en Codemagic («Mobilink Assist»
y «Mobilink TyreControl») son de equipo y valen para las apps nuevas: no hay
que crear otra clave.

**Por qué un script y no un xcconfig/esquema**: el bundle id está escrito en
los ajustes del target Runner del `project.pbxproj`, que mandan sobre
cualquier xcconfig. Para cambiarlo por xcconfig habría que convertir la línea
de **producción** en una variable, y la firma de Codemagic
(`xcode-project use-profiles`) lee esa línea para elegir el perfil: era
arriesgar la entrega de producción. Con el script, los ficheros de iOS del
repositorio no cambian y el workflow de staging los modifica solo en su
checkout de usar y tirar.

En un Mac, a mano:

```bash
bash scripts/apps-staging/preparar-ios-staging.sh assist   # o tyrecontrol
cd flutter_app && flutter build ipa --dart-define=ENTORNO=staging
# y para dejarlo como estaba (NO commitear esos cambios):
git checkout -- flutter_app/ios/Runner.xcodeproj/project.pbxproj flutter_app/ios/Runner/Info.plist
rm -rf flutter_app/ios/Runner/Assets.xcassets/AppIcon-Staging.appiconset
```

## Qué cuenta usar

Los usuarios y datos de prueba son los de la guía de staging
(`docs/staging/README.md` en la rama `staging`, §1.2 y §7). Todos son
**ficticios** y solo existen en staging; las contraseñas las eligió quien
montó staging y no están en el repositorio.

- **Mobilink Assist (APK)**: los técnicos no son usuarios de Supabase, entran
  con nombre y código de operario: «PRUEBAS Técnico Ana/Bruno/Carla», códigos
  **9101, 9102 y 9201**. Ven las asistencias de prueba `0000PRA`, `0000PRB` y
  `0000PRC` (talleres «PRUEBAS Taller Norte/Sur»). Desde el panel de staging
  (`https://mobilink-staging.onrender.com/acceso`) se asignan y se siguen con
  `operador.assist` u `oficina.staging`.
- **TyreControl (APK)**: el técnico **`tecnico.tc`** («PRUEBAS Técnico TC»),
  que entra con su **PIN** y solo ve el cliente **MOBILINK TEST**: base
  «MOBILINK TEST · Base Pruebas», tractoras `1111TST`/`2222TST` y
  semirremolques `R1111TST`/`R2222TST` con sus 24 neumáticos, `3333TST`
  (ambigua) y `9999TST` (no registrada). En el panel web de staging, como
  `oficina.staging`.

**Nunca** se entra en una app de staging con un usuario de producción: no
existe allí, y si existiera sería una coincidencia que no hay que fomentar.

## Garantías para producción

- Sin `--dart-define=ENTORNO=staging`, `config.dart` da los mismos valores que
  antes (test `config_entorno_test.dart` en las dos apps).
- Sin el define, Gradle no añade sufijo y el nombre del manifiesto es el mismo
  texto de antes: mismo applicationId, nombre y versión.
- Los workflows de producción (`build-assist-apk.yml`,
  `build-tyrecontrol-apk.yml`) y los de Codemagic de producción no cambian.
- Los ficheros de iOS del repositorio no cambian.
- Los iconos de producción no cambian: los de staging se generan en
  `build/` (Android) o en el checkout de usar y tirar (iOS).
- Si una compilación de producción apuntara a staging, no arrancaría
  (candado de `config.dart`).

## Limitaciones

- `lite_app` y `taller_app` no tienen versión de staging. Su
  `aviso_actualizacion.dart` aún no lleva la línea `_esStaging` (es inocua
  sin el define; se copia con su próximo cambio).
- Las APK de staging llevan la misma versión que la de producción del mismo
  commit: para distinguirlas, el nombre «STAGING» y el fichero
  `…-staging-<versión>-<commit>.apk`.
