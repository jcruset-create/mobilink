// La configuración por entorno (lib/config.dart). `flutter test` sin defines
// comprueba que la app es la de PRODUCCIÓN; con
// `flutter test --dart-define=ENTORNO=staging test/config_entorno_test.dart`
// se comprueba la de staging.
import 'package:flutter_test/flutter_test.dart';
import 'package:sea_tarragona_operario/config.dart';

const _definido = bool.hasEnvironment('ENTORNO');

void main() {
  test('sin --dart-define, la configuración es la de producción, la de siempre', () {
    expect(kEntorno, 'produccion');
    expect(kEsStaging, isFalse);
    expect(kBackendUrl, 'https://sea-tarragona.onrender.com');
    expect(problemaConfiguracionEntorno(), isNull);
  }, skip: _definido ? 'compilado con ENTORNO definido' : false);

  test('con ENTORNO=staging, el servidor es el de staging', () {
    expect(kEsStaging, isTrue);
    expect(kBackendUrl, 'https://mobilink-staging.onrender.com');
    expect(problemaConfiguracionEntorno(), isNull);
  }, skip: kEsStaging ? false : 'solo con --dart-define=ENTORNO=staging');

  group('problemaConfiguracionEntorno: la app no arranca si mezcla entornos', () {
    test('cada entorno con su servidor arranca', () {
      expect(problemaConfiguracionEntorno(esStaging: false, backendUrl: kBackendUrlProduccion), isNull);
      expect(problemaConfiguracionEntorno(esStaging: true, backendUrl: kBackendUrlStaging), isNull);
    });

    test('STAGING apuntando al servidor de producción NO arranca', () {
      expect(
        problemaConfiguracionEntorno(esStaging: true, backendUrl: 'https://sea-tarragona.onrender.com'),
        contains('STAGING'),
      );
      expect(
        problemaConfiguracionEntorno(esStaging: true, backendUrl: 'https://SEA-TARRAGONA.onrender.com/api'),
        isNotNull,
      );
      // Ni a cualquier otro servidor que no sea el de staging.
      expect(problemaConfiguracionEntorno(esStaging: true, backendUrl: 'https://otro.example.com'), isNotNull);
    });

    test('PRODUCCIÓN apuntando al servidor de staging NO arranca', () {
      expect(
        problemaConfiguracionEntorno(esStaging: false, backendUrl: 'https://mobilink-staging.onrender.com'),
        contains('STAGING'),
      );
    });

    test('sin https o con una URL rota NO arranca', () {
      expect(problemaConfiguracionEntorno(esStaging: true, backendUrl: 'http://mobilink-staging.onrender.com'), isNotNull);
      expect(problemaConfiguracionEntorno(esStaging: false, backendUrl: ''), isNotNull);
    });
  });
}
