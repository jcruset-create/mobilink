import 'dart:convert';

// ── Entorno (producción por defecto) ─────────────────────────────────────────
//
// Sin nada al compilar, la app es EXACTAMENTE la de producción. La de pruebas
// se compila con:
//
//   flutter build apk --dart-define=ENTORNO=staging \
//     --dart-define=SUPABASE_ANON_KEY=sb_publishable_…
//
// En staging la URL de Supabase es la del proyecto de staging (abajo) y la
// clave PUBLICABLE (anónima) de staging NO está en el repositorio: se pasa al
// compilar y es OBLIGATORIA. Si falta, si es de servicio o si algo apunta a
// producción, la app no arranca (ver problemaConfiguracionEntorno y main.dart).
// En producción el define SUPABASE_ANON_KEY se IGNORA. Ver docs/apps-staging.md.
//
// Cualquier valor de ENTORNO que no sea exactamente «staging» es producción.
const String kEntorno = String.fromEnvironment('ENTORNO', defaultValue: 'produccion');
const bool kEsStaging = kEntorno == 'staging';

// Mismo proyecto Supabase que usa el panel web de TyreControl (RLS
// compartida: un tecnico con acceso_apk=true en tc_usuarios ve
// exactamente lo que sus politicas RLS le permiten, igual que en la web).
const String kSupabaseRefProduccion = 'qhbtpebfkckzmtdcutvv';
const String kSupabaseUrlProduccion = 'https://qhbtpebfkckzmtdcutvv.supabase.co';
const String kSupabaseAnonKeyProduccion = 'sb_publishable_byCj39mPoGMOKWkjkYZxwA_HfX7PMek';

// Proyecto Supabase de STAGING (mobilink-staging). La URL no es secreta; la
// clave publicable entra por --dart-define (Variables de Actions / Codemagic).
const String kSupabaseRefStaging = 'roninkyaqspavnggmdfm';
const String kSupabaseUrlStaging = 'https://roninkyaqspavnggmdfm.supabase.co';

const String kSupabaseUrl = kEsStaging ? kSupabaseUrlStaging : kSupabaseUrlProduccion;
const String kSupabaseAnonKey =
    kEsStaging ? String.fromEnvironment('SUPABASE_ANON_KEY') : kSupabaseAnonKeyProduccion;

// Backend Node (server/) — solo se usa para el reconocimiento de
// matricula por foto (requiere la clave de OpenAI, que debe quedarse
// en servidor). El resto de la app habla directo con Supabase.
const String kBackendUrlProduccion = 'https://sea-tarragona.onrender.com';
const String kBackendUrlStaging = 'https://mobilink-staging.onrender.com';
const String kBackendUrl = kEsStaging ? kBackendUrlStaging : kBackendUrlProduccion;

const String kHostProduccion = 'sea-tarragona.onrender.com';
const String kHostStaging = 'mobilink-staging.onrender.com';

// ── Candado contra mezclar entornos ──────────────────────────────────────────

/// Null si la configuración es coherente con el entorno, o el motivo para NO
/// arrancar (main.dart enseña el motivo y no hace nada más). Los parámetros
/// solo existen para los tests.
///
/// - STAGING: servidor = mobilink-staging, Supabase = proyecto de staging y
///   clave presente; nunca la de producción.
/// - PRODUCCIÓN: ni el servidor ni el Supabase pueden ser los de staging.
/// - En los dos: nunca una clave de servicio (salta la RLS; no puede ir en una
///   app), y todo por https.
String? problemaConfiguracionEntorno({
  bool esStaging = kEsStaging,
  String backendUrl = kBackendUrl,
  String supabaseUrl = kSupabaseUrl,
  String clave = kSupabaseAnonKey,
}) {
  final backend = _host(backendUrl);
  final supabase = _host(supabaseUrl);
  if (backend == null) return 'URL del servidor no válida: «$backendUrl».';
  if (supabase == null) return 'URL de Supabase no válida: «$supabaseUrl».';
  if (clave.isEmpty) {
    return esStaging
        ? 'Compilación de STAGING sin --dart-define=SUPABASE_ANON_KEY '
            '(la clave publicable de staging, ver docs/apps-staging.md).'
        : 'Falta la clave de Supabase.';
  }
  if (clave.startsWith('sb_secret_') || _jwt(clave)?['role'] == 'service_role') {
    return 'La clave de Supabase es de SERVICIO: la app solo admite la publicable.';
  }
  final refClave = _jwt(clave)?['ref'];

  if (esStaging) {
    if (backend != kHostStaging) {
      return 'La compilación de STAGING apunta al servidor «$backend» y solo puede '
          'hablar con $kHostStaging.';
    }
    if (supabase != '$kSupabaseRefStaging.supabase.co') {
      return 'La compilación de STAGING apunta al Supabase «$supabase» y solo puede '
          'usar el proyecto de staging ($kSupabaseRefStaging).';
    }
    if (clave == kSupabaseAnonKeyProduccion || refClave == kSupabaseRefProduccion) {
      return 'La compilación de STAGING lleva la clave de Supabase de PRODUCCIÓN.';
    }
  } else {
    if (backend == kHostStaging) {
      return 'La compilación de PRODUCCIÓN apunta al servidor de STAGING.';
    }
    if (supabase.contains(kSupabaseRefStaging)) {
      return 'La compilación de PRODUCCIÓN apunta al Supabase de STAGING.';
    }
    if (refClave == kSupabaseRefStaging) {
      return 'La compilación de PRODUCCIÓN lleva una clave de Supabase de STAGING.';
    }
  }
  return null;
}

/// Host en minúsculas de una URL https, o null si no lo es.
String? _host(String url) {
  final uri = Uri.tryParse(url);
  if (uri == null || uri.scheme != 'https' || uri.host.isEmpty) return null;
  return uri.host.toLowerCase();
}

/// Datos de una clave antigua en formato JWT («role», «ref»), o null si no lo es.
Map<String, dynamic>? _jwt(String clave) {
  final partes = clave.split('.');
  if (partes.length != 3) return null;
  try {
    final datos = jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(partes[1]))));
    return datos is Map<String, dynamic> ? datos : null;
  } catch (_) {
    return null;
  }
}

// PROVISIONAL, para probar desde el PC: además de la cámara, deja elegir la
// foto de un archivo (galería o explorador). Poner a false antes de cerrar
// la versión para los técnicos: en la tablet la foto se hace en el momento.
const bool kFotosDesdeArchivo = false;
