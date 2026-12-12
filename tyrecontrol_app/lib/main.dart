import 'dart:async';
import 'package:flutter/material.dart';
import 'config.dart';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'services/biometria.dart';
import 'services/offline_store.dart';
import 'services/seguimiento_ubicacion.dart';
import 'services/supabase_service.dart';
import 'models/incidencias.dart';
import 'theme/app_theme.dart';
import 'screens/bloqueo_screen.dart';
import 'screens/home_screen.dart';
import 'screens/login_screen.dart';
import 'screens/cliente_screen.dart';
import 'widgets/aviso_actualizacion.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Lo primero, antes de abrir datos locales o tocar la red: una compilación
  // de staging que apunte a producción (o al revés) no arranca. Ver config.dart.
  final problemaEntorno = problemaConfiguracionEntorno();
  if (problemaEntorno != null) {
    runApp(PantallaEntornoErroneo(motivo: problemaEntorno));
    return;
  }
  await OfflineStore.init();
  await TyreControlApi.init();

  // Catálogos de incidencia (tipos y motivos): primero lo cacheado (sirve sin
  // red), luego se refresca en segundo plano desde el servidor.
  final cacheTipos = OfflineStore.cachedJson('tipos_incidencia');
  if (cacheTipos is List) {
    aplicarCatalogoDesdeJson(cacheTipos.map((e) => Map<String, dynamic>.from(e)).toList());
  }
  final cacheMotivos = OfflineStore.cachedJson('motivos_pendiente');
  if (cacheMotivos is List) {
    aplicarMotivosDesdeJson(cacheMotivos.map((e) => Map<String, dynamic>.from(e)).toList());
  }
  unawaited(TyreControlApi.fetchTiposIncidencia().then((filas) {
    OfflineStore.cacheJson('tipos_incidencia', filas);
    aplicarCatalogoDesdeJson(filas);
  }).catchError((_) {/* sin red: se conserva lo cacheado o la semilla */}));
  unawaited(TyreControlApi.fetchMotivosPendiente().then((filas) {
    OfflineStore.cacheJson('motivos_pendiente', filas);
    aplicarMotivosDesdeJson(filas);
  }).catchError((_) {/* sin red: se conserva lo cacheado o la semilla */}));

  /*
   * Ubicación de la tablet: arrancar y parar, en un solo sitio.
   *
   * El arranque pide el permiso la primera vez, así que va aquí y no en el
   * login: al reabrir la app con la sesión ya puesta no se pasa por el login y
   * el envío tiene que retomarse solo.
   *
   * La parada se cuelga de `signOut`, que es quien la llama antes de tirar el
   * token (hace falta para poder borrar la posición del servidor).
   */
  TyreControlApi.alCerrarSesion = SeguimientoUbicacion.instancia.detener;
  if (TyreControlApi.hasSession) {
    unawaited(SeguimientoUbicacion.instancia.iniciar());
  }

  // En cuanto detectamos red, intentamos vaciar la cola sola.
  Connectivity().onConnectivityChanged.listen((results) {
    final sinRed = results.every((r) => r == ConnectivityResult.none);
    OfflineStore.offline.value = sinRed;
    if (!sinRed) OfflineStore.flush();
  });

  /*
   * Candado de Face ID / huella, si el técnico lo activó en este dispositivo.
   * Se comprueba que siga habiendo sensor y cara o huella dada de alta: si se
   * borraron del móvil, se entra como siempre en vez de dejar la app
   * inservible en la pantalla de candado.
   */
  final candado = TyreControlApi.hasSession &&
      await Biometria.activada() &&
      await Biometria.disponible();

  runApp(TyreControlApp(candado: candado));
}

class TyreControlApp extends StatelessWidget {
  final bool candado;
  const TyreControlApp({super.key, this.candado = false});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Mobilink TyreControl',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.build(),
      // Versión nueva publicada: franja arriba, en cualquier pantalla.
      builder: (context, child) =>
          AvisoActualizacion(app: 'tyrecontrol', child: child ?? const SizedBox.shrink()),
      // Gating de arranque: sin sesión → login; con sesión pero sin cliente
      // elegido → pantalla de selección de cliente; con cliente → home.
      // Con Face ID activado, el candado va delante y deja pasar al mismo
      // sitio.
      home: !TyreControlApi.hasSession
          ? const LoginScreen()
          : candado
              ? BloqueoScreen(destino: (_) => _conSesion())
              : _conSesion(),
    );
  }

  static Widget _conSesion() =>
      TyreControlApi.hayClienteSeleccionado ? const HomeScreen() : const ClienteScreen();
}

/// Lo único que enseña la app cuando [problemaConfiguracionEntorno] dice que
/// la compilación mezcla staging y producción: el motivo, y nada más (ni
/// login, ni datos locales, ni red).
class PantallaEntornoErroneo extends StatelessWidget {
  final String motivo;
  const PantallaEntornoErroneo({super.key, required this.motivo});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      home: Scaffold(
        backgroundColor: const Color(0xFFB71C1C),
        body: SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                const Icon(Icons.block, color: Colors.white, size: 64),
                const SizedBox(height: 16),
                const Text(
                  'Compilación mal configurada',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Colors.white, fontSize: 22, fontWeight: FontWeight.bold),
                ),
                const SizedBox(height: 12),
                Text(
                  motivo,
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: Colors.white, fontSize: 16),
                ),
                const SizedBox(height: 12),
                const Text(
                  'La app no arranca para no mezclar staging y producción.',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Colors.white70, fontSize: 14),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
