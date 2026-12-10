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
  }, skip: _definido ? 'compilado con ENTORNO definido' : false);

  test('con ENTORNO=staging, el servidor es el de staging', () {
    expect(kEsStaging, isTrue);
    expect(kBackendUrl, 'https://mobilink-staging.onrender.com');
  }, skip: kEsStaging ? false : 'solo con --dart-define=ENTORNO=staging');
}
