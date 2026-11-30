import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';

/// Avisos push (Firebase Cloud Messaging) para que el aviso llegue también
/// con la app cerrada o el móvil bloqueado.
///
/// Android: la CI escribe google-services.json desde el secret
/// TALLER_GOOGLE_SERVICES_BASE64 (app com.mobilink.taller del proyecto
/// sea-tarragona), dado de alta el 30/11/2026.
///
/// Si Firebase no está configurado (falta google-services.json en Android o
/// GoogleService-Info.plist en iOS), la app sigue funcionando y avisa igual
/// mientras está abierta: la pantalla consulta al servidor cada 15 segundos.
/// La notificación solo trae identificadores; el detalle se pide a la API.
class Push {
  Push._();

  static final _eventos = StreamController<Map<String, dynamic>>.broadcast();

  /// Llega un aviso con la app abierta o se toca una notificación.
  static Stream<Map<String, dynamic>> get eventos => _eventos.stream;

  static bool _iniciado = false;
  static String? _token;
  static String? get token => _token;

  static Future<void> init() async {
    if (_iniciado) return;
    _iniciado = true;
    try {
      await Firebase.initializeApp();
      final m = FirebaseMessaging.instance;
      await m.requestPermission(alert: true, sound: true, badge: true);
      // En iOS, con la app abierta, que también enseñe la notificación y suene.
      await m.setForegroundNotificationPresentationOptions(alert: true, sound: true, badge: true);
      _token = await m.getToken();
      m.onTokenRefresh.listen((t) => _token = t);
      FirebaseMessaging.onMessage.listen((r) => _eventos.add(r.data));
      FirebaseMessaging.onMessageOpenedApp.listen((r) => _eventos.add(r.data));
      final inicial = await m.getInitialMessage();
      if (inicial != null) {
        Future<void>.delayed(const Duration(milliseconds: 500), () => _eventos.add(inicial.data));
      }
    } catch (e) {
      debugPrint('[push] sin avisos push: $e');
    }
  }
}
