// ── Entorno (producción por defecto) ─────────────────────────────────────────
//
// Sin nada al compilar, la app es EXACTAMENTE la de producción. La de pruebas
// se compila con:
//
//   flutter build apk --dart-define=ENTORNO=staging
//
// y entonces habla con el servidor de staging, se instala al lado de la de
// producción (applicationId con «.staging», ver android/app/build.gradle.kts)
// y no ofrece actualizar a la de producción. Ver docs/apps-staging.md.
//
// Cualquier valor que no sea exactamente «staging» es producción.
const String kEntorno = String.fromEnvironment('ENTORNO', defaultValue: 'produccion');
const bool kEsStaging = kEntorno == 'staging';

const String kBackendUrlProduccion = 'https://sea-tarragona.onrender.com';
const String kBackendUrlStaging = 'https://mobilink-staging.onrender.com';

const String kBackendUrl = kEsStaging ? kBackendUrlStaging : kBackendUrlProduccion;
