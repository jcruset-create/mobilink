import 'package:flutter_test/flutter_test.dart';
import 'package:taller_app/avisos.dart';
import 'package:taller_app/models/job.dart';

Job job(int id, String status, List<String> nombres) => Job.fromJson({
      'id': id,
      'area': 'camion',
      'plate': '9328KBN',
      'status': status,
      'assignedNames': nombres,
    });

void main() {
  group('trabajosNuevos', () {
    test('solo los activos míos que no se han avisado', () {
      final jobs = [
        job(1, 'activo', ['Iván', 'Alejandro']),
        job(2, 'activo', ['José']),
        job(3, 'validacion', ['Iván']),
      ];
      expect(trabajosNuevos({}, jobs, 'ivan').map((j) => j.id), [1]);
      expect(trabajosNuevos({'1|Iván+Alejandro'}, jobs, 'Iván'), isEmpty);
    });
    test('si cambia el equipo, vuelve a avisar', () {
      final j = job(1, 'activo', ['Iván', 'José']);
      expect(trabajosNuevos({'1|Iván'}, [j], 'Iván').length, 1);
      expect(claveDeTrabajo(j), '1|Iván+José');
    });
  });

  test('papel y compañeros', () {
    final j = job(1, 'activo', ['José', 'Iván']);
    expect(papelEnTrabajo(j, 'José'), 'Responsable');
    expect(papelEnTrabajo(j, 'ivan'), 'Apoyo');
    expect(companeros(j, 'José'), ['Iván']);
  });

  test('mensajesPorAvisar: sin leer, urgentes primero, sin repetir', () {
    final m = [
      MensajeApp.fromJson({'id': 1, 'texto': 'a', 'createdAtMs': 10}),
      MensajeApp.fromJson({'id': 2, 'texto': 'b', 'urgente': true, 'createdAtMs': 20}),
      MensajeApp.fromJson({'id': 3, 'texto': 'c', 'createdAtMs': 5, 'leidoAtMs': 6}),
      MensajeApp.fromJson({'id': 4, 'texto': 'd', 'createdAtMs': 1}),
    ];
    expect(mensajesPorAvisar(m, {}).map((x) => x.id), [2, 4, 1]);
    expect(mensajesPorAvisar(m, {2, 4}).map((x) => x.id), [1]);
  });
}
