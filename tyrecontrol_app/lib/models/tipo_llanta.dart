/// La llanta del vehículo, por pasos, igual que en el panel
/// (`src/modules/tyrecontrol/utils/llanta.ts`): tipo (hierro / aluminio) →
/// tapacubo (solo hierro) → medida → centrada o desplazada (solo la
/// 11.75x22.5) → agujeros. Si se cambia una regla aquí, se cambia allí.
///
/// Cada combinación es una fila de `tc_tipos_llanta`; el vehículo guarda su
/// id. La fila la busca o la crea la base (`tc_llanta_por_pasos`).
///
/// Vive aquí, y no dentro de una pantalla, porque la usan la ficha —que la
/// enseña— y las dos altas —que la piden—: la llanta que el técnico elige se
/// tiene que llamar igual que la que luego lee en la ficha del mismo camión.
library;

const materialesLlanta = ['hierro', 'aluminio'];
const medidasLlanta = ['8.25x22.5', '9.00x22.5', '11.75x22.5'];
const agujerosLlanta = [10, 8, 6, 5, 4];

/// La única medida en la que se pregunta centrada o desplazada.
const medidaConOffset = '11.75x22.5';

/// «11.75X22.5», «11,75 x 22.5» → «11.75x22.5».
String? normalizarMedidaLlanta(String? m) {
  if (m == null) return null;
  final s = m.toLowerCase().replaceAll(RegExp(r'\s+'), '').replaceAll(',', '.');
  return s.isEmpty ? null : s;
}

String? normalizarMaterial(String? m) {
  final s = (m ?? '').trim().toLowerCase();
  if (s == 'hierro' || s == 'acero') return 'hierro';
  if (s == 'aluminio') return 'aluminio';
  return null;
}

class PasosLlanta {
  final String? material;
  final bool? tapacubo;
  final String? medida;
  final String? centrado;
  final int? agujeros;

  const PasosLlanta({this.material, this.tapacubo, this.medida, this.centrado, this.agujeros});

  static const vacios = PasosLlanta();

  bool get pideTapacubo => material == 'hierro';
  bool get pideCentrado => normalizarMedidaLlanta(medida) == medidaConOffset;

  /// Los pasos de una llanta del catálogo (null en lo que no se sepa).
  factory PasosLlanta.de(Map<String, dynamic>? l) {
    if (l == null) return vacios;
    final material = normalizarMaterial(l['material'] as String?);
    final medida = normalizarMedidaLlanta(l['medida'] as String?);
    final centrado = l['centrado'] as String?;
    return PasosLlanta(
      material: material,
      // En hierro, «sin tapacubo» es lo que dejaba el catálogo viejo por defecto: vale.
      tapacubo: material == 'hierro' ? (l['tapacubo'] == true) : null,
      medida: medida,
      centrado: medida == medidaConOffset && (centrado == 'centrada' || centrado == 'desplazada') ? centrado : null,
      agujeros: (l['agujeros'] as num?)?.toInt(),
    );
  }

  /// Cambia un paso y limpia los que dejan de tener sentido (el tapacubo si
  /// ya no es hierro, el offset si ya no es la 11.75x22.5).
  PasosLlanta con({String? material, bool? tapacubo, String? medida, String? centrado, int? agujeros}) {
    final n = PasosLlanta(
      material: material ?? this.material,
      tapacubo: tapacubo ?? this.tapacubo,
      medida: medida ?? this.medida,
      centrado: centrado ?? this.centrado,
      agujeros: agujeros ?? this.agujeros,
    );
    return PasosLlanta(
      material: n.material,
      tapacubo: n.pideTapacubo ? n.tapacubo : null,
      medida: n.medida,
      centrado: n.pideCentrado ? n.centrado : null,
      agujeros: n.agujeros,
    );
  }

  /// Lo que le falta para ser una llanta completa. Vacío = completa.
  List<String> get falta => [
        if (material == null) 'hierro o aluminio',
        if (pideTapacubo && tapacubo == null) 'con o sin tapacubo',
        if (medida == null) 'la medida',
        if (pideCentrado && centrado == null) 'centrada o desplazada',
        if (agujeros == null) 'los agujeros',
      ];

  bool get completa => falta.isEmpty;

  bool igualQue(PasosLlanta o) =>
      material == o.material && tapacubo == o.tapacubo && medida == o.medida &&
      centrado == o.centrado && agujeros == o.agujeros;

