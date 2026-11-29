import 'models/job.dart';
import 'nombres.dart';

/// Qué avisar al operario. Lógica pura, probada en test/avisos_test.dart.
///
/// Un trabajo se avisa una vez por combinación de trabajo y equipo: si le
/// quitan o le ponen a alguien, para él es un trabajo nuevo; si no cambia
/// nada, no vuelve a sonar.

/// La clave con la que se recuerda que ya se avisó de este trabajo.
String claveDeTrabajo(Job j) => '${j.id}|${j.assignedNames.join('+')}';

/// Los trabajos activos de este técnico que todavía no se le han avisado.
List<Job> trabajosNuevos(Set<String> vistos, List<Job> jobs, String techName) => jobs
    .where((j) => j.isActive && estaAsignado(j.assignedNames, techName))
    .where((j) => !vistos.contains(claveDeTrabajo(j)))
    .toList();

/// «Responsable» o «Apoyo».
String papelEnTrabajo(Job j, String techName) =>
    j.assignedNames.isNotEmpty && mismoNombre(j.assignedNames.first, techName) ? 'Responsable' : 'Apoyo';

/// Los compañeros, para «Apoyo: Alejandro».
List<String> companeros(Job j, String techName) =>
    j.assignedNames.where((n) => !mismoNombre(n, techName)).toList();

/// Un mensaje de la oficina, tal como lo da el servidor.
class MensajeApp {
  final int id;
  final String autor;
  final String texto;
  final bool urgente;
  final int createdAtMs;
  final int? leidoAtMs;

  const MensajeApp({
    required this.id,
    required this.autor,
    required this.texto,
    required this.urgente,
    required this.createdAtMs,
    this.leidoAtMs,
  });

  bool get leido => leidoAtMs != null;

  factory MensajeApp.fromJson(Map<String, dynamic> m) {
    int? n(Object? v) => v == null ? null : (v is num ? v.toInt() : int.tryParse('$v'));
    return MensajeApp(
      id: n(m['id']) ?? 0,
      autor: '${m['autor'] ?? 'Oficina'}',
      texto: '${m['texto'] ?? ''}',
      urgente: m['urgente'] == true,
      createdAtMs: n(m['createdAtMs']) ?? 0,
      leidoAtMs: n(m['leidoAtMs']),
    );
  }

  MensajeApp leidoAhora() => MensajeApp(
        id: id,
        autor: autor,
        texto: texto,
        urgente: urgente,
        createdAtMs: createdAtMs,
        leidoAtMs: DateTime.now().millisecondsSinceEpoch,
      );
}

/// Los mensajes por enseñar: sin leer y no enseñados ya en esta sesión,
/// los urgentes primero y, dentro, los más antiguos primero.
List<MensajeApp> mensajesPorAvisar(List<MensajeApp> mensajes, Set<int> yaEnsenados) {
  final l = mensajes.where((m) => !m.leido && !yaEnsenados.contains(m.id)).toList();
  l.sort((a, b) {
    if (a.urgente != b.urgente) return a.urgente ? -1 : 1;
    return a.createdAtMs.compareTo(b.createdAtMs);
  });
  return l;
}
