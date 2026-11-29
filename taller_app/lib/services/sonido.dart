import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// El sonido de los avisos: un timbre corto para el trabajo nuevo y los
/// mensajes, y una alarma en bucle para los urgentes hasta que se pulsa
/// «Recibido». Nunca lanza: un fallo de audio no puede bloquear el aviso.
class Sonido {
  Sonido._();

  static final AudioPlayer _player = AudioPlayer(playerId: 'avisos');

  static Future<void> aviso() async {
    try {
      HapticFeedback.heavyImpact();
      await _player.stop();
      await _player.setReleaseMode(ReleaseMode.stop);
      await _player.play(AssetSource('sonidos/aviso.wav'), volume: 1.0);
    } catch (e) {
      debugPrint('[sonido] $e');
    }
  }

  static Future<void> alarma() async {
    try {
      HapticFeedback.vibrate();
      await _player.stop();
      await _player.setReleaseMode(ReleaseMode.loop);
      await _player.play(AssetSource('sonidos/alarma.wav'), volume: 1.0);
    } catch (e) {
      debugPrint('[sonido] $e');
    }
  }

  static Future<void> parar() async {
    try {
      await _player.stop();
    } catch (_) {/* nada que parar */}
  }
}
