import 'package:flutter/material.dart';

import '../theme/app_theme.dart';

/// Las observaciones del trabajo («plaza 412», «remolque al fondo»…) en un
/// recuadro ámbar que se vea de lejos. Antes iban en una línea de 13 px y se
/// perdían. No pinta nada si no hay observaciones.
class ObservacionesTrabajo extends StatelessWidget {
  const ObservacionesTrabajo({super.key, required this.texto, this.tamano = 24});

  final Object? texto;

  /// Tamaño de la letra del texto: 24 dentro del trabajo, algo menos en la lista.
  final double tamano;

  @override
  Widget build(BuildContext context) {
    final t = (texto?.toString() ?? '').trim();
    if (t.isEmpty) return const SizedBox.shrink();
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: const Color(0xFF3A3214),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.warning, width: 2),
      ),
      child: Row(children: [
        Text('📌', style: TextStyle(fontSize: tamano + 4)),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text('OBSERVACIONES',
                style: TextStyle(color: Color(0xFFE0B04A), fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: 0.8)),
            Text(t,
                key: const ValueKey('observaciones-trabajo'),
                style: TextStyle(color: const Color(0xFFFFD166), fontSize: tamano, fontWeight: FontWeight.w900, height: 1.2)),
          ]),
        ),
      ]),
    );
  }
}
