import 'package:flutter/material.dart';

import '../models/tipo_llanta.dart';
import '../theme/app_theme.dart';
import 'selector_llanta.dart';

/// «Antes de cerrar»: la llanta y el sensor de presión que le faltan a la
/// ficha del vehículo, al terminar la revisión en la tablet.
///
/// Solo pregunta lo que falta y nunca bloquea el cierre: «No lo sé ahora» (o
/// cerrar la hoja) deja la revisión cerrarse igual, y se vuelve a preguntar
/// en la siguiente. Devuelve lo contestado; null o vacío = nada que guardar.
Future<FichaCompletada?> preguntarFichaAlCerrar(
  BuildContext context, {
  required FaltaFicha falta,
  required List<Map<String, dynamic>> llantas,
}) {
  return showModalBottomSheet<FichaCompletada>(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.surface,
    builder: (_) => _CompletarFicha(falta: falta, llantas: llantas),
  );
}

class _CompletarFicha extends StatefulWidget {
  final FaltaFicha falta;
  final List<Map<String, dynamic>> llantas;
  const _CompletarFicha({required this.falta, required this.llantas});

  @override
  State<_CompletarFicha> createState() => _CompletarFichaState();
}

class _CompletarFichaState extends State<_CompletarFicha> {
  final _r = FichaCompletada();
  late bool _enLlanta = widget.falta.llanta;
  /// Con medidas por eje: lo mismo para todos los ejes que no lo tienen.
  bool _igualLlanta = true;
  bool _igualSensor = true;

  FaltaFicha get f => widget.falta;
  int get _pasos => (f.llanta ? 1 : 0) + (f.sensor ? 1 : 0);
  int get _pasoActual => _enLlanta || !f.llanta ? 1 : 2;

  void _cerrar() => Navigator.of(context).pop(_r);

  void _siguiente() {
    if (_enLlanta && f.sensor) {
      setState(() => _enLlanta = false);
    } else {
      _cerrar();
    }
  }

  @override
  Widget build(BuildContext context) {
    final ultimo = !_enLlanta || !f.sensor;
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.9),
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 18, 20, 20),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(_enLlanta ? 'Antes de cerrar: la llanta' : 'Antes de cerrar: el sensor',
                  style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
              const SizedBox(height: 2),
              Text(
                [
                  _enLlanta
                      ? 'Este vehículo no la tiene en su ficha.'
                      : '¿Las ruedas llevan sensor de presión (TPMS) en la válvula?',
                  if (_pasos > 1) 'Paso $_pasoActual de $_pasos.',
                ].join(' '),
                style: const TextStyle(color: AppColors.textSecondary),
              ),
              const SizedBox(height: 14),
              if (_enLlanta) ..._llanta() else ..._sensor(),
              if (ultimo && !_r.vacia) ...[
                const SizedBox(height: 14),
                _Resumen(r: _r),
              ],
              const SizedBox(height: 18),
              Row(children: [
                Expanded(
                  child: SizedBox(
                    height: 52,
                    child: OutlinedButton(
                      onPressed: !_enLlanta && f.llanta ? () => setState(() => _enLlanta = true) : _cerrar,
                      child: Text(!_enLlanta && f.llanta ? 'Atrás' : 'Ahora no'),
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: SizedBox(
                    height: 52,
                    child: FilledButton(
                      onPressed: _siguiente,
                      child: Text(ultimo ? 'Guardar y cerrar' : 'Siguiente',
                          style: const TextStyle(fontWeight: FontWeight.w700)),
                    ),
                  ),
                ),
              ]),
            ]),
          ),
        ),
      ),
    );
  }

  List<Widget> _llanta() {
    if (!f.porEje) {
      return [
        SelectorLlanta(
          valorId: null,
          llantas: widget.llantas,
          noLoSe: _r.llanta == null,
          onPasos: (p) => setState(() => _r.llanta = p),
        ),
      ];
    }
    return [
      _Igual(
        texto: 'Igual en todos los ejes (${f.ejesSinLlanta.map((e) => 'eje $e').join(', ')})',
        valor: _igualLlanta,
        onCambio: (v) => setState(() { _igualLlanta = v; _r.llanta = null; _r.llantaPorEje.clear(); }),
      ),
      if (_igualLlanta)
        SelectorLlanta(
          key: const ValueKey('llanta-todos'),
          valorId: null,
          llantas: widget.llantas,
          noLoSe: _r.llanta == null,
          onPasos: (p) => setState(() => _r.llanta = p),
        )
      else
        for (final e in f.ejesSinLlanta) ...[
          Text('Eje $e', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
          const SizedBox(height: 6),
          SelectorLlanta(
            key: ValueKey('llanta-$e'),
            valorId: null,
            llantas: widget.llantas,
            noLoSe: _r.llantaPorEje[e] == null,
            onPasos: (p) => setState(() => p == null ? _r.llantaPorEje.remove(e) : _r.llantaPorEje[e] = p),
          ),
          const Divider(height: 24),
        ],
    ];
  }

  List<Widget> _sensor() {
    if (!f.porEje) {
      return [
        SelectorSensorPresion(valor: _r.sensor, onCambio: (v) => setState(() => _r.sensor = v)),
      ];
    }
    return [
      _Igual(
        texto: 'Igual en todos los ejes (${f.ejesSinSensor.map((e) => 'eje $e').join(', ')})',
        valor: _igualSensor,
        onCambio: (v) => setState(() { _igualSensor = v; _r.sensor = null; _r.sensorPorEje.clear(); }),
      ),
      if (_igualSensor)
        SelectorSensorPresion(valor: _r.sensor, onCambio: (v) => setState(() => _r.sensor = v))
      else
        for (final e in f.ejesSinSensor) ...[
          Text('Eje $e', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
          const SizedBox(height: 6),
          SelectorSensorPresion(
            valor: _r.sensorPorEje[e],
            onCambio: (v) => setState(() => v == null ? _r.sensorPorEje.remove(e) : _r.sensorPorEje[e] = v),
          ),
          const SizedBox(height: 12),
        ],
    ];
  }
}

class _Igual extends StatelessWidget {
  final String texto;
  final bool valor;
  final ValueChanged<bool> onCambio;
  const _Igual({required this.texto, required this.valor, required this.onCambio});

  @override
  Widget build(BuildContext context) => CheckboxListTile(
        contentPadding: EdgeInsets.zero,
        controlAffinity: ListTileControlAffinity.leading,
        title: Text(texto),
        value: valor,
        onChanged: (v) => onCambio(v ?? true),
      );
}

/// Lo que se va a guardar en la ficha, antes de cerrar.
class _Resumen extends StatelessWidget {
  final FichaCompletada r;
  const _Resumen({required this.r});

  @override
  Widget build(BuildContext context) {
    String sn(bool v) => v ? 'Sí' : 'No';
    final lineas = <String>[
      if (r.llanta != null) 'Llanta: ${r.llanta!.etiqueta()}',
      for (final e in r.llantaPorEje.entries) 'Llanta eje ${e.key}: ${e.value.etiqueta()}',
      if (r.sensor != null) 'Sensor de presión: ${sn(r.sensor!)}',
      for (final e in r.sensorPorEje.entries) 'Sensor eje ${e.key}: ${sn(e.value)}',
    ];
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.surfaceVariant,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.cardBorder),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const Text('Se guardará en la ficha:', style: TextStyle(color: AppColors.textSecondary, fontSize: 12)),
        const SizedBox(height: 4),
        for (final l in lineas) Text(l, style: const TextStyle(fontWeight: FontWeight.w600)),
      ]),
    );
  }
}
