// La configuración por entorno (lib/config.dart). `flutter test` sin defines
// comprueba que la app es la de PRODUCCIÓN; con
// `flutter test --dart-define=ENTORNO=staging --dart-define=SUPABASE_URL=… \
//   --dart-define=SUPABASE_ANON_KEY=… test/config_entorno_test.dart`
// se comprueba la de staging.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:tyrecontrol_app/config.dart';

const _definido = bool.hasEnvironment('ENTORNO');

String _jwt(Map<String, dynamic> datos) =>
    'e30.${base64Url.encode(utf8.encode(jsonEncode(datos))).replaceAll('=', '')}.firma';

void main() {
  test('sin --dart-define, la configuración es la de producción, la de siempre', () {
    expect(kEntorno, 'produccion');
    expect(kEsStaging, isFalse);
    expect(kBackendUrl, 'https://sea-tarragona.onrender.com');
    expect(kSupabaseUrl, 'https://qhbtpebfkckzmtdcutvv.supabase.co');
    expect(kSupabaseAnonKey, 'sb_publishable_byCj39mPoGMOKWkjkYZxwA_HfX7PMek');
    expect(problemaConfiguracionEntorno(), isNull);
  }, skip: _definido ? 'compilado con ENTORNO definido' : false);

  test('con ENTORNO=staging, servidor de staging y Supabase del define', () {
    expect(kEsStaging, isTrue);
    expect(kBackendUrl, 'https://mobilink-staging.onrender.com');
    expect(kSupabaseUrl, const String.fromEnvironment('SUPABASE_URL'));
    expect(kSupabaseAnonKey, const String.fromEnvironment('SUPABASE_ANON_KEY'));
  }, skip: kEsStaging ? false : 'solo con --dart-define=ENTORNO=staging');

  group('problemaConfiguracionEntorno', () {
    const urlOk = 'https://abcdefghijklmnop.supabase.co';
    const claveOk = 'sb_publishable_prueba';

    test('en producción nunca hay problema', () {
      expect(problemaConfiguracionEntorno(esStaging: false, url: '', clave: ''), isNull);
    });

    test('staging bien configurado', () {
      expect(problemaConfiguracionEntorno(esStaging: true, url: urlOk, clave: claveOk), isNull);
    });

    test('staging sin URL o sin clave no arranca', () {
      expect(problemaConfiguracionEntorno(esStaging: true, url: '', clave: claveOk), isNotNull);
      expect(problemaConfiguracionEntorno(esStaging: true, url: urlOk, clave: ''), isNotNull);
    });

    test('staging apuntando al Supabase de producción no arranca', () {
      expect(
        problemaConfiguracionEntorno(esStaging: true, url: kSupabaseUrlProduccion, clave: claveOk),
        contains('PRODUCCIÓN'),
      );
      expect(
        problemaConfiguracionEntorno(esStaging: true, url: urlOk, clave: kSupabaseAnonKeyProduccion),
        contains('PRODUCCIÓN'),
      );
    });

    test('una clave de servicio no se acepta', () {
      expect(
        problemaConfiguracionEntorno(esStaging: true, url: urlOk, clave: 'sb_secret_xxx'),
        contains('SERVICIO'),
      );
      expect(
        problemaConfiguracionEntorno(esStaging: true, url: urlOk, clave: _jwt({'role': 'service_role'})),
        contains('SERVICIO'),
      );
      expect(
        problemaConfiguracionEntorno(esStaging: true, url: urlOk, clave: _jwt({'role': 'anon'})),
        isNull,
      );
    });

    test('la URL tiene que ser https', () {
      expect(
        problemaConfiguracionEntorno(esStaging: true, url: 'http://abc.supabase.co', clave: claveOk),
        isNotNull,
      );
    });
  });
}
