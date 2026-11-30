import 'package:flutter_test/flutter_test.dart';
import 'package:tyrecontrol_app/services/impresion_service.dart';

void main() {
  const a = ImpresoraBase(id: 'a', nombre: 'PC Taller', enLinea: true);
  const b = ImpresoraBase(id: 'b', nombre: 'PC Oficina', enLinea: false);

  test('con un solo PC no se pregunta; con varios, sí', () {
    expect(ImpresionService.elegidaSinPreguntar([a])?.id, 'a');
    expect(ImpresionService.elegidaSinPreguntar([a, b]), isNull);
    expect(ImpresionService.elegidaSinPreguntar([]), isNull);
  });

  test('el aviso dice si el PC está abierto o el informe espera', () {
    expect(const EnvioImpresion('PC Taller', true).aviso, contains('unos segundos'));
    expect(const EnvioImpresion('PC Taller', false).aviso, contains('en cuanto se abra'));
  });

  test('la fecha va como AAAA-MM-DD', () {
    expect(ImpresionService.fechaIso(DateTime(2026, 3, 5, 23, 59)), '2026-03-05');
  });
}
