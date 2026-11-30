import 'package:flutter/material.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../theme.dart';

/// La versión instalada («v1.0.4 (174)»), leída de la propia app.
///
/// Sale de lo que trae el paquete instalado, **no de `kAppVersion`**. Esa
/// constante la reescribe la CI al publicar, y se queda atrás en cuanto un
/// build no llega a guardarla: en noviembre de 2026 el móvil llevaba la
/// 1.0.4+174 y la constante decía 1.0.3+173. Para saber de un vistazo qué hay
/// en la tablet, lo único que vale es lo que el sistema dice que hay
/// instalado. En iOS además es la única cifra fiable: la pone Codemagic.
///
/// `kAppVersion` sigue usándose para lo que sí es suyo: decirle a Central qué
/// versión se compiló.
///
/// Mismo widget que `taller_app/lib/widgets/version_app.dart`.
class VersionApp extends StatelessWidget {
  const VersionApp({super.key, this.tamano = 11, this.color});

  final double tamano;
  final Color? color;

  /// Una sola lectura por arranque: es un salto al sistema y la respuesta no
  /// cambia mientras la app vive.
  static Future<String>? _cache;

  static Future<String> _leer() => _cache ??= PackageInfo.fromPlatform()
      .then((i) => 'v${i.version} (${i.buildNumber})')
      .catchError((_) => '');

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<String>(
      future: _leer(),
      builder: (_, s) => Text(
        // Mientras llega la respuesta, cadena vacía: un hueco que aparece y
        // desaparece mueve la cabecera entera.
        s.data ?? '',
        style: TextStyle(fontSize: tamano, color: color ?? AppColors.textMuted),
      ),
    );
  }
}
