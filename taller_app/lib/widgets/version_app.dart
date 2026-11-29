import 'package:flutter/material.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../theme.dart';

/// La versión instalada («v1.0.6 (296)»), leída de la propia app.
///
/// Sale de lo que trae el paquete instalado, no de una constante escrita a
/// mano: así coincide siempre con lo que hay en la tablet, también en iOS,
/// donde la compila Codemagic con el número que pone la CI.
class VersionApp extends StatelessWidget {
  final double tamano;
  const VersionApp({super.key, this.tamano = 11});

  static Future<String>? _cache;

  static Future<String> _leer() => _cache ??= PackageInfo.fromPlatform()
      .then((i) => 'v${i.version} (${i.buildNumber})')
      .catchError((_) => '');

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<String>(
      future: _leer(),
      builder: (_, s) => Text(
        s.data ?? '',
        style: TextStyle(fontSize: tamano, color: AppColors.textMuted),
      ),
    );
  }
}
