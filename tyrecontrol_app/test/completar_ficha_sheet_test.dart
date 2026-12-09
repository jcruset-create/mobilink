import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tyrecontrol_app/models/tipo_llanta.dart';
import 'package:tyrecontrol_app/widgets/completar_ficha_sheet.dart';

/// La hoja «Antes de cerrar» de la revisión: solo pregunta lo que falta y
/// nunca obliga a contestar.
void main() {
  /// Abre la hoja; lo que devuelva queda en [res] al cerrarse.
  Future<void> abrir(WidgetTester tester, FaltaFicha falta, List<Object?> res) async {
    await tester.pumpWidget(MaterialApp(
      home: Builder(builder: (ctx) => Scaffold(
        body: Center(child: TextButton(
          onPressed: () async {
            res.add(await preguntarFichaAlCerrar(ctx, falta: falta, llantas: const []));
          },
          child: const Text('abrir'),
        )),
      )),
    ));
    await tester.tap(find.text('abrir'));
    await tester.pumpAndSettle();
  }

  testWidgets('solo falta el sensor: un paso, y se guarda lo elegido', (tester) async {
    final res = <Object?>[];
    await abrir(tester, const FaltaFicha(porEje: false, faltaSensor: true), res);
    expect(find.text('Antes de cerrar: el sensor'), findsOneWidget);
    expect(find.text('Antes de cerrar: la llanta'), findsNothing);
    await tester.tap(find.text('Sí'));
    await tester.pumpAndSettle();
    expect(find.text('Sensor de presión: Sí'), findsOneWidget);
    await tester.tap(find.text('Guardar y cerrar'));
    await tester.pumpAndSettle();
    final r = res.single as FichaCompletada?;
    expect(r?.sensor, isTrue);
    expect(r?.llanta, isNull);
  });

  testWidgets('«Ahora no» cierra sin nada que guardar', (tester) async {
    final res = <Object?>[];
    await abrir(tester, const FaltaFicha(porEje: false, faltaLlanta: true, faltaSensor: true), res);
    expect(find.text('Antes de cerrar: la llanta'), findsOneWidget);
    await tester.tap(find.text('Ahora no'));
    await tester.pumpAndSettle();
    final r = res.single as FichaCompletada?;
    expect(r == null || r.vacia, isTrue);
  });
}
