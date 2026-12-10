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

// ── Candado contra mezclar entornos ──────────────────────────────────────────
//
// La app se NIEGA a arrancar (ver main.dart) si la compilación de staging
// apunta a producción o al revés. Con los valores de arriba nunca pasa; esto
// está para que un cambio futuro o un define mal puesto no lo hagan posible
// sin que salte a la vista. Mobilink Assist no usa Supabase directamente (el
// login va por el servidor), así que solo se comprueba el servidor.
const String kHostProduccion = 'sea-tarragona.onrender.com';
const String kHostStaging = 'mobilink-staging.onrender.com';

/// Null si la configuración es coherente con el entorno, o el motivo para no
/// arrancar. Los parámetros solo existen para los tests.
String? problemaConfiguracionEntorno({
  bool esStaging = kEsStaging,
  String backendUrl = kBackendUrl,
}) {
  final uri = Uri.tryParse(backendUrl);
  if (uri == null || uri.scheme != 'https' || uri.host.isEmpty) {
    return 'URL del servidor no válida: «$backendUrl».';
  }
  final host = uri.host.toLowerCase();
  if (esStaging && host != kHostStaging) {
    return 'La compilación de STAGING apunta a «$host» y solo puede hablar '
        'con $kHostStaging.';
  }
  if (!esStaging && host == kHostStaging) {
    return 'La compilación de PRODUCCIÓN apunta al servidor de STAGING.';
  }
  return null;
}
