// La configuración por entorno (lib/config.dart). `flutter test` sin defines
// comprueba que la app es la de PRODUCCIÓN; con
// `flutter test --dart-define=ENTORNO=staging \
//   --dart-define=SUPABASE_ANON_KEY=sb_publishable_… test/config_entorno_test.dart`
// se comprueba la de staging.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:tyrecontrol_app/config.dart';

const _definido = bool.hasEnvironment('ENTORNO');

String _jwt(Map<String, dynamic> datos) =>
    'e30.${base64Url.encode(utf8.encode(jsonEncode(datos))).replaceAll('=', '')}.firma';

// Configuraciones buenas de cada entorno, para cambiar una sola pieza por test.
String? _staging({
  String backendUrl = kBackendUrlStaging,
  String supabaseUrl = kSupabaseUrlStaging,
  String clave = 'sb_publishable_prueba_staging',
}) =>
    problemaConfiguracionEntorno(
      esStaging: true,
      backendUrl: backendUrl,
      supabaseUrl: supabaseUrl,
      clave: clave,
    );

String? _produccion({
  String backendUrl = kBackendUrlProduccion,
  String supabaseUrl = kSupabaseUrlProduccion,
  String clave = kSupabaseAnonKeyProduccion,
}) =>
    problemaConfiguracionEntorno(
      esStaging: false,
      backendUrl: backendUrl,
      supabaseUrl: supabaseUrl,
      clave: clave,
    );

void main() {
  test('sin --dart-define, la configuración es la de producción, la de siempre', () {
    expect(kEntorno, 'produccion');
    expect(kEsStaging, isFalse);
    expect(kBackendUrl, 'https://sea-tarragona.onrender.com');
    expect(kSupabaseUrl, 'https://qhbtpebfkckzmtdcutvv.supabase.co');
    expect(kSupabaseAnonKey, 'sb_publishable_byCj39mPoGMOKWkjkYZxwA_HfX7PMek');
    expect(problemaConfiguracionEntorno(), isNull);
  }, skip: _definido ? 'compilado con ENTORNO definido' : false);

  test('con ENTORNO=staging, servidor y Supabase de staging, clave del define', () {
    expect(kEsStaging, isTrue);
    expect(kBackendUrl, 'https://mobilink-staging.onrender.com');
    expect(kSupabaseUrl, 'https://roninkyaqspavnggmdfm.supabase.co');
    expect(kSupabaseAnonKey, const String.fromEnvironment('SUPABASE_ANON_KEY'));
  }, skip: kEsStaging ? false : 'solo con --dart-define=ENTORNO=staging');

  group('problemaConfiguracionEntorno: la app no arranca si mezcla entornos', () {
    test('cada entorno bien configurado arranca', () {
      expect(_produccion(), isNull);
      expect(_staging(), isNull);
      expect(_staging(clave: _jwt({'role': 'anon', 'ref': kSupabaseRefStaging})), isNull);
    });

    group('STAGING', () {
      test('sin clave NO arranca', () {
        expect(_staging(clave: ''), contains('SUPABASE_ANON_KEY'));
      });

      test('con el servidor de producción NO arranca', () {
        expect(_staging(backendUrl: 'https://sea-tarragona.onrender.com'), contains('STAGING'));
      });

      test('con el Supabase de producción NO arranca', () {
        expect(_staging(supabaseUrl: 'https://qhbtpebfkckzmtdcutvv.supabase.co'), contains('STAGING'));
        expect(_staging(supabaseUrl: 'https://otro.supabase.co'), isNotNull);
      });

      test('con la clave de producción NO arranca', () {
        expect(_staging(clave: kSupabaseAnonKeyProduccion), contains('PRODUCCIÓN'));
        expect(_staging(clave: _jwt({'role': 'anon', 'ref': kSupabaseRefProduccion})), contains('PRODUCCIÓN'));
      });
    });

    group('PRODUCCIÓN', () {
      test('con el servidor de staging NO arranca', () {
        expect(_produccion(backendUrl: 'https://mobilink-staging.onrender.com'), contains('STAGING'));
      });

      test('con el Supabase de staging NO arranca', () {
        expect(_produccion(supabaseUrl: 'https://roninkyaqspavnggmdfm.supabase.co'), contains('STAGING'));
      });

      test('con una clave de staging NO arranca', () {
        expect(_produccion(clave: _jwt({'role': 'anon', 'ref': kSupabaseRefStaging})), contains('STAGING'));
      });
    });

    test('una clave de SERVICIO no arranca en ningún entorno', () {
      for (final clave in ['sb_secret_xxx', _jwt({'role': 'service_role'})]) {
        expect(_staging(clave: clave), contains('SERVICIO'));
        expect(_produccion(clave: clave), contains('SERVICIO'));
      }
    });

    test('sin https NO arranca', () {
      expect(_staging(supabaseUrl: 'http://roninkyaqspavnggmdfm.supabase.co'), isNotNull);
      expect(_produccion(backendUrl: 'http://sea-tarragona.onrender.com'), isNotNull);
    });
  });
}
