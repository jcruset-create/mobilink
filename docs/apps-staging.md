# Apps de STAGING: Mobilink Assist y TyreControl

Versiones de pruebas de las dos apps nativas que hablan con **staging** en vez
de con producción, y que se instalan **al lado** de las de producción (no las
sustituyen ni se actualizan encima).

| | Producción (sin cambios) | Staging |
|---|---|---|
| Servidor | `https://sea-tarragona.onrender.com` | `https://mobilink-staging.onrender.com` |
| Supabase (solo TyreControl) | proyecto de producción | proyecto de staging, **pasado al compilar** |
| Android · Assist | `com.example.sea_tarragona_operario` · «Mobilink Assist» | `com.example.sea_tarragona_operario.staging` · «Mobilink Assist STAGING» |
| Android · TyreControl | `com.seatarragona.tyrecontrol_app` · «Mobilink TyreControl» | `com.seatarragona.tyrecontrol_app.staging` · «Mobilink TyreControl STAGING» |
| iOS · Assist | `com.mobilink.assist` | `com.mobilink.assist.staging` |
| iOS · TyreControl | `com.seatarragona.tyrecontrolApp` | `com.seatarragona.tyrecontrolApp.staging` |
| Aviso «Hay una versión nueva» | activo | **desactivado** (no pide instalar la de producción) |
| Versión | la del pubspec, subida por la CI | la del pubspec tal cual (no se sube) |

## Cómo funciona

Todo cuelga de un único `--dart-define=ENTORNO=staging` al compilar:

- **Dart** (`lib/config.dart` de cada app): `kEsStaging` cambia la URL del
  servidor y, en TyreControl, la de Supabase. **Sin el define, los valores son
  exactamente los de siempre** (lo comprueba `test/config_entorno_test.dart`).
  Cualquier valor que no sea literalmente `staging` es producción.
- **Android** (`android/app/build.gradle.kts`): Flutter pasa los defines a
  Gradle; con `ENTORNO=staging` se añade `applicationIdSuffix = ".staging"` y
  el nombre «… STAGING». El manifiesto lee el nombre de
  `manifestPlaceholders["appLabel"]`, que sin el define vale lo mismo que el
  texto que había antes.
- **Aviso de actualización** (`lib/widgets/aviso_actualizacion.dart`): con
  `ENTORNO=staging` no comprueba nada. `/api/apps/list` habla de las versiones
  de producción y la de pruebas no debe ofrecer la de producción.
- **iOS**: `scripts/apps-staging/preparar-ios-staging.sh` cambia bundle id y
  nombre en la copia de trabajo justo antes de compilar (ver «iOS» abajo).

### Supabase de staging (TyreControl)

La URL y la clave publicable del proyecto de staging **no están en el
repositorio**, así que en staging son **obligatorias** al compilar:

```
--dart-define=SUPABASE_URL=https://<ref-de-staging>.supabase.co
--dart-define=SUPABASE_ANON_KEY=sb_publishable_…
```

Se sacan de Supabase → proyecto `mobilink-staging` → *Project Settings → API
Keys* (la **publicable**, nunca la *secret*/`service_role`) y *Data API*
(Project URL). Son las mismas que `VITE_SUPABASE_URL` y
`VITE_SUPABASE_ANON_KEY` del servicio de Render `mobilink-staging`.

Si faltan, si apuntan al proyecto de producción o si la clave es de servicio,
la app de staging **se niega a arrancar** (`problemaConfiguracionEntorno` en
`tyrecontrol_app/lib/config.dart`). En producción estos dos defines se ignoran.

Mobilink Assist no usa Supabase: solo necesita `ENTORNO=staging`.

## Android

### Desde GitHub Actions (recomendado)

1. Una vez: *Settings → Secrets and variables → Actions → **Variables***:
   `STAGING_SUPABASE_URL` y `STAGING_SUPABASE_ANON_KEY` (los valores de
   arriba). Solo los necesita TyreControl.
2. *Actions → «Build APKs de staging» → Run workflow*, eligiendo `ambas`,
   `assist` o `tyrecontrol`.
3. Al terminar, en el run, *Artifacts*: `mobilink-assist-staging-<versión>-<commit>.apk`
   y `mobilink-tyrecontrol-staging-….apk`.

El workflow (`.github/workflows/build-staging-apks.yml`) **no** sube versión,
**no** commitea, **no** etiqueta (Codemagic no se entera) y **no** publica
releases (el centro de descargas no las ve). Comprueba con `aapt2` que la APK
lleva el applicationId `.staging` y «STAGING» en el nombre antes de dejarla.
Va firmada con la clave de Mobilink, así que cada APK de staging se instala
encima de la anterior de staging.

### En local

```bash
cd flutter_app
flutter build apk --release --dart-define=ENTORNO=staging

cd tyrecontrol_app
flutter build apk --release --dart-define=ENTORNO=staging \
  --dart-define=SUPABASE_URL=https://<ref-de-staging>.supabase.co \
  --dart-define=SUPABASE_ANON_KEY=sb_publishable_…
```

(`flutter run --dart-define=ENTORNO=staging …` vale igual para depurar.)

### Instalar

Descargar la APK en la tablet o el móvil (o `adb install …apk`) y aceptar
«instalar apps desconocidas». Sale un **segundo icono** «… STAGING» junto al
de producción; los datos de una y otra están separados. Para quitarla, se
desinstala ese icono: la de producción no se toca.

## iOS (Codemagic, solo a mano)

En `codemagic.yaml` hay dos workflows nuevos, **`ios-assist-staging`** y
**`ios-tyrecontrol-staging`**, sin `triggering`: no los lanza ninguna
etiqueta ni ningún push, solo *Start new build* en la web de Codemagic.
Suben a **TestFlight** (interno) una app aparte, «… STAGING».

**Pasos del usuario, una vez por app, antes del primer build:**

1. **Apple Developer → Certificates, Identifiers & Profiles → Identifiers →
   «+» → App IDs**: registrar `com.mobilink.assist.staging` y
   `com.seatarragona.tyrecontrolApp.staging` (mismas capacidades que la de
   producción).
2. **App Store Connect → Apps → «+» → New App**: «Mobilink Assist STAGING» y
   «Mobilink TyreControl STAGING» con esos bundle id (el nombre en la tienda
   tiene que ser único: si está cogido, cualquier variante sirve). En
   TestFlight, añadir el grupo interno de técnicos/probadores.
3. Solo TyreControl: en **Codemagic → Environment variables**, grupo
   **`tyrecontrol_staging`** con `STAGING_SUPABASE_URL` y
   `STAGING_SUPABASE_ANON_KEY` (la publicable).
4. Lanzar el workflow a mano y, al acabar, instalar desde TestFlight.

Las claves de App Store Connect ya cargadas en Codemagic («Mobilink Assist»
y «Mobilink TyreControl») son de equipo y valen para las apps nuevas; la firma
la pide Codemagic sola (`ios_signing`) para el bundle id `.staging`.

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

## Limitaciones

- `lite_app` y `taller_app` no tienen versión de staging. Su
  `aviso_actualizacion.dart` aún no lleva la línea `_esStaging` (es inocua
  sin el define; se copia con su próximo cambio).
- Las APK de staging llevan la misma versión que la de producción del mismo
  commit: para distinguirlas, el nombre «STAGING» y el fichero
  `…-staging-<versión>-<commit>.apk`.
