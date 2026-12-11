import 'package:flutter_test/flutter_test.dart';
import 'package:tyrecontrol_app/models/tipo_llanta.dart';

/// La llanta se lee IGUAL donde se elige y donde se consulta, y con las mismas
/// reglas que el panel (utils/llanta.ts): si no, el técnico no podría
/// comprobar en la ficha que eligió bien.
void main() {
  group('nombreTipoLlanta (lo que hay en producción)', () {
    test('la «X» mayúscula y el «acero» viejo se leen bien', () {
      expect(
        nombreTipoLlanta({'material': 'acero', 'medida': '11.75X22.5', 'centrado': 'centrada', 'tapacubo': false, 'agujeros': 8}),
        'Hierro · sin tapacubo · 11.75x22.5 · centrada · 8 aguj.',
      );
    });

    test('aluminio no tiene tapacubo, y el offset solo cuenta en 11.75', () {
      expect(
        nombreTipoLlanta({'material': 'aluminio', 'medida': '8.25x22.5', 'tapacubo': true, 'centrado': 'centrada', 'agujeros': 10}),
        'Aluminio · 8.25x22.5 · 10 aguj.',
      );
    });

    test('lo que no tiene dato no se escribe', () {
      final texto = nombreTipoLlanta({'material': 'hierro', 'medida': '9.00x22.5', 'agujeros': null});
      expect(texto, 'Hierro · sin tapacubo · 9.00x22.5');
      expect(texto.contains('null'), isFalse);
    });

    test('un catálogo vacío no deja la pantalla en blanco', () {
      expect(nombreTipoLlanta({}), '—');
    });
  });

  group('PasosLlanta', () {
    test('11.75 sin offset: falta centrada o desplazada', () {
      final p = PasosLlanta.de({'material': 'hierro', 'medida': '11.75x22.5', 'tapacubo': false, 'agujeros': 10});
      expect(p.falta, ['centrada o desplazada']);
    });

    test('vacía: falta lo que se pregunta de entrada', () {
      expect(PasosLlanta.vacios.falta, ['hierro o aluminio', 'la medida', 'los agujeros']);
    });

    test('pasar de hierro a aluminio quita el tapacubo; de 11.75 a 9.00, el offset', () {
      const h = PasosLlanta(material: 'hierro', tapacubo: true, medida: '11.75x22.5', centrado: 'desplazada', agujeros: 10);
      expect(h.con(material: 'aluminio').tapacubo, isNull);
      expect(h.con(medida: '9.00x22.5').centrado, isNull);
      expect(h.completa, isTrue);
    });

    test('encuentra la fila exacta aunque la medida esté escrita distinto', () {
      final lista = [
        {'id': 'a', 'material': 'hierro', 'medida': '11.75x22.5', 'tapacubo': false, 'centrado': 'desplazada', 'agujeros': 10},
        {'id': 'b', 'material': 'hierro', 'medida': '11.75X22.5', 'tapacubo': false, 'centrado': 'centrada', 'agujeros': 10},
      ];
      const p = PasosLlanta(material: 'hierro', tapacubo: false, medida: '11.75x22.5', centrado: 'centrada', agujeros: 10);
      expect(buscarCombinacionLlanta(lista, p)?['id'], 'b');
      expect(buscarCombinacionLlanta(lista, p.con(tapacubo: true)), isNull);
    });
  });

  group('FaltaFicha', () {
    test('sin medidas por eje: mira el vehículo', () {
      final f = FaltaFicha.de({'medidas_por_eje': false, 'tipo_llanta_id': 'x', 'sensor_presion': null}, const []);
      expect(f.llanta, isFalse);
      expect(f.sensor, isTrue);
      expect(f.algo, isTrue);
    });

    test('completo: no pregunta nada', () {
      expect(FaltaFicha.de({'tipo_llanta_id': 'x', 'sensor_presion': false}, const []).algo, isFalse);
    });

    test('por ejes: solo los ejes que no lo tienen', () {
      final f = FaltaFicha.de({'medidas_por_eje': true}, [
        {'eje': 2, 'tipo_llanta_id': null, 'sensor_presion': true},
        {'eje': 1, 'tipo_llanta_id': 'x', 'sensor_presion': null},
        {'eje': 3, 'tipo_llanta_id': null, 'sensor_presion': null},
      ]);
      expect(f.ejesSinLlanta, [2, 3]);
      expect(f.ejesSinSensor, [1, 3]);
    });

    test('por ejes sin filas de ejes: no se pregunta', () {
      expect(FaltaFicha.de({'medidas_por_eje': true}, const []).algo, isFalse);
    });
  });

  group('FichaCompletada', () {
    test('lo que se manda a la base', () {
      final c = FichaCompletada()
        ..llanta = const PasosLlanta(material: 'aluminio', medida: '9.00x22.5', agujeros: 10)
        ..sensor = false;
      expect(c.toRpc(), {
        'p_llanta': {'material': 'aluminio', 'medida': '9.00x22.5', 'tapacubo': false, 'centrado': null, 'agujeros': 10},
        'p_sensor': false,
        'p_ejes': null,
      });
    });

    test('eje a eje', () {
      final c = FichaCompletada();
      c.sensorPorEje[2] = true;
      expect(c.vacia, isFalse);
      expect(c.toRpc()['p_ejes'], [
        {'eje': 2, 'llanta': null, 'sensor_presion': true},
      ]);
    });

    test('todo «No lo sé ahora»: vacía, no se manda nada', () {
      expect(FichaCompletada().vacia, isTrue);
    });
  });
}
