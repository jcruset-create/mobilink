import 'dart:convert';

// ── Entorno (producción por defecto) ─────────────────────────────────────────
//
// Sin nada al compilar, la app es EXACTAMENTE la de producción. La de pruebas
// se compila con:
//
//   flutter build apk --dart-define=ENTORNO=staging \
//     --dart-define=SUPABASE_URL=https://<ref-de-staging>.supabase.co \
//     --dart-define=SUPABASE_ANON_KEY=sb_publishable_…
//
// En staging la URL y la clave PUBLICABLE (anónima) de Supabase no están en el
// repositorio, así que se pasan al compilar y son OBLIGATORIAS: si faltan, o si
// apuntan al proyecto de producción, o si la clave es de servicio, la app no
// arranca (ver comprobarConfiguracionEntorno). En producción esas dos
// variables se IGNORAN. Ver docs/apps-staging.md.
//
// Cualquier valor de ENTORNO que no sea exactamente «staging» es producción.
const String kEntorno = String.fromEnvironment('ENTORNO', defaultValue: 'produccion');
const bool kEsStaging = kEntorno == 'staging';

// Mismo proyecto Supabase que usa el panel web de TyreControl (RLS
// compartida: un tecnico con acceso_apk=true en tc_usuarios ve
// exactamente lo que sus politicas RLS le permiten, igual que en la web).
const String kSupabaseUrlProduccion = 'https://qhbtpebfkckzmtdcutvv.supabase.co';
const String kSupabaseAnonKeyProduccion = 'sb_publishable_byCj39mPoGMOKWkjkYZxwA_HfX7PMek';

const String kSupabaseUrl =
    kEsStaging ? String.fromEnvironment('SUPABASE_URL') : kSupabaseUrlProduccion;
const String kSupabaseAnonKey =
    kEsStaging ? String.fromEnvironment('SUPABASE_ANON_KEY') : kSupabaseAnonKeyProduccion;

// Backend Node (server/) — solo se usa para el reconocimiento de
// matricula por foto (requiere la clave de OpenAI, que debe quedarse
// en servidor). El resto de la app habla directo con Supabase.
const String kBackendUrlProduccion = 'https://sea-tarragona.onrender.com';
const String kBackendUrlStaging = 'https://mobilink-staging.onrender.com';
const String kBackendUrl = kEsStaging ? kBackendUrlStaging : kBackendUrlProduccion;

/// Para la compilación de staging: se niega a arrancar con una configuración
/// de Supabase que falte o que pueda tocar producción. Devuelve null si todo
/// está bien, o el motivo. En producción siempre es null.
String? problemaConfiguracionEntorno({
  bool esStaging = kEsStaging,
  String url = kSupabaseUrl,
  String clave = kSupabaseAnonKey,
}) {
  if (!esStaging) return null;
  if (url.isEmpty || clave.isEmpty) {
    return 'Compilación de STAGING sin --dart-define=SUPABASE_URL y '
        '--dart-define=SUPABASE_ANON_KEY (ver docs/apps-staging.md).';
  }
  if (url == kSupabaseUrlProduccion || clave == kSupabaseAnonKeyProduccion) {
    return 'La compilación de STAGING apunta al Supabase de PRODUCCIÓN.';
  }
  if (!url.startsWith('https://')) {
    return 'SUPABASE_URL de staging tiene que empezar por https://.';
  }
  // La clave de servicio salta la RLS: nunca dentro de una app.
  if (clave.startsWith('sb_secret_') || _rolJwt(clave) == 'service_role') {
    return 'SUPABASE_ANON_KEY parece una clave de SERVICIO: usa la publicable.';
  }
  return null;
}

/// El «role» de una clave antigua en formato JWT, o null si no lo es.
String? _rolJwt(String clave) {
  final partes = clave.split('.');
  if (partes.length != 3) return null;
  try {
    final datos = jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(partes[1]))));
    return datos is Map ? datos['role'] as String? : null;
  } catch (_) {
    return null;
  }
}

// PROVISIONAL, para probar desde el PC: además de la cámara, deja elegir la
// foto de un archivo (galería o explorador). Poner a false antes de cerrar
// la versión para los técnicos: en la tablet la foto se hace en el momento.
const bool kFotosDesdeArchivo = false;
