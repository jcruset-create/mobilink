import 'dart:convert';

import 'package:http/http.dart' as http;

import '../config.dart';
import 'supabase_service.dart';

/// Un PC de la base con la pantalla «Puesto de impresión» abierta.
class ImpresoraBase {
  final String id;
  final String nombre;
  final bool enLinea;
  const ImpresoraBase({required this.id, required this.nombre, required this.enLinea});

  factory ImpresoraBase.fromJson(Map<String, dynamic> j) => ImpresoraBase(
        id: j['id'] as String,
        nombre: (j['nombre'] as String?) ?? 'PC',
        enLinea: j['enLinea'] == true,
      );
}

/// Lo que contesta el servidor al mandar algo a imprimir.
class EnvioImpresion {
  final String impresora;
  final bool enLinea;
  const EnvioImpresion(this.impresora, this.enLinea);

  /// El aviso para el técnico: si el PC está apagado, el informe espera en cola.
  String get aviso => enLinea
      ? 'Enviado a «$impresora». Sale en unos segundos.'
      : 'Enviado a «$impresora». Ese PC no está abierto ahora: '
          'saldrá en cuanto se abra el Puesto de impresión.';
}

/// Imprimir el informe de una revisión (o todos los del día) en la impresora
/// de un PC de la base. La tablet no imprime: deja el trabajo en una cola del
/// servidor y el PC lo recoge (server/tyrecontrol/impresion).
class ImpresionService {
  static const _ruta = '/api/tyrecontrol/impresion';

  static Map<String, String> _cabeceras() {
    final t = TyreControlApi.currentSessionToken;
    if (t == null) throw Exception('Sesión caducada: vuelve a entrar');
    return {'Authorization': 'Bearer $t', 'Content-Type': 'application/json'};
  }

  static String _error(http.Response r) {
    try {
      final j = jsonDecode(r.body);
      if (j is Map && j['error'] is String) return j['error'] as String;
    } catch (_) {}
    return 'Error ${r.statusCode}';
  }

  static Future<List<ImpresoraBase>> impresoras() async {
    final r = await http
        .get(Uri.parse('$kBackendUrl$_ruta/impresoras'), headers: _cabeceras())
        .timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) throw Exception(_error(r));
    final lista = (jsonDecode(r.body)['impresoras'] as List?) ?? const [];
    return lista.map((e) => ImpresoraBase.fromJson(Map<String, dynamic>.from(e as Map))).toList();
  }

  /// Con un solo PC se usa sin preguntar; con varios, el técnico elige.
  static ImpresoraBase? elegidaSinPreguntar(List<ImpresoraBase> lista) =>
      lista.length == 1 ? lista.first : null;

  static Future<EnvioImpresion> _enviar(Map<String, dynamic> cuerpo) async {
    final r = await http
        .post(Uri.parse('$kBackendUrl$_ruta/trabajos'),
            headers: _cabeceras(), body: jsonEncode({...cuerpo, 'desde': 'Tablet'}))
        .timeout(const Duration(seconds: 15));
    if (r.statusCode != 200) throw Exception(_error(r));
    final j = jsonDecode(r.body) as Map;
    return EnvioImpresion((j['impresora'] as String?) ?? 'PC', j['enLinea'] == true);
  }

  static Future<EnvioImpresion> imprimirRevision(String impresoraId, String revisionId) =>
      _enviar({'impresoraId': impresoraId, 'revisionId': revisionId});

  /// Todos los informes de mis revisiones de [dia], uno detrás de otro.
  static Future<EnvioImpresion> imprimirDia(String impresoraId, DateTime dia) =>
      _enviar({'impresoraId': impresoraId, 'fecha': fechaIso(dia)});

  static String fechaIso(DateTime d) =>
      '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
}
