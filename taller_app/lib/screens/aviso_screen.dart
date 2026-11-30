import 'package:flutter/material.dart';

import '../services/sonido.dart';

/// Aviso a pantalla completa: trabajo nuevo, mensaje de la oficina o mensaje
/// urgente. Suena al abrirse; el trabajo nuevo y el urgente suenan como alarma
/// en bucle hasta que se pulsa «Ver la tarea» o «Recibido». Devuelve true si
/// se pulsa el botón principal.
enum TipoAviso { trabajo, mensaje, urgente }

class AvisoScreen extends StatefulWidget {
  final TipoAviso tipo;
  final String titulo;
  final String? matricula;
  final String texto;
  final String? detalle;
  final String botonPrincipal;
  final String? botonSecundario;

  const AvisoScreen({
    super.key,
    required this.tipo,
    required this.titulo,
    required this.texto,
    required this.botonPrincipal,
    this.matricula,
    this.detalle,
    this.botonSecundario,
  });

  @override
  State<AvisoScreen> createState() => _AvisoScreenState();
}

class _AvisoScreenState extends State<AvisoScreen> {
  @override
  void initState() {
    super.initState();
    // Trabajo nuevo y urgente: alarma en bucle hasta pulsar el botón.
    if (widget.tipo == TipoAviso.mensaje) {
      Sonido.aviso();
    } else {
      Sonido.alarma();
    }
  }

  @override
  void dispose() {
    Sonido.parar();
    super.dispose();
  }

  void _cerrar(bool principal) {
    Sonido.parar();
    Navigator.of(context).pop(principal);
  }

  @override
  Widget build(BuildContext context) {
    final (fondo, borde, icono) = switch (widget.tipo) {
      TipoAviso.trabajo => (const Color(0xFF14532D), const Color(0xFF22C55E), '🔧'),
      TipoAviso.mensaje => (const Color(0xFF1E3A8A), const Color(0xFF38BDF8), '✉️'),
      TipoAviso.urgente => (const Color(0xFF7F1D1D), const Color(0xFFF87171), '🚨'),
    };
    // El trabajo nuevo y el urgente no se cierran con «atrás»: hay que pulsar
    // «Ver la tarea» o «Recibido».
    return PopScope(
      canPop: widget.tipo == TipoAviso.mensaje,
      child: Scaffold(
        backgroundColor: fondo,
        body: SafeArea(
          child: Container(
            margin: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              border: Border.all(color: borde, width: 3),
              borderRadius: BorderRadius.circular(24),
            ),
            padding: const EdgeInsets.all(24),
            child: Center(
              child: SingleChildScrollView(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 480),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(icono, textAlign: TextAlign.center, style: const TextStyle(fontSize: 64)),
                      const SizedBox(height: 12),
                      Text(
                        widget.titulo,
                        textAlign: TextAlign.center,
                        style: const TextStyle(fontSize: 26, fontWeight: FontWeight.w900, color: Colors.white),
                      ),
                      if (widget.matricula != null && widget.matricula!.isNotEmpty) ...[
                        const SizedBox(height: 14),
                        Center(
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                            decoration: BoxDecoration(
                              color: Colors.white,
                              border: Border.all(color: Colors.black, width: 3),
                              borderRadius: BorderRadius.circular(8),
                            ),
                            child: Text(
                              widget.matricula!,
                              style: const TextStyle(
                                fontSize: 30,
                                fontWeight: FontWeight.w900,
                                color: Colors.black,
                                fontFamily: 'monospace',
                                letterSpacing: 2,
                              ),
                            ),
                          ),
                        ),
                      ],
                      const SizedBox(height: 16),
                      Text(
                        widget.texto,
                        textAlign: TextAlign.center,
                        style: const TextStyle(fontSize: 20, color: Colors.white, height: 1.35),
                      ),
                      if (widget.detalle != null) ...[
                        const SizedBox(height: 8),
                        Text(
                          widget.detalle!,
                          textAlign: TextAlign.center,
                          style: const TextStyle(fontSize: 15, color: Colors.white70),
                        ),
                      ],
                      const SizedBox(height: 28),
                      FilledButton(
                        style: FilledButton.styleFrom(
                          backgroundColor: Colors.white,
                          foregroundColor: const Color(0xFF0F172A),
                          padding: const EdgeInsets.symmetric(vertical: 16),
                          textStyle: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
                        ),
                        onPressed: () => _cerrar(true),
                        child: Text(widget.botonPrincipal),
                      ),
                      if (widget.botonSecundario != null) ...[
                        const SizedBox(height: 10),
                        OutlinedButton(
                          style: OutlinedButton.styleFrom(
                            foregroundColor: Colors.white,
                            side: const BorderSide(color: Colors.white54),
                            padding: const EdgeInsets.symmetric(vertical: 14),
                          ),
                          onPressed: () => _cerrar(false),
                          child: Text(widget.botonSecundario!),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
