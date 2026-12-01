import 'package:flutter/material.dart';

import '../services/impresion_service.dart';
import '../theme/app_theme.dart';

/// «🖨 Imprimir en la base»: elige el PC (si hay más de uno) y manda el
/// trabajo. Enseña el resultado con un aviso abajo.
/// [enviar] recibe el id de la impresora elegida.
Future<void> imprimirEnLaBase(
  BuildContext context,
  Future<EnvioImpresion> Function(String impresoraId) enviar,
) async {
  final messenger = ScaffoldMessenger.of(context);
  void avisar(String t, {bool error = false}) => messenger.showSnackBar(SnackBar(
        content: Text(t),
        backgroundColor: error ? AppColors.danger : null,
        duration: const Duration(seconds: 5),
      ));
  try {
    final lista = await ImpresionService.impresoras();
    if (lista.isEmpty) {
      avisar('No hay ningún PC de impresión. En el PC de la base abre TyreControl → «Puesto de impresión» y dalo de alta.',
          error: true);
      return;
    }
    var elegida = ImpresionService.elegidaSinPreguntar(lista);
    if (elegida == null) {
      if (!context.mounted) return;
      elegida = await showModalBottomSheet<ImpresoraBase>(
        context: context,
        builder: (ctx) => SafeArea(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const ListTile(title: Text('¿En qué PC lo imprimo?', style: TextStyle(fontWeight: FontWeight.w700))),
            for (final i in lista)
              ListTile(
                leading: const Icon(Icons.print),
                title: Text(i.nombre),
                subtitle: Text(i.enLinea ? 'Abierto ahora' : 'Cerrado: saldrá al abrirlo'),
                onTap: () => Navigator.pop(ctx, i),
              ),
          ]),
        ),
      );
      if (elegida == null) return;
    }
    final r = await enviar(elegida.id);
    avisar(r.aviso);
  } catch (e) {
    avisar('No se ha podido enviar: ${e.toString().replaceFirst('Exception: ', '')}', error: true);
  }
}
