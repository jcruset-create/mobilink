import 'package:flutter/material.dart';

import '../models/tipo_llanta.dart';
import '../services/supabase_service.dart';
import '../theme/app_theme.dart';

/// La llanta por pasos en la tablet, igual que en el panel: hierro o aluminio
/// → (con o sin tapacubo) → medida → (centrada o desplazada) → agujeros.
/// Solo salen las preguntas que tocan.
///
/// Cuando la combinación está completa se busca su fila en el catálogo y, si
/// no existe, la crea la base. [onCambio] recibe el id (null = «No lo sé
/// ahora») y si ya está decidida: a medias no cuenta como contestada.
class SelectorLlanta extends StatefulWidget {
  final String? valorId;
  final List<Map<String, dynamic>> llantas;
  final void Function(String? id, bool decidida)? onCambio;
  /// Si se da, no se busca la fila en la base: se devuelven los pasos (null
  /// = «No lo sé ahora» o a medias). Es lo que usa la revisión, que tiene
  /// que funcionar sin red y deja que la base resuelva la fila al subir.
  final void Function(PasosLlanta? pasos)? onPasos;
  /// Una combinación nueva que acaba de crear la base, para que la pantalla
  /// la tenga en su lista y la sepa nombrar.
  final void Function(Map<String, dynamic> fila)? onCreada;
  /// «No lo sé ahora» marcado de entrada.
  final bool noLoSe;

  const SelectorLlanta({
    super.key,
    required this.valorId,
    required this.llantas,
    this.onCambio,
    this.onPasos,
    this.onCreada,
    this.noLoSe = false,
  });

  @override
  State<SelectorLlanta> createState() => _SelectorLlantaState();
}

class _SelectorLlantaState extends State<SelectorLlanta> {
  late PasosLlanta _pasos = PasosLlanta.de(
      widget.llantas.where((l) => l['id'] == widget.valorId).firstOrNull);
  late bool _noLoSe = widget.noLoSe && widget.valorId == null;
  bool _buscando = false;
  String? _error;

  Future<void> _cambiar(PasosLlanta n) async {
    setState(() { _pasos = n; _noLoSe = false; _error = null; });
    if (widget.onPasos != null) { widget.onPasos!(n.completa ? n : null); return; }
    if (!n.completa) { widget.onCambio?.call(widget.valorId, false); return; }
    final ya = buscarCombinacionLlanta(widget.llantas, n);
    if (ya != null) { widget.onCambio?.call(ya['id'] as String, true); return; }
    setState(() => _buscando = true);
    try {
      final fila = await TyreControlApi.llantaPorPasos(n);
      widget.onCreada?.call(fila);
      widget.onCambio?.call(fila['id'] as String, true);
    } catch (e) {
      if (mounted) setState(() => _error = 'No se pudo guardar la llanta: $e');
      widget.onCambio?.call(widget.valorId, false);
    } finally {
      if (mounted) setState(() => _buscando = false);
    }
  }

  Widget _fila(String titulo, List<Widget> chips, {bool sub = false}) => Padding(
        padding: EdgeInsets.only(left: sub ? 16 : 0, bottom: 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(sub ? '↳ $titulo' : titulo,
              style: const TextStyle(fontWeight: FontWeight.w700, color: AppColors.textSecondary)),
          const SizedBox(height: 6),
          Wrap(spacing: 8, runSpacing: 8, children: chips),
        ]),
      );

  Widget _chip(String texto, bool elegido, VoidCallback onTap) => ChoiceChip(
        label: Text(texto, style: const TextStyle(fontSize: 16)),
        selected: elegido,
        onSelected: (_) => onTap(),
      );

  @override
  Widget build(BuildContext context) {
    final p = _pasos;
    final falta = p.falta;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      _fila('Tipo', [
        _chip('Hierro', !_noLoSe && p.material == 'hierro', () => _cambiar(p.con(material: 'hierro'))),
        _chip('Aluminio', !_noLoSe && p.material == 'aluminio', () => _cambiar(p.con(material: 'aluminio'))),
      ]),
      if (!_noLoSe && p.pideTapacubo)
        _fila('Tapacubo', [
          _chip('Con tapacubo', p.tapacubo == true, () => _cambiar(p.con(tapacubo: true))),
          _chip('Sin tapacubo', p.tapacubo == false, () => _cambiar(p.con(tapacubo: false))),
        ], sub: true),
      _fila('Medida de la llanta', [
        for (final m in medidasLlanta) _chip(m, !_noLoSe && p.medida == m, () => _cambiar(p.con(medida: m))),
      ]),
      if (!_noLoSe && p.pideCentrado)
        _fila('Offset', [
          _chip('Centrada', p.centrado == 'centrada', () => _cambiar(p.con(centrado: 'centrada'))),
          _chip('Desplazada', p.centrado == 'desplazada', () => _cambiar(p.con(centrado: 'desplazada'))),
        ], sub: true),
      _fila('Agujeros', [
        for (final n in agujerosLlanta) _chip('$n', !_noLoSe && p.agujeros == n, () => _cambiar(p.con(agujeros: n))),
      ]),
      Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
        _chip('No lo sé ahora', _noLoSe, () {
          setState(() { _noLoSe = true; _pasos = PasosLlanta.vacios; _error = null; });
          widget.onCambio?.call(null, true);
          widget.onPasos?.call(null);
        }),
        if (_buscando)
          const Text('Guardando…', style: TextStyle(color: AppColors.textSecondary))
        else if (_error != null)
          Text(_error!, style: const TextStyle(color: AppColors.danger))
        else if (!_noLoSe && falta.isEmpty)
          Text(p.etiqueta(), style: const TextStyle(fontWeight: FontWeight.w700, color: AppColors.success))
        else if (!_noLoSe && p.material != null)
          Text('Falta: ${falta.join(', ')}', style: const TextStyle(color: AppColors.warning)),
      ]),
    ]);
  }
}

/// ¿Lleva sensor de presión? Sí / No / No lo sé ahora (null).
class SelectorSensorPresion extends StatelessWidget {
  final bool? valor;
  /// Si ya se ha contestado algo (aunque sea «No lo sé ahora»).
  final bool decidido;
  final void Function(bool? valor) onCambio;

  const SelectorSensorPresion({super.key, required this.valor, required this.onCambio, this.decidido = true});

  @override
  Widget build(BuildContext context) {
    Widget chip(String t, bool elegido, bool? v) => ChoiceChip(
          label: Text(t, style: const TextStyle(fontSize: 16)),
          selected: elegido,
          onSelected: (_) => onCambio(v),
        );
    return Wrap(spacing: 8, runSpacing: 8, children: [
      chip('Sí', valor == true, true),
      chip('No', valor == false, false),
      chip('No lo sé ahora', decidido && valor == null, null),
    ]);
  }
}