  /// «Hierro · con tapacubo · 11.75x22.5 · desplazada · 10 aguj.»
  String etiqueta([String? medidaOriginal]) {
    final m = medida ?? normalizarMedidaLlanta(medidaOriginal);
    final partes = <String>[
      if (material != null) material == 'hierro' ? 'Hierro' : 'Aluminio',
      if (material == 'hierro' && tapacubo != null) tapacubo! ? 'con tapacubo' : 'sin tapacubo',
      if (m != null) m,
      if (centrado != null) centrado!,
      if (agujeros != null) '$agujeros aguj.',
    ];
    return partes.isEmpty ? '—' : partes.join(' · ');
  }
}

/// El nombre de una llanta del catálogo, el mismo que en el panel.
String nombreTipoLlanta(Map<String, dynamic> l) =>
    PasosLlanta.de(l).etiqueta(l['medida'] as String?);

/// La fila del catálogo que es exactamente esta combinación (o null).
Map<String, dynamic>? buscarCombinacionLlanta(List<Map<String, dynamic>> lista, PasosLlanta p) {
  for (final l in lista) {
    if (PasosLlanta.de(l).igualQue(p)) return l;
  }
  return null;
}

extension PasosLlantaJson on PasosLlanta {
  /// Tal cual la espera `tc_revision_completar_ficha`.
  Map<String, dynamic> toJson() => {
        'material': material,
        'medida': medida,
        'tapacubo': tapacubo ?? false,
        'centrado': centrado,
        'agujeros': agujeros,
      };
}

/// Lo que le falta a la ficha del vehículo de la llanta y el sensor de
/// presión, para preguntarlo al cerrar la revisión en la tablet.
class FaltaFicha {
  final bool porEje;
  /// Sin medidas por eje: el vehículo entero.
  final bool faltaLlanta;
  final bool faltaSensor;
  /// Con medidas por eje: qué ejes no la tienen.
  final List<int> ejesSinLlanta;
  final List<int> ejesSinSensor;

  const FaltaFicha({
    required this.porEje,
    this.faltaLlanta = false,
    this.faltaSensor = false,
    this.ejesSinLlanta = const [],
    this.ejesSinSensor = const [],
  });

  bool get llanta => porEje ? ejesSinLlanta.isNotEmpty : faltaLlanta;
  bool get sensor => porEje ? ejesSinSensor.isNotEmpty : faltaSensor;
  bool get algo => llanta || sensor;

  /// [vehiculo]: la fila de tc_vehiculos. [ejes]: sus filas de
  /// tc_vehiculo_ejes. Un vehículo por ejes sin filas de ejes no se pregunta:
  /// no habría dónde guardarlo (eso se arregla en el panel).
  factory FaltaFicha.de(Map<String, dynamic> vehiculo, List<Map<String, dynamic>> ejes) {
    final porEje = vehiculo['medidas_por_eje'] == true;
    if (!porEje) {
      return FaltaFicha(
        porEje: false,
        faltaLlanta: vehiculo['tipo_llanta_id'] == null,
        faltaSensor: vehiculo['sensor_presion'] == null,
      );
    }
    int n(Map<String, dynamic> e) => (e['eje'] as num).toInt();
    return FaltaFicha(
      porEje: true,
      ejesSinLlanta: [for (final e in ejes) if (e['tipo_llanta_id'] == null) n(e)]..sort(),
      ejesSinSensor: [for (final e in ejes) if (e['sensor_presion'] == null) n(e)]..sort(),
    );
  }
}

/// Lo contestado al cerrar. Lo que queda en null es «No lo sé ahora».
class FichaCompletada {
  PasosLlanta? llanta;
  bool? sensor;
  final Map<int, PasosLlanta> llantaPorEje = {};
  final Map<int, bool> sensorPorEje = {};

  bool get vacia => llanta == null && sensor == null && llantaPorEje.isEmpty && sensorPorEje.isEmpty;

  /// Los parámetros de `tc_revision_completar_ficha` (sin el vehículo).
  Map<String, dynamic> toRpc() {
    final ejes = {...llantaPorEje.keys, ...sensorPorEje.keys}.toList()..sort();
    return {
      'p_llanta': llanta?.toJson(),
      'p_sensor': sensor,
      'p_ejes': ejes.isEmpty
          ? null
          : [
              for (final e in ejes)
                {'eje': e, 'llanta': llantaPorEje[e]?.toJson(), 'sensor_presion': sensorPorEje[e]},
            ],
    };
  }
}
