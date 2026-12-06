import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:supabase_flutter/supabase_flutter.dart' show PostgrestException;
import '../models/models.dart';
import '../models/tipo_llanta.dart';
import '../models/umbrales.dart';
import '../services/impresion_service.dart';
import '../widgets/imprimir_en_base.dart';
import '../services/lectura_km.dart';
import '../services/offline_store.dart';
import '../services/pausa_controller.dart';
import '../services/probe_session.dart';
import '../services/seguimiento_ubicacion.dart';
import '../services/supabase_service.dart';
import '../services/tlgx_probe_service.dart';
import '../theme/app_theme.dart';
import '../widgets/completar_ficha_sheet.dart';
import '../widgets/km_vehiculo.dart';
import '../widgets/pausa_trabajo.dart';
import '../widgets/vehicle_schema.dart';
import '../widgets/vehicle_layout_image.dart';
import 'alta_operativa_screen.dart';
import 'incidencia_flow_screen.dart';
import 'tire_detail_screen.dart';
import 'primera_revision_screen.dart';

/// Pantalla 4: revision. Modo asistente automatico: el tecnico no
/// decide que rueda toca ahora, simplemente avanza. Con la sonda TLGX3
/// conectada (P0), la rueda resaltada recibe la medida y la app avanza
/// sola cuando todo esta correcto (camino rapido); si hay anomalia abre
/// la ficha para confirmar/fotografiar (camino de excepcion).
class ReviewScreen extends StatefulWidget {
  final Vehiculo vehiculo;
  final RevisionVehiculo? revisionExistente;
  /// Si es true, cada posición necesita profundidad Y presión para contar
  /// como completa (no avanza ni finaliza hasta tener ambas).
  final bool verificarPresiones;
  /// Km informados a mano en la pantalla de confirmación, para el vehículo que
  /// no está enlazado con ninguna plataforma.
  final int? kmManual;
  /// La lectura del odómetro que ya hizo «Confirmar vehículo», si la hizo.
  /// Se reutiliza mientras siga vigente para no gastar dos veces el cupo del
  /// proveedor en la misma revisión. Si ha caducado, se vuelve a preguntar.
  final Map<String, dynamic>? lecturaKm;
  /// Revisión que cierra un trabajo de taller (pantalla «Cambiar»): no se
  /// puede salir ni finalizar hasta tener todas las ruedas medidas o marcadas
  /// «No accesible». Después de cualquier operación hay que revisarlas todas.
  final bool obligatoria;
  const ReviewScreen({super.key, required this.vehiculo, this.revisionExistente, this.verificarPresiones = false, this.kmManual, this.lecturaKm, this.obligatoria = false});

  @override
  State<ReviewScreen> createState() => _ReviewScreenState();
}

class _ReviewScreenState extends State<ReviewScreen> {
  bool _cargando = true;
  String? _error;
  /// El error es «a este vehículo le falta la ficha», que tiene arreglo aquí
  /// mismo. Cualquier otro error no se arregla desde el patio.
  bool _faltaFicha = false;
  /// El tipo del vehículo, en estado y no leído del widget: si se completa la
  /// ficha sin salir de aquí, el objeto que llegó por el constructor se queda
  /// con el tipo viejo (null) y la revisión volvería al mismo callejón.
  String? _tipoId;

  List<PosicionVehiculo> _posiciones = [];
  final Map<String, MontajeActual> _montajePorPosicion = {};
  final Map<String, String> _posPorEpc = {}; // rfid_epc (mayúsculas) → posicionId
  Map<String, String> _fotosModelo = {}; // claveModeloCatalogo → url foto del catálogo
  String? _imagenChasis; // foto/plano del vehículo (si está configurada)
  num _kmRevision = 0; // km del vehículo para esta revisión
  /// La lectura de telemetría tal como vino, para poder guardar su procedencia
  /// —cuándo se leyó y con cuánto desfase— junto a la revisión.
  Map<String, dynamic>? _lecturaKm;
  final Map<String, RevisionDetalleDraft> _detalles = {};
  Map<String, UltimaMedicion> _ultimasMed = {}; // última medición por posición (referencia)
  UmbralConfig? _umbralEmpresa; // umbral de profundidad de la empresa
  Map<String, UmbralConfig> _umbralPorMedida = {}; // overrides por medida (normalizada)
  final Set<String> _incidenciaAutoCreada = {}; // posiciones con incidencia auto ya generada
  RevisionVehiculo? _revision;
  PausaController? _pausas; // cronometraje de inactividad de esta revisión
  int _index = 0;
  bool _finalizando = false;
  bool _ofreciendoFinal = false; // hay un diálogo de finalizar abierto
  bool _finalOfrecidoYa = false; // ya se ofreció auto-finalizar en esta tanda

  // ── Llanta y sensor que le faltan a la ficha ────────────────
  /// Se leen al abrir la revisión y se preguntan al cerrarla. null = no se
  /// han podido leer (sin red): entonces no se pregunta nada.
  FaltaFicha? _llantaSensorFalta;
  List<Map<String, dynamic>> _llantasCat = const [];
  bool _fichaPreguntada = false;

  // ── Sonda / modo ruta ────────────────────────────────────────
  final ProbeSession _sonda = ProbeSession.instance;
  StreamSubscription<LecturaSonda>? _lecturaSub;
  Timer? _commitTimer;
  bool _modoRuta = true;
  double? _liveProf; // medida en curso para la rueda activa
  int? _liveProfN; // su número de orden en la sonda, para el pitido
  double? _livePres;

  // ── Medición doble (banda interior + exterior) ───────────────
  /// La empresa pide las dos bandas de cada rueda (tc_config_umbrales).
  bool _doble = true;
  /// Diferencia entre bandas a partir de la cual se avisa de desgaste
  /// irregular. null = sin aviso.
  double? _deltaIrregular = 2.0;
  /// Primer apoyo de la rueda activa (banda interior), a la espera del
  /// segundo. Vive solo en memoria: la rueda se guarda con las dos.
  double? _liveInt;

  @override
  void initState() {
    super.initState();
    _tipoId = widget.vehiculo.tipoVehiculoId;
    _cargar();
    _lecturaSub = _sonda.onLectura.listen(_onLectura);
    _sonda.addListener(_onSonda);
  }

  @override
  void dispose() {
    _lecturaSub?.cancel();
    _commitTimer?.cancel();
    _sonda.removeListener(_onSonda);
    // La sesion de sonda NO se desconecta: sigue viva para el siguiente vehiculo.
    super.dispose();
  }

  void _onSonda() {
    if (mounted) setState(() {});
  }

  Future<void> _cargar() async {
    setState(() {
      _cargando = true;
      _error = null;
      _faltaFicha = false;
    });
    try {
      final tipoId = _tipoId;
      if (tipoId == null) {
        setState(() {
          _error = 'Este vehículo no tiene un tipo con posiciones configuradas.';
          _faltaFicha = true;
        });
        return;
      }
      final posiciones = await TyreControlApi.listarPosiciones(tipoId);
      if (posiciones.isEmpty) {
        // Tiene tipo, pero ese tipo no tiene plano: para el técnico es el
        // mismo callejón, así que se ofrece la misma salida (elegir otro tipo).
        setState(() {
          _error = 'El tipo de este vehículo no tiene posiciones configuradas.';
          _faltaFicha = true;
        });
        return;
      }
      // Orden de revisión: si está configurado en el panel (orden_revision),
      // se respeta; si no, recorrido físico alrededor del vehículo → lado
      // derecho de delante hacia atrás, luego izquierdo de atrás hacia delante
      // (1 Del. der, 2 Tra. der, 3 Tra. izq, 4 Del. izq).
      final hayOrdenConfig = posiciones.any((p) => p.ordenRevision != null);
      posiciones.sort((a, b) {
        if (hayOrdenConfig) {
          final oa = a.ordenRevision ?? 100000;
          final ob = b.ordenRevision ?? 100000;
          if (oa != ob) return oa.compareTo(ob);
        }
        return _ordenRevision(a).compareTo(_ordenRevision(b));
      });
      _imagenChasis = await TyreControlApi.obtenerImagenChasis(widget.vehiculo);
      final montajes = await TyreControlApi.listarMontajesVehiculo(widget.vehiculo.id);
      _montajePorPosicion.clear();
      _posPorEpc.clear();
      for (final m in montajes) {
        _montajePorPosicion[m.posicionId] = m;
        final epc = m.neumatico?.rfidEpc;
        if (epc != null && epc.isNotEmpty) _posPorEpc[epc.toUpperCase()] = m.posicionId;
      }

      // Km de la revisión: si el vehículo está enlazado con Webfleet se leen
      // los km reales del odómetro. Si NO está enlazado, empieza a 0 (no se
      // arrastra el km antiguo). Una revisión ya existente conserva su km.
      if (widget.revisionExistente != null) {
        _kmRevision = widget.revisionExistente!.kmVehiculo ?? 0;
      } else {
        // Sin plataforma, los km son los que haya informado el técnico en la
        // pantalla anterior. Antes se creaba la revisión con 0 y ya no había
        // forma de arreglarlo.
        _kmRevision = widget.kmManual ?? 0;
        /*
         * Los km, de la telemática que tenga el vehículo.
         *
         * Antes esto solo miraba `webfleetVehicleId`, así que un cliente de
         * Movertis tecleaba los kilómetros a mano aunque su equipo los
         * estuviera dando. Ahora se pregunta al Hub, que sabe de qué
         * proveedor es cada vehículo, y el origen queda guardado con la
         * revisión en vez de perderse.
         */
        // La pantalla anterior ya ha preguntado hace segundos: si su lectura
        // sigue vigente se reutiliza, y si no, se pregunta otra vez. Lo
        // decide `lecturaSigueValiendo`, que ante la duda dice que no.
        final lectura = lecturaSigueValiendo(widget.lecturaKm)
            ? widget.lecturaKm!
            : await TyreControlApi.kilometrajeActual(widget.vehiculo.id);
        _lecturaKm = lectura;
        final kmTel = (lectura['km'] as num?)?.round();
        if (kmTel != null) {
          _kmRevision = kmTel;
          // 'telematica' y no el nombre del proveedor: el panel traduce el
          // origen con una lista fija (ORIGEN_KM_LABELS) y un 'movertis' que
          // no está en ella dejaría la ficha enseñando un hueco. Cuál fue el
          // proveedor se sabe por el enlace del Hub, no por este campo.
          await TyreControlApi.actualizarKmVehiculo(
              widget.vehiculo.id, kmTel, origen: 'telematica');
        }
      }

      /*
       * La revisión guarda DE DÓNDE salió su kilometraje, no solo el número.
       *
       * Las columnas `km_capturado_at` y `km_desfase_min` existen desde
       * `tyrecontrol_km_revision_procedencia.sql` y hasta ahora solo las
       * rellenaba la importación del CheckPoint: una revisión hecha con la
       * tablet perdía cuándo se había leído ese odómetro.
       *
       * El desfase va con SIGNO y negativo: la lectura es anterior a la
       * revisión, que es el caso bueno —no puede contener kilómetros
       * posteriores—. Guardar el valor absoluto borraría esa distinción.
       */
      final capturado = _lecturaKm?['capturadoAt'] as String?;
      final antiguedad = (_lecturaKm?['antiguedadMin'] as num?)?.round();
      /*
       * Dónde se abre la revisión. Se pide ANTES de crearla para que viaje en
       * el mismo insert; si el GPS no fija a tiempo, devuelve null y la
       * revisión se crea igual, sin coordenadas.
       */
      final dondeEmpieza = widget.revisionExistente == null
          ? await SeguimientoUbicacion.instancia.posicionParaRevision()
          : null;
      _revision = widget.revisionExistente ??
          await TyreControlApi.crearRevision(
            empresaId: widget.vehiculo.empresaId,
            vehiculoId: widget.vehiculo.id,
            kmVehiculo: _kmRevision,
            origenKm: capturado != null ? 'telematica' : null,
            kmCapturadoAt: capturado != null ? DateTime.tryParse(capturado) : null,
            kmDesfaseMin: antiguedad != null ? -antiguedad : null,
            lat: dondeEmpieza?.latitude,
            lng: dondeEmpieza?.longitude,
            precisionM: dondeEmpieza?.accuracy,
          );
      // Cronometraje: inicio_at lo puso la BD al crear la revisión; aquí solo
      // se gestionan las pausas de inactividad.
      _pausas = PausaController(
        contexto: 'revision',
        empresaId: widget.vehiculo.empresaId,
        vehiculoId: widget.vehiculo.id,
        revisionId: _revision!.id,
      );
      // Sin esperar: si tarda o falla, la revisión no se entera.
      unawaited(_cargarFaltaFicha());

      for (final p in posiciones) {
        _detalles[p.id] = RevisionDetalleDraft(posicionId: p.id, neumaticoId: _montajePorPosicion[p.id]?.neumaticoId);
      }

      // Última medición conocida por posición (revisiones ya completadas) para
      // mostrarla como referencia; y umbrales de la empresa/medida para el
      // corte en rojo y la incidencia automática por desgaste bajo mínimo.
      try {
        _ultimasMed = await TyreControlApi.ultimasMedicionesVehiculo(
          widget.vehiculo.id,
          excluirRevisionId: _revision?.id,
        );
      } catch (_) {
        _ultimasMed = {};
      }
      final umb = await TyreControlApi.umbralesDeEmpresa(widget.vehiculo.empresaId);
      _umbralEmpresa = umb.empresa;
      _umbralPorMedida = umb.porMedida;
      final cm = await TyreControlApi.configMedicion(widget.vehiculo.empresaId);
      _doble = cm.doble;
      _deltaIrregular = cm.deltaIrregularMm;

      // Fotos de modelo del catálogo, con caché para trabajar sin cobertura.
      // Si falla no bloquea la revisión: simplemente no se muestra foto.
      try {
        _fotosModelo = await TyreControlApi.fotosCatalogoPorModelo();
        await OfflineStore.cacheJson('fotos_modelo_catalogo', _fotosModelo);
      } catch (_) {
        final raw = OfflineStore.cachedJson('fotos_modelo_catalogo');
        if (raw is Map) {
          _fotosModelo = raw.map((k, v) => MapEntry(k.toString(), v.toString()));
        }
      }

      if (!mounted) return;
      setState(() => _posiciones = posiciones);

      // Objetivos de presión por eje (autodetección de presión baja/alta).
      final ejes = posiciones.map((p) => p.eje).whereType<int>().toSet().toList();
      if (ejes.isNotEmpty) {
        final obj = await TyreControlApi.presionesObjetivoDeVehiculo(widget.vehiculo.id, ejes);
        if (mounted) setState(() => _objetivosPresion = obj);
      }
    } catch (e) {
      setState(() => _error = 'No se pudo cargar el vehículo. Comprueba la conexión e inténtalo de nuevo.');
    } finally {
      if (mounted) setState(() => _cargando = false);
    }
  }

  // Objetivos de presión por eje (para autodetección de presión baja/alta).
  Map<int, ({num presion, num margen})> _objetivosPresion = {};

  /// ¿La posición está completa? Con "verificar presiones" activo exige
  /// profundidad Y presión; si no, basta con haber medido algo (como antes).
  bool _completo(RevisionDetalleDraft? d) {
    if (d == null) return false;
    if (d.noAccesible || d.neumaticoAusente) return true;
    if (widget.verificarPresiones) {
      return d.profundidadMm != null && d.presionBar != null;
    }
    return d.medido;
  }

  /// Umbral de profundidad efectivo para una posición: override por medida
  /// del neumático montado → umbral de empresa → por defecto de la app.
  /// minimaMm = por debajo, rueda en rojo; avisoMm = ámbar.
  Umbrales _umbralDe(PosicionVehiculo p) {
    final medida = _montajePorPosicion[p.id]?.neumatico?.medida;
    UmbralConfig? c;
    if (medida != null) {
      final key = medida.toUpperCase().replaceAll(RegExp(r'\s+'), '');
      c = _umbralPorMedida[key];
    }
    c ??= _umbralEmpresa;
    if (c == null) return Umbrales.def;
    return Umbrales(profCriticaMm: c.minimaMm, profAvisoMm: c.avisoMm);
  }

  // ── Estado visual de cada posicion ───────────────────────────
  TireStatus _statusDe(PosicionVehiculo p) {
    if (p.id == _posiciones.elementAtOrNull(_index)?.id) return TireStatus.seleccionado;
    final d = _detalles[p.id];
    if (!_completo(d)) return TireStatus.pendiente;
    final obj = p.eje == null ? null : _objetivosPresion[p.eje];
    return _umbralDe(p).evaluar(d!, presionObjetivo: obj?.presion, margenPresion: obj?.margen);
  }

  bool get _todoRevisado => _posiciones.every((p) => _completo(_detalles[p.id]));

  // Orden de revisión (recorrido en circuito alrededor del vehículo):
  // lado derecho de delante hacia atrás y lado izquierdo de atrás hacia
  // delante. Exterior antes que interior en ruedas gemelas.
  double _ordenRevision(PosicionVehiculo p) {
    final eje = (p.eje ?? 0).toDouble();
    final ext = p.interiorExterior == 'int' ? 0.5 : 0.0;
    if (p.lado == 'der') return eje + ext; // 1..N: delante → atrás
    if (p.lado == 'izq') return 1000 - eje + ext; // atrás → delante
    return 500 + p.ordenVisual.toDouble(); // centro / sin lado
  }

  // ── Sonda: cada lectura va a la rueda activa ─────────────────
  void _onLectura(LecturaSonda r) {
    if (!mounted) return;

    // RFID: la sonda nos dice QUÉ rueda estamos midiendo → la seleccionamos
    // sola. Así el técnico no tiene que tocar el plano.
    if (r.tipo == LecturaTipo.rfid && r.texto != null) {
      _autoPosicionarPorRfid(r.texto!);
      return;
    }

    final activa = _posiciones.elementAtOrNull(_index);
    if (activa == null) return;

    bool nuevaProfundidad = false;
    if (r.tipo == LecturaTipo.profundidad && r.valor != null) {
      // Ráfaga de medición doble: el primer apoyo es la banda interior y se
      // queda en memoria; el segundo (exterior) es el que cierra la rueda.
      // Pita en cada apoyo para que el técnico no tenga que mirar.
      if (_ruedaEnRafaga && _liveInt == null) {
        _commitTimer?.cancel();
        _liveInt = r.valor;
        _liveProf = null;
        _liveProfN = null;
        _sonda.confirmarProfundidadN(r.n);
        HapticFeedback.selectionClick();
        setState(() {});
        return;
      }
      _liveProf = r.valor;
      _liveProfN = r.n;
      nuevaProfundidad = true;
    } else if (r.tipo == LecturaTipo.presion && r.valor != null) {
      _livePres = r.valor; // ya en bar
    }
    setState(() {});

    // La profundidad es la accion deliberada (apoyar la sonda en la banda):
    // dispara el guardado tras un breve margen para recoger tambien la presion.
    if (_modoRuta && _sonda.conectada && nuevaProfundidad) {
      _commitTimer?.cancel();
      _commitTimer = Timer(const Duration(milliseconds: 700), () {
        if (mounted) _commitActiva(activa);
      });
    }
  }

  /// Selecciona la posición cuyo neumático montado tiene este EPC. Si el tag
  /// no corresponde a ninguna rueda de este vehículo, avisa sin cambiar nada.
  void _autoPosicionarPorRfid(String epc) {
    final posId = _posPorEpc[epc.toUpperCase()];
    if (posId == null) {
      HapticFeedback.selectionClick();
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Tag RFID no reconocido en este vehículo'), duration: Duration(seconds: 2)),
      );
      return;
    }
    final idx = _posiciones.indexWhere((p) => p.id == posId);
    if (idx < 0 || idx == _index) return;

    // Cambiamos de rueda: descartamos cualquier medida en curso de la anterior.
    HapticFeedback.selectionClick();
    _irA(idx);
  }

  /// ¿La medición de la rueda activa va por la ráfaga de dos bandas?
  bool get _ruedaEnRafaga => _doble && _modoRuta && _sonda.conectada;

  /// Cambia de rueda descartando lo que estuviera a medias en la anterior
  /// (una banda interior sin su exterior no se guarda sola por accidente).
  void _irA(int idx) {
    _commitTimer?.cancel();
    _liveProf = null;
    _liveProfN = null;
    _livePres = null;
    _liveInt = null;
    setState(() => _index = idx);
  }

  /// "Saltar banda": la exterior no se puede medir (gemela de dentro, mal
  /// acceso). La rueda se cierra con la banda que hay, que vale como mínima.
  Future<void> _cerrarConUnaBanda() async {
    final activa = _posiciones.elementAtOrNull(_index);
    if (activa == null || _liveInt == null) return;
    _commitTimer?.cancel();
    await _commitActiva(activa, soloUnaBanda: true);
  }

  Future<void> _commitActiva(PosicionVehiculo p, {bool soloUnaBanda = false}) async {
    final draft = _detalles[p.id];
    if (draft == null) return;
    final prof = _liveProf;
    final profN = _liveProfN;
    final pres = _livePres;
    final interior = _liveInt;
    final conBandas = interior != null && (prof != null || soloUnaBanda);
    if (prof == null && pres == null && !conBandas) return;

    if (conBandas) {
      // Medición doble: se guardan las dos bandas y la oficial es la menor.
      draft
        ..ponerBandas(interior, soloUnaBanda ? null : prof)
        ..metodoProfundidad = 'sonda';
    } else {
      draft
        ..profundidadMm = prof ?? draft.profundidadMm
        ..metodoProfundidad = prof != null ? 'sonda' : draft.metodoProfundidad;
    }
    draft
      ..presionBar = pres ?? draft.presionBar
      ..metodoPresion = pres != null ? 'sonda' : draft.metodoPresion;
    _liveProf = null;
    _liveProfN = null;
    _livePres = null;
    _liveInt = null;

    final registrada = await _guardarDraft(p, draft);
    // La sonda pita cuando la profundidad YA está registrada —guardada o en
    // la cola sin cobertura—, no al recibirla. Ni por una presión sola, ni si
    // el servidor ha rechazado el dato.
    if (registrada && prof != null) _sonda.confirmarProfundidadN(profN);
    if (!mounted) return;
    await _autoIncidenciaSiBajoMinimo(p, draft);
    if (!mounted) return;

    final obj = p.eje == null ? null : _objetivosPresion[p.eje];
    // En la ráfaga de medición doble una anomalía NO para al técnico: sigue
    // midiendo y la ve en el resultado final. Solo para si falta un dato
    // obligatorio (la presión con "verificar presiones").
    final anomalia = !conBandas &&
        _umbralDe(p).esAnomalia(draft, presionObjetivo: obj?.presion, margenPresion: obj?.margen);
    if (!_completo(draft) || anomalia) {
      // Falta algún dato (p. ej. la presión con "verificar" activo) o hay
      // anomalía: se abre la ficha para completar/confirmar. No avanza.
      HapticFeedback.heavyImpact();
      await _abrirNeumatico(p);
    } else {
      // Camino rapido: correcto y completo, avanza solo.
      HapticFeedback.mediumImpact();
      setState(() {});
      _avanzarSiguiente();
    }
  }

  /// Guarda la medición. Devuelve si ha quedado registrada: en el servidor o,
  /// sin cobertura, en la cola. Es falso si el servidor la ha rechazado.
  Future<bool> _guardarDraft(PosicionVehiculo p, RevisionDetalleDraft draft) async {
    final payload = draft.toJson(
      revisionId: _revision!.id,
      empresaId: widget.vehiculo.empresaId,
      vehiculoId: widget.vehiculo.id,
    );
    try {
      // Online primero: si hay cobertura, se guarda directo en el servidor.
      await TyreControlApi.guardarDetalleRevision(payload);
      OfflineStore.offline.value = false;
      return true;
    } on PostgrestException catch (e) {
      // El servidor respondió y rechazó el dato (no es falta de cobertura):
      // se aparta al buzón de errores para no bloquear y seguimos online.
      await OfflineStore.parkFailed({'type': 'detalle', 'payload': payload}, e.message);
      return false;
    } catch (_) {
      // Sin cobertura: a la cola, se enviará solo al recuperar la conexión.
      OfflineStore.offline.value = true;
      await OfflineStore.enqueueDetalle(payload);
      return true;
    }
  }

  int? _siguientePendiente() {
    for (int i = 0; i < _posiciones.length; i++) {
      if (!_completo(_detalles[_posiciones[i].id])) return i;
    }
    return null;
  }

  void _avanzarSiguiente() {
    final next = _siguientePendiente();
    setState(() {
      if (next != null) _index = next;
    });
    // (A) Al medir la última rueda ya no queda pendiente: ofrecemos finalizar
    // automáticamente (una sola vez por tanda, con confirmación). Si el técnico
    // sigue midiendo o queda algo pendiente, se rearma para la próxima vez.
    if (next == null && _todoRevisado) {
      if (!_finalOfrecidoYa) {
        _finalOfrecidoYa = true;
        _doble ? _mostrarResultado() : _ofrecerFinalizar();
      }
    } else {
      _finalOfrecidoYa = false;
    }
  }

  /// Resultado de la medición doble: todas las ruedas juntas, por eje, con
  /// sus dos bandas y la mínima en color. Es donde el técnico ve de un
  /// vistazo lo que la ráfaga no le ha enseñado rueda a rueda. Tocar una
  /// rueda la vuelve a medir.
  Future<void> _mostrarResultado() async {
    if (_ofreciendoFinal || _finalizando || !mounted) return;
    _ofreciendoFinal = true;
    HapticFeedback.mediumImpact();
    final res = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.background,
      builder: (ctx) => _ResultadoMedicion(
        posiciones: _posiciones,
        detalles: _detalles,
        deltaIrregular: _deltaIrregular,
        estadoDe: (p) {
          final d = _detalles[p.id];
          if (!_completo(d)) return TireStatus.pendiente;
          final obj = p.eje == null ? null : _objetivosPresion[p.eje];
          return _umbralDe(p).evaluar(d!, presionObjetivo: obj?.presion, margenPresion: obj?.margen);
        },
      ),
    );
    _ofreciendoFinal = false;
    if (!mounted || res == null) return;
    if (res.startsWith('remedir:')) {
      final idx = _posiciones.indexWhere((p) => p.id == res.substring(8));
      if (idx >= 0) {
        // Se rearma el ofrecimiento: al terminar de remedir vuelve a salir.
        _finalOfrecidoYa = false;
        _irA(idx);
      }
      return;
    }
    if (res == 'finalizar') await _finalizarConAviso();
    if (res == 'incidencia') await _abrirIncidencias();
  }

  /// (A) Diálogo automático al completar todas las ruedas. Dos cierres:
  /// todo correcto → Finalizar; anomalía → Finalizar con incidencia (abre
  /// directamente el panel de incidencias).
  Future<void> _ofrecerFinalizar() async {
    if (_ofreciendoFinal || _finalizando || !mounted) return;
    _ofreciendoFinal = true;
    HapticFeedback.mediumImpact();
    final res = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Revisión completa'),
        content: const Text('Has medido todas las ruedas. ¿Finalizar la revisión?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, 'seguir'), child: const Text('Seguir revisando')),
          FilledButton.tonal(
            style: FilledButton.styleFrom(
              backgroundColor: AppColors.warning.withValues(alpha: 0.2),
              foregroundColor: AppColors.warning,
            ),
            onPressed: () => Navigator.pop(ctx, 'incidencia'),
            child: const Text('⚠ Finalizar con incidencia'),
          ),
          FilledButton(onPressed: () => Navigator.pop(ctx, 'finalizar'), child: const Text('Finalizar')),
        ],
      ),
    );
    _ofreciendoFinal = false;
    if (res == 'finalizar') await _finalizar();
    if (res == 'incidencia') await _abrirIncidencias();
  }

  /// (B) Finalizar manual: si quedan posiciones sin medir, avisa y pide
  /// confirmación antes de cerrar (repuesto, sin neumático, saltadas…).
  Future<void> _finalizarConAviso() async {
    final pendientes = _posiciones.where((p) => !_completo(_detalles[p.id])).toList();
    if (pendientes.isNotEmpty && widget.obligatoria) {
      final nombres = pendientes.map((p) => p.nombre ?? p.codigoPosicion).join(', ');
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Faltan ruedas por revisar'),
          content: Text('Después de un trabajo hay que revisar todas las ruedas: profundidad y presión.\n\n'
              'Faltan ${pendientes.length} de ${_posiciones.length}: $nombres.\n\n'
              'Mídelas, o márcalas «No accesible» si no se pueden medir.'),
          actions: [FilledButton(onPressed: () => Navigator.pop(ctx), child: const Text('Seguir revisando'))],
        ),
      );
      return;
    }
    if (pendientes.isNotEmpty) {
      final nombres = pendientes.map((p) => p.nombre ?? p.codigoPosicion).join(', ');
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Quedan posiciones sin medir'),
          content: Text('Faltan ${pendientes.length} de ${_posiciones.length}: $nombres.\n\n¿Finalizar la revisión de todos modos?'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Seguir revisando')),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Finalizar igualmente')),
          ],
        ),
      );
      if (ok != true) return;
    }
    await _finalizar();
  }

  /// Abre el flujo "⚠ Revisión con incidencia". Si se registran incidencias
  /// pendientes, finaliza la revisión con ese estado (no como "correcta").
  Future<void> _abrirIncidencias() async {
    final res = await Navigator.of(context).push<String>(
      MaterialPageRoute(
        builder: (_) => IncidenciaFlowScreen(
          vehiculo: widget.vehiculo,
          revisionId: _revision!.id,
          posiciones: _posiciones,
          montajePorPosicion: _montajePorPosicion,
          detalles: _detalles,
          imagenChasis: _imagenChasis,
        ),
      ),
    );
    if (!mounted || res == null) return;
    // El flujo devuelve el estado con el que cerrar la revisión:
    // 'completada_incidencia_pendiente' o 'completada_con_incidencias'.
    if (res == 'completada_incidencia_pendiente' || res == 'completada_con_incidencias') {
      await _finalizar(estado: res);
    }
  }

  void _saltar() {
    if (_index < _posiciones.length - 1) _irA(_index + 1);
  }

  Future<void> _abrirNeumatico(PosicionVehiculo p) async {
    final idx = _posiciones.indexOf(p);
    _irA(idx);
    final montaje = _montajePorPosicion[p.id];
    final draft = _detalles[p.id]!;
    final resultado = await Navigator.of(context).push<RevisionDetalleDraft>(
      MaterialPageRoute(
        builder: (_) => TireDetailScreen(
          posicion: p,
          neumatico: montaje?.neumatico,
          fotoModeloUrl: _fotosModelo[claveModeloCatalogo(montaje?.neumatico?.marca, montaje?.neumatico?.modelo)],
          draft: draft,
          revision: _revision!,
          vehiculo: widget.vehiculo,
          exigirPresion: widget.verificarPresiones,
          medicionDoble: _doble,
        ),
      ),
    );
    if (resultado != null) {
      setState(() => _detalles[p.id] = resultado);
      await _autoIncidenciaSiBajoMinimo(p, resultado);
      _avanzarSiguiente();
    }
  }

  /// Si la nueva profundidad queda por debajo del mínimo del umbral (ficha
  /// del neumático / empresa), crea una incidencia automática por desgaste
  /// bajo mínimo (una sola vez por posición). La rueda ya se pinta en rojo
  /// mediante [_statusDe]. Funciona online y, sin cobertura, se encola.
  Future<void> _autoIncidenciaSiBajoMinimo(PosicionVehiculo p, RevisionDetalleDraft d) async {
    final prof = d.profundidadMm;
    if (prof == null || d.noAccesible || d.neumaticoAusente) return;
    final u = _umbralDe(p);
    if (prof > u.profCriticaMm) return; // no está bajo mínimo
    if (_incidenciaAutoCreada.contains(p.id)) return;
    _incidenciaAutoCreada.add(p.id);

    final montaje = _montajePorPosicion[p.id];
    final min = u.profCriticaMm.toStringAsFixed(1);
    final payload = <String, dynamic>{
      'empresaId': widget.vehiculo.empresaId,
      'vehiculoId': widget.vehiculo.id,
      'posicionId': p.id,
      'neumaticoId': montaje?.neumaticoId,
      'revisionId': _revision!.id,
      'tipos': <String>['profundidad_baja'],
      'gravedad': 'critica',
      'gravedadAuto': 'critica',
      'estado': 'detectada',
      'motivoObservacion': 'Desgaste bajo mínimo: ${prof.toStringAsFixed(1)} mm (mínimo $min mm). Detectado automáticamente en la revisión.',
      'medicionInicial': {'profundidad_mm': prof, 'presion_bar': d.presionBar},
    };
    try {
      await TyreControlApi.crearIncidenciaDesdeMapa(payload);
      TyreControlApi.incidenciasPendientesCount.value++;
    } catch (_) {
      try { await OfflineStore.enqueueIncidencia(payload); } catch (_) {}
    }
    if (mounted) {
      final nombre = p.nombre ?? p.codigoPosicion;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('⚠ $nombre: ${prof.toStringAsFixed(1)} mm bajo mínimo. Incidencia creada.'),
          backgroundColor: AppColors.danger,
          duration: const Duration(seconds: 3),
        ),
      );
    }
  }

  Future<void> _conectarSonda() async {
    await _sonda.conectar();
    if (!mounted) return;
    if (_sonda.error.isNotEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('${_sonda.error}  (puedes elegirla en Herramientas)')),
      );
    }
  }

  /*
   * Antes de cerrar: ¿sigue valiendo el kilometraje que se leyó al abrir?
   *
   * Una revisión larga puede durar dos horas, y en ese rato el camión puede
   * haber salido. Pero NO se vuelve a preguntar por preguntar: el cupo del
   * proveedor es limitado y lo comparte con el barrido de presencia en bases.
   * Solo se consulta si la lectura ya ha caducado, que es lo que decide
   * `tocaRefrescar` en el servidor.
   *
   * Y si el técnico tecleó los km a mano, no se toca nada: no se le pisa en
   * silencio un dato que él confirmó.
   */
  Future<void> _refrescarKmSiHaceFalta() async {
    final capturado = _lecturaKm?['capturadoAt'] as String?;
    if (capturado == null) return;             // manual o sin telemática
    final leidoAt = DateTime.tryParse(capturado);
    if (leidoAt == null) return;
    final frescuraMin = (_lecturaKm?['frescuraMin'] as num?)?.round() ?? 120;
    if (DateTime.now().difference(leidoAt).inMinutes <= frescuraMin) return;

    final nueva = await TyreControlApi.kilometrajeActual(widget.vehiculo.id);
    final km = (nueva['km'] as num?)?.round();
    if (km == null || km == _kmRevision) return;
    _lecturaKm = nueva;
    _kmRevision = km;
    await TyreControlApi.actualizarKmRevision(_revision!.id, km);
    if (!mounted) return;
    // Se le enseña el número nuevo: no se cambia en silencio un dato que va a
    // quedar en el parte.
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text('Kilómetros actualizados a $km km antes de cerrar.')));
  }

  /// Lo que le falta a la ficha (llanta, sensor). Nunca rompe la revisión.
  Future<void> _cargarFaltaFicha() async {
    try {
      final falta = await TyreControlApi.faltaFichaVehiculo(widget.vehiculo.id);
      if (falta == null || !falta.algo) return;
      final llantas = falta.llanta ? await TyreControlApi.tiposLlantaParaAlta() : const <Map<String, dynamic>>[];
      if (mounted) setState(() { _llantaSensorFalta = falta; _llantasCat = llantas; });
    } catch (_) {
      // Sin la ficha no se pregunta: la revisión sigue igual.
    }
  }

  /// Pregunta lo que falta una sola vez por revisión. Cerrar la hoja o
  /// «Ahora no» no impide cerrar la revisión.
  Future<FichaCompletada?> _preguntarFicha() async {
    final falta = _llantaSensorFalta;
    if (falta == null || !falta.algo || _fichaPreguntada || !mounted) return null;
    _fichaPreguntada = true;
    try {
      final r = await preguntarFichaAlCerrar(context, falta: falta, llantas: _llantasCat);
      return (r == null || r.vacia) ? null : r;
    } catch (_) {
      return null;
    }
  }

  /// Guarda lo contestado. Sin red, a la cola (sube con la revisión); si la
  /// base lo rechaza, no se insiste: no es motivo para no cerrar la revisión.
  Future<void> _guardarFicha(FichaCompletada? r) async {
    if (r == null) return;
    final params = r.toRpc();
    try {
      await TyreControlApi.completarFichaDesdeRevision(widget.vehiculo.id, params);
    } on PostgrestException {
      // Rechazada por la base: se deja. Se volverá a preguntar en la siguiente.
    } catch (_) {
      try { await OfflineStore.enqueueFicha(widget.vehiculo.id, params); } catch (_) {}
    }
  }

  Future<void> _finalizar({String estado = 'completada'}) async {
    final ficha = await _preguntarFicha();
    if (!mounted) return;
    setState(() => _finalizando = true);
    try {
      await _guardarFicha(ficha);
      await _refrescarKmSiHaceFalta();
      // Cronometraje automático: fin = ahora; el tipo se DEDUCE de lo medido
      // (alguna presión anotada → "profundidades + presiones"), el técnico no
      // introduce nada a mano. Una pausa sin reanudar se cierra aquí.
      await _pausas?.cerrarSiActiva();
      final finAt = DateTime.now();
      // Dónde se cierra. Viaja en `extra` por lo mismo que `finAt`: si el
      // cierre sale por la cola horas después, el sitio bueno es este, no
      // donde esté la tablet cuando haya red.
      final dondeAcaba = await SeguimientoUbicacion.instancia.posicionParaRevision();
      final conPresion = _detalles.values.any((d) => d.presionBar != null);
      final nNeu = _detalles.values.where((d) => d.medido && !d.noAccesible && !d.neumaticoAusente).length;
      final extra = {
        'finAt': finAt.toUtc().toIso8601String(),
        'tipoRevision': conPresion ? 'profundidades_presiones' : 'solo_profundidades',
        'nNeumaticos': nNeu,
        'pausaSeg': _pausas?.pausaSeg ?? 0,
        'nPausas': _pausas?.numPausas ?? 0,
        if (dondeAcaba != null) ...{
          'finLat': dondeAcaba.latitude,
          'finLng': dondeAcaba.longitude,
          'finPrecisionM': dondeAcaba.accuracy,
        },
      };
      if (OfflineStore.pendingCount.value > 0) {
        // Hay detalles en cola (no había cobertura al medirlos): encolamos el
        // completar para que suba DESPUÉS de ellos e intentamos vaciar ya
        // (si hay cobertura, se sube todo ahora → online).
        await OfflineStore.enqueueCompletar(_revision!.id, extra: extra);
        await OfflineStore.flush();
      } else {
        // Todo guardado online: completamos directo en el servidor.
        try {
          await TyreControlApi.completarRevisionConTiempos(
            _revision!.id,
            estado: estado,
            finAt: finAt,
            tipoRevision: extra['tipoRevision'] as String,
            nNeumaticos: nNeu,
            pausaSeg: _pausas?.pausaSeg ?? 0,
            nPausas: _pausas?.numPausas ?? 0,
            finLat: dondeAcaba?.latitude,
            finLng: dondeAcaba?.longitude,
            finPrecisionM: dondeAcaba?.accuracy,
          );
          OfflineStore.offline.value = false;
        } on PostgrestException {
          await OfflineStore.enqueueCompletar(_revision!.id, extra: extra);
          await OfflineStore.flush();
        } catch (_) {
          OfflineStore.offline.value = true;
          await OfflineStore.enqueueCompletar(_revision!.id, extra: extra);
        }
      }
      if (!mounted) return;
      final pendientesTrasSync = OfflineStore.pendingCount.value;
      final msg = pendientesTrasSync == 0
          ? 'Revisión finalizada y sincronizada'
          : 'Revisión guardada; se enviará al recuperar la conexión';
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
      // Ya en el servidor: se puede pedir el informe impreso en la base.
      if (pendientesTrasSync == 0) await _ofrecerImprimir();
      if (!mounted) return;
      Navigator.of(context).popUntil((r) => r.isFirst);
    } finally {
      if (mounted) setState(() => _finalizando = false);
    }
  }

  /// «Revisión guardada»: imprimir el informe en el PC de la base o seguir.
  Future<void> _ofrecerImprimir() async {
    final rev = _revision;
    if (rev == null) return;
    final imprimir = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Revisión guardada'),
        content: const Text('¿Quieres el informe de esta revisión en papel?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Siguiente vehículo')),
          FilledButton.icon(
            onPressed: () => Navigator.pop(ctx, true),
            icon: const Icon(Icons.print),
            label: const Text('Imprimir en la base'),
          ),
        ],
      ),
    );
    if (imprimir != true || !mounted) return;
    await imprimirEnLaBase(context, (id) => ImpresionService.imprimirRevision(id, rev.id));
  }

  /// Informa o corrige los km de esta revisión. Se guardan en la revisión y en
  /// la ficha del vehículo, para que la siguiente parta de ahí.
  Future<void> _editarKm() async {
    final rev = _revision;
    final v = await pedirKmVehiculo(context,
        matricula: widget.vehiculo.matricula, actual: _kmRevision.round());
    if (v == null || !mounted) return;
    setState(() => _kmRevision = v);
    try {
      if (rev != null) await TyreControlApi.actualizarKmRevision(rev.id, v);
      await TyreControlApi.actualizarKmVehiculo(widget.vehiculo.id, v, origen: 'manual');
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('No se han podido guardar los km: $e'), backgroundColor: AppColors.danger));
      }
    }
  }

  /// Completa la ficha del vehículo sin salir de la revisión.
  ///
  /// Al volver se recarga: si ya tiene tipo y plano, la revisión arranca sola
  /// y el técnico sigue donde estaba. El inventario inicial va dentro de ese
  /// mismo recorrido, así que las gomas que ya lleva montadas quedan apuntadas
  /// como lo que son —ya estaban ahí— y no como un montaje de hoy.
  Future<void> _configurarVehiculo() async {
    await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => AltaOperativaScreen(
          vehiculoId: widget.vehiculo.id,
          matricula: widget.vehiculo.matricula,
          tipoIdActual: _tipoId,
        ),
      ),
    );
    if (!mounted) return;
    // El tipo se vuelve a leer de la base: lo que trajo el constructor es de
    // antes de configurar y seguiría diciendo que no hay ninguno.
    try {
      final v = await TyreControlApi.obtenerVehiculoCompleto(widget.vehiculo.id);
      _tipoId = v?['tipo_vehiculo_id'] as String?;
    } catch (_) {
      // Si no se puede releer, _cargar() enseñará el mismo aviso y el botón
      // sigue ahí: se vuelve a intentar. No se borra lo que ya se sabía.
    }
    if (!mounted) return;
    await _cargar();
  }

  /// Los km de hoy que ya trae la pantalla anterior, y de dónde salieron.
  ({num? km, String origen}) get _kmPrevios {
    final lectura = widget.lecturaKm;
    final kmTel = lecturaSigueValiendo(lectura) ? (lectura!['km'] as num?) : null;
    if (kmTel != null) return (km: kmTel, origen: 'telematica');
    return (km: widget.kmManual, origen: 'manual');
  }

  /// Primera revisión de un vehículo sin tipo: tipo, uso, ejes y las ruedas
  /// que lleva. Al terminar ya tiene su primera revisión y aquí no queda nada
  /// que hacer, así que se cierra esta pantalla también.
  Future<void> _empezarPrimeraRevision() async {
    final km = _kmPrevios;
    final hecha = await Navigator.of(context).push<bool>(MaterialPageRoute(
      builder: (_) => PrimeraRevisionTipoScreen(
        vehiculoId: widget.vehiculo.id,
        matricula: widget.vehiculo.matricula,
        empresaId: widget.vehiculo.empresaId,
        km: km.km,
        origenKm: km.origen,
      ),
    ));
    if (!mounted) return;
    if (hecha == true) {
      Navigator.of(context).pop(true);
      return;
    }
    // Se quedó a medias: si ya tiene tipo, al recargar sale lo que haya.
    try {
      final v = await TyreControlApi.obtenerVehiculoCompleto(widget.vehiculo.id);
      _tipoId = v?['tipo_vehiculo_id'] as String?;
    } catch (_) {}
    if (mounted) await _cargar();
  }

  @override
  Widget build(BuildContext context) {
    if (_cargando) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    // Sin tipo no hay plano: en vez de un error, su primera revisión.
    if (_error != null && _faltaFicha && _tipoId == null) {
      return AvisoPrimeraRevision(
        matricula: widget.vehiculo.matricula,
        numeroUnidad: widget.vehiculo.numeroUnidad,
        empresa: widget.vehiculo.empresa?.nombre,
        km: _kmPrevios.km,
        onEmpezar: _empezarPrimeraRevision,
        onAhoraNo: () => Navigator.of(context).pop(),
      );
    }
    if (_error != null) {
      return Scaffold(
        appBar: AppBar(title: const Text('Revisión')),
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              Text(_error!, textAlign: TextAlign.center),
              // Sin esto, el técnico se queda delante del camión con un
              // mensaje y ninguna salida: tenía que volver a oficina para que
              // alguien tocara la ficha. La ficha se puede completar aquí.
              if (_faltaFicha) ...[
                const SizedBox(height: 10),
                const Text(
                  'Puedes completarlo ahora y seguir con la revisión.',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: AppColors.textSecondary),
                ),
                const SizedBox(height: 20),
                SizedBox(
                  height: 56,
                  child: FilledButton.icon(
                    onPressed: _configurarVehiculo,
                    icon: const Icon(Icons.build_outlined),
                    label: const Text('Configurar vehículo',
                        style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
                  ),
                ),
              ],
            ]),
          ),
        ),
      );
    }

    final estados = {for (final p in _posiciones) p.id: _statusDe(p)};
    final actual = _posiciones.isEmpty ? null : _posiciones[_index];

    // Obligatoria: el botón de atrás no la abandona. Sale al finalizarla.
    return PopScope(
      canPop: !widget.obligatoria,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) return;
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
            content: Text('Termina la revisión de todas las ruedas para cerrar el trabajo.')));
      },
      child: Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(widget.vehiculo.matricula, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
            Row(children: [
              Flexible(
                child: Text(widget.vehiculo.empresa?.nombre ?? '',
                    maxLines: 1, overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontSize: 12, color: AppColors.textSecondary)),
              ),
              const Text(' · ', style: TextStyle(fontSize: 12, color: AppColors.textSecondary)),
              // Sin plataforma se puede tocar para informarlos o corregirlos:
              // vale también para una revisión arrastrada que se creó sin km.
              ChipKmVehiculo(
                km: _kmRevision,
                automaticos: widget.vehiculo.kmAutomaticos,
                onEditar: _editarKm,
              ),
            ]),
          ],
        ),
        actions: [if (_pausas != null) BotonPausa(controller: _pausas!)],
      ),
      body: _conPausa(Column(
        children: [
          _SondaBar(
            sonda: _sonda,
            medidas: _posiciones.where((p) => _completo(_detalles[p.id])).length,
            total: _posiciones.length,
            modoRuta: _modoRuta,
            onModoRuta: (v) => setState(() => _modoRuta = v),
            onConectar: _conectarSonda,
          ),
          if (_llantaSensorFalta?.algo == true) _AvisoFaltaFicha(falta: _llantaSensorFalta!),
          Expanded(
            child: _imagenChasis != null
                ? Padding(
                    padding: const EdgeInsets.all(6),
                    child: VehicleLayoutImage(
                      imagenUrl: _imagenChasis!,
                      posiciones: _posiciones,
                      montajePorPosicion: _montajePorPosicion,
                      detalles: _detalles,
                      estados: estados,
                      ultimas: _ultimasMed,
                      seleccionadaId: actual?.id,
                      liveProf: _liveProf,
                      livePres: _livePres,
                      onTap: _abrirNeumatico,
                    ),
                  )
                : SingleChildScrollView(
                    padding: const EdgeInsets.all(16),
                    child: VehicleSchema(
                      posiciones: _posiciones,
                      estados: estados,
                      seleccionadaId: actual?.id,
                      onTap: _abrirNeumatico,
                    ),
                  ),
          ),
          _PanelInferior(
            actual: actual,
            index: _index,
            total: _posiciones.length,
            sondaLista: _sonda.conectada && _modoRuta,
            liveProf: _liveProf,
            livePres: _livePres,
            pendientes: _posiciones.where((p) => !_completo(_detalles[p.id])).length,
            finalizando: _finalizando,
            onAnterior: _index > 0 ? () => _irA(_index - 1) : null,
            onSaltar: _index < _posiciones.length - 1 ? _saltar : null,
            onRevisar: actual == null ? null : () => _abrirNeumatico(actual),
            // Con medición doble, "Finalizar" enseña antes el resultado de
            // todas las ruedas; desde ahí se cierra.
            onFinalizar: _doble ? _mostrarResultado : _finalizarConAviso,
            doble: _ruedaEnRafaga,
            bandaInterior: _liveInt,
            onSaltarBanda: _liveInt != null ? _cerrarConUnaBanda : null,
            onIncidencia: _abrirIncidencias,
          ),
        ],
      )),
    ));
  }

  /// Cubre el body con el overlay de pausa cuando el trabajo está pausado.
  Widget _conPausa(Widget child) =>
      _pausas == null ? child : PausaOverlay(controller: _pausas!, child: child);
}

// ── Barra de estado de la sonda ────────────────────────────────
/// «A este vehículo le falta la llanta / el sensor»: se pregunta al cerrar.
class _AvisoFaltaFicha extends StatelessWidget {
  final FaltaFicha falta;
  const _AvisoFaltaFicha({required this.falta});

  @override
  Widget build(BuildContext context) {
    final que = [
      if (falta.llanta) 'la llanta',
      if (falta.sensor) 'el sensor de presión',
    ].join(' y ');
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.fromLTRB(10, 6, 10, 0),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: AppColors.warning.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppColors.warning.withValues(alpha: 0.5)),
      ),
      child: Text('A este vehículo le falta $que. Fíjate al pasar por las ruedas: te lo preguntamos al cerrar.',
          style: const TextStyle(color: AppColors.warning, fontSize: 13)),
    );
  }
}

class _SondaBar extends StatelessWidget {
  final ProbeSession sonda;
  final int medidas;
  final int total;
  final bool modoRuta;
  final ValueChanged<bool> onModoRuta;
  final VoidCallback onConectar;

  const _SondaBar({
    required this.sonda,
    required this.medidas,
    required this.total,
    required this.modoRuta,
    required this.onModoRuta,
    required this.onConectar,
  });

  @override
  Widget build(BuildContext context) {
    final conectada = sonda.conectada;
    final texto = conectada
        ? 'Sonda ${sonda.nombre}${sonda.bateria != null ? ' · ${sonda.bateria}V' : ''}'
        : (sonda.conectando ? 'Conectando sonda…' : 'Sonda sin conectar');

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      decoration: const BoxDecoration(
        color: AppColors.surface,
        border: Border(bottom: BorderSide(color: AppColors.cardBorder)),
      ),
      child: Row(
        children: [
          Icon(
            conectada ? Icons.bluetooth_connected : Icons.bluetooth_disabled,
            size: 20,
            color: conectada ? AppColors.success : AppColors.textSecondary,
          ),
          const SizedBox(width: 8),
          Expanded(child: Text(texto, style: const TextStyle(fontSize: 13, color: AppColors.textSecondary), overflow: TextOverflow.ellipsis)),
          Text('$medidas/$total', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: AppColors.textPrimary)),
          const SizedBox(width: 8),
          if (conectada)
            Row(
              children: [
                const Text('Ruta', style: TextStyle(fontSize: 12, color: AppColors.textSecondary)),
                Switch(value: modoRuta, onChanged: onModoRuta),
              ],
            )
          else
            TextButton(
              onPressed: sonda.conectando ? null : onConectar,
              child: const Text('Conectar'),
            ),
        ],
      ),
    );
  }
}

// ── Panel inferior: guia de la posicion activa + acciones ──────
class _PanelInferior extends StatelessWidget {
  final PosicionVehiculo? actual;
  final int index;
  final int total;
  final bool sondaLista;
  final double? liveProf;
  final double? livePres;
  final int pendientes;
  final bool finalizando;
  final VoidCallback? onAnterior;
  final VoidCallback? onSaltar;
  final VoidCallback? onRevisar;
  final VoidCallback onFinalizar;
  final VoidCallback onIncidencia;
  /// Ráfaga de medición doble activa (sonda + ruta + empresa con doble).
  final bool doble;
  /// Banda interior ya leída de la rueda activa (esperando la exterior).
  final double? bandaInterior;
  final VoidCallback? onSaltarBanda;

  const _PanelInferior({
    required this.actual,
    required this.index,
    required this.total,
    required this.sondaLista,
    required this.liveProf,
    required this.livePres,
    required this.pendientes,
    required this.finalizando,
    required this.onAnterior,
    required this.onSaltar,
    required this.onRevisar,
    required this.onFinalizar,
    required this.onIncidencia,
    this.doble = false,
    this.bandaInterior,
    this.onSaltarBanda,
  });

  @override
  Widget build(BuildContext context) {
    // En una pantalla baja cada punto que ocupan los botones se lo quitan al
    // plano: el aviso de lo que queda va en la misma línea que la posición y
    // el relleno se queda en lo justo.
    // SafeArea: con la barra de Android a la vista (tablets Samsung), los
    // botones de «Finalizar» quedaban debajo de ella.
    return SafeArea(
      top: false,
      child: Container(
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 10),
      decoration: const BoxDecoration(border: Border(top: BorderSide(color: AppColors.cardBorder))),
      child: Column(
        children: [
          if (actual != null)
            Text.rich(
              TextSpan(children: [
                TextSpan(text: '${actual!.nombre ?? actual!.codigoPosicion} (${index + 1} de $total)'),
                if (pendientes > 0)
                  TextSpan(
                    text: '  ·  ${pendientes == 1 ? 'queda 1' : 'quedan $pendientes'} sin medir',
                    style: const TextStyle(color: AppColors.warning, fontWeight: FontWeight.w600),
                  ),
              ]),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              textAlign: TextAlign.center,
              style: const TextStyle(color: AppColors.textSecondary, fontSize: 13),
            )
          else if (pendientes > 0)
            Text(
              'Quedan $pendientes ${pendientes == 1 ? 'posición' : 'posiciones'} sin medir',
              style: const TextStyle(color: AppColors.warning, fontSize: 12, fontWeight: FontWeight.w600),
              textAlign: TextAlign.center,
            ),
          if (sondaLista) ...[
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
              decoration: BoxDecoration(
                color: AppColors.surfaceVariant,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: AppColors.cardBorder),
              ),
              child: doble
                  ? Row(
                      mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                      children: [
                        _LiveValor(
                          icon: bandaInterior == null ? Icons.radio_button_checked : Icons.check_circle,
                          label: 'Banda interior',
                          valor: bandaInterior != null ? '${bandaInterior!.toStringAsFixed(1)} mm' : '— mm',
                        ),
                        _LiveValor(
                          icon: bandaInterior == null ? Icons.radio_button_unchecked : Icons.radio_button_checked,
                          label: 'Banda exterior',
                          valor: bandaInterior != null && liveProf != null ? '${liveProf!.toStringAsFixed(1)} mm' : '— mm',
                        ),
                        _LiveValor(icon: Icons.speed, label: 'Presión', valor: livePres != null ? '${livePres!.toStringAsFixed(1)} bar' : '— bar'),
                      ],
                    )
                  : Row(
                      mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                      children: [
                        _LiveValor(icon: Icons.straighten, label: 'Profundidad', valor: liveProf != null ? '${liveProf!.toStringAsFixed(1)} mm' : '— mm'),
                        _LiveValor(icon: Icons.speed, label: 'Presión', valor: livePres != null ? '${livePres!.toStringAsFixed(1)} bar' : '— bar'),
                      ],
                    ),
            ),
            const SizedBox(height: 6),
            if (doble)
              Row(
                children: [
                  Expanded(
                    child: Text(
                      bandaInterior == null
                          ? '▶ Apoya la sonda en la banda INTERIOR'
                          : '▶ Ahora la banda EXTERIOR (dos pitidos = rueda hecha)',
                      style: const TextStyle(color: AppColors.primary, fontSize: 13, fontWeight: FontWeight.w700),
                    ),
                  ),
                  if (onSaltarBanda != null)
                    TextButton(onPressed: onSaltarBanda, child: const Text('Saltar banda')),
                ],
              )
            else
              const Text('Apoya la sonda: si la rueda lleva RFID, se selecciona sola.', style: TextStyle(color: AppColors.textHint, fontSize: 12)),
          ],
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: onAnterior,
                  icon: const Icon(Icons.arrow_back),
                  label: const Text('Anterior'),
                ),
              ),
              const SizedBox(width: 8),
              if (onSaltar != null) ...[
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: onSaltar,
                    icon: const Icon(Icons.skip_next),
                    label: const Text('Saltar'),
                  ),
                ),
                const SizedBox(width: 8),
              ],
              Expanded(
                child: ElevatedButton.icon(
                  onPressed: onRevisar,
                  icon: const Icon(Icons.build_circle_outlined),
                  label: const Text('Revisar'),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: ElevatedButton.icon(
                  onPressed: finalizando ? null : onFinalizar,
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppColors.success,
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(vertical: 14),
                  ),
                  icon: finalizando
                      ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                      : const Icon(Icons.check_circle),
                  label: const Text('Finalizar revisión'),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: ElevatedButton.icon(
                  onPressed: finalizando ? null : onIncidencia,
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppColors.warning,
                    foregroundColor: AppColors.background,
                    padding: const EdgeInsets.symmetric(vertical: 14),
                  ),
                  icon: const Icon(Icons.warning_amber),
                  label: const Text('Con incidencia'),
                ),
              ),
            ],
          ),
        ],
      ),
      ),
    );
  }
}

class _LiveValor extends StatelessWidget {
  final IconData icon;
  final String label;
  final String valor;
  const _LiveValor({required this.icon, required this.label, required this.valor});

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Row(
          children: [
            Icon(icon, size: 14, color: AppColors.textSecondary),
            const SizedBox(width: 4),
            Text(label, style: const TextStyle(color: AppColors.textSecondary, fontSize: 11)),
          ],
        ),
        const SizedBox(height: 2),
        Text(valor, style: const TextStyle(color: AppColors.textPrimary, fontSize: 20, fontWeight: FontWeight.bold)),
      ],
    );
  }
}

// ── Resultado de la medición doble: todas las ruedas de un vistazo ──
//
// Devuelve 'finalizar', 'incidencia', 'remedir:<posicionId>' o null (seguir).
class _ResultadoMedicion extends StatelessWidget {
  final List<PosicionVehiculo> posiciones;
  final Map<String, RevisionDetalleDraft> detalles;
  final double? deltaIrregular;
  final TireStatus Function(PosicionVehiculo) estadoDe;

  const _ResultadoMedicion({
    required this.posiciones,
    required this.detalles,
    required this.deltaIrregular,
    required this.estadoDe,
  });

  static String _mm(double? v) => v == null ? '—' : v.toStringAsFixed(1).replaceAll('.', ',');

  @override
  Widget build(BuildContext context) {
    // Agrupadas por eje (los sin eje, al final), y dentro de cada eje en el
    // orden del plano.
    final porEje = <int?, List<PosicionVehiculo>>{};
    for (final p in posiciones) {
      porEje.putIfAbsent(p.eje, () => []).add(p);
    }
    final ejes = porEje.keys.toList()
      ..sort((a, b) => (a ?? 999).compareTo(b ?? 999));
    for (final l in porEje.values) {
      l.sort((a, b) => a.ordenVisual.compareTo(b.ordenVisual));
    }

    final medidas = posiciones.where((p) => estadoDe(p) != TireStatus.pendiente).length;
    final graves = posiciones.where((p) => estadoDe(p) == TireStatus.grave).length;

    return SafeArea(
      child: DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.92,
        maxChildSize: 0.95,
        builder: (ctx, scroll) => Column(
          children: [
            const SizedBox(height: 8),
            Container(width: 40, height: 4, decoration: BoxDecoration(color: AppColors.cardBorder, borderRadius: BorderRadius.circular(2))),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
              child: Row(
                children: [
                  const Expanded(
                    child: Text('Resultado de la revisión', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: AppColors.textPrimary)),
                  ),
                  Text('$medidas de ${posiciones.length} medidas',
                      style: TextStyle(fontSize: 13, color: medidas < posiciones.length ? AppColors.warning : AppColors.textSecondary)),
                ],
              ),
            ),
            const Padding(
              padding: EdgeInsets.symmetric(horizontal: 16),
              child: Text('La cifra grande es la mínima de las dos bandas: la que manda. Toca una rueda para volver a medirla.',
                  style: TextStyle(fontSize: 12, color: AppColors.textHint)),
            ),
            Expanded(
              child: ListView(
                controller: scroll,
                padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
                children: [
                  for (final eje in ejes) ...[
                    Padding(
                      padding: const EdgeInsets.fromLTRB(4, 10, 4, 6),
                      child: Text(eje == null ? 'OTRAS POSICIONES' : 'EJE $eje',
                          style: const TextStyle(fontSize: 11, letterSpacing: 1.2, fontWeight: FontWeight.w700, color: AppColors.textSecondary)),
                    ),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        for (final p in porEje[eje]!)
                          _TarjetaRueda(
                            posicion: p,
                            draft: detalles[p.id],
                            estado: estadoDe(p),
                            irregular: detalles[p.id]?.desgasteIrregular(deltaIrregular) ?? false,
                            mm: _mm,
                            onTap: () => Navigator.pop(context, 'remedir:${p.id}'),
                          ),
                      ],
                    ),
                  ],
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 4, 12, 12),
              child: Column(
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton(
                          onPressed: () => Navigator.pop(context),
                          child: const Text('Seguir midiendo'),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: OutlinedButton(
                          style: OutlinedButton.styleFrom(foregroundColor: AppColors.warning),
                          onPressed: () => Navigator.pop(context, 'incidencia'),
                          child: Text(graves > 0 ? '⚠ Con incidencia ($graves)' : '⚠ Con incidencia'),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  SizedBox(
                    width: double.infinity,
                    child: ElevatedButton.icon(
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppColors.success,
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(vertical: 14),
                      ),
                      onPressed: () => Navigator.pop(context, 'finalizar'),
                      icon: const Icon(Icons.check_circle),
                      label: const Text('Finalizar revisión'),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _TarjetaRueda extends StatelessWidget {
  final PosicionVehiculo posicion;
  final RevisionDetalleDraft? draft;
  final TireStatus estado;
  final bool irregular;
  final String Function(double?) mm;
  final VoidCallback onTap;

  const _TarjetaRueda({
    required this.posicion,
    required this.draft,
    required this.estado,
    required this.irregular,
    required this.mm,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final d = draft;
    final color = tireStatusColor(estado);
    final sinMedir = estado == TireStatus.pendiente;
    final noAcc = d != null && (d.noAccesible || d.neumaticoAusente);
    final hayBandas = d?.profundidadIntMm != null || d?.profundidadExtMm != null;

    String? aviso;
    Color avisoColor = AppColors.warning;
    if (estado == TireStatus.grave) {
      aviso = '⛔ Bajo mínimo';
      avisoColor = AppColors.danger;
    } else if (irregular) {
      aviso = '⚠ Desgaste irregular · Δ ${mm(d?.deltaBandas)} mm';
    } else if (hayBandas && (d?.profundidadIntMm == null || d?.profundidadExtMm == null)) {
      aviso = 'Una sola banda';
      avisoColor = AppColors.textHint;
    }

    return SizedBox(
      width: (MediaQuery.of(context).size.width - 24 - 8) / 2,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Container(
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(
            color: AppColors.surfaceVariant,
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: sinMedir ? AppColors.cardBorder : color.withValues(alpha: 0.7), width: sinMedir ? 1 : 1.5),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(posicion.nombre ?? posicion.codigoPosicion,
                  maxLines: 1, overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: AppColors.textPrimary)),
              const SizedBox(height: 4),
              if (sinMedir)
                const Text('Sin medir', style: TextStyle(fontSize: 15, color: AppColors.warning, fontWeight: FontWeight.w700))
              else if (noAcc)
                Text(d.neumaticoAusente ? 'Sin neumático' : 'No accesible',
                    style: const TextStyle(fontSize: 14, color: AppColors.textSecondary))
              else
                Row(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    if (hayBandas)
                      Expanded(
                        child: Text('INT ${mm(d?.profundidadIntMm)}\nEXT ${mm(d?.profundidadExtMm)}',
                            style: const TextStyle(fontSize: 11.5, height: 1.35, color: AppColors.textSecondary)),
                      )
                    else
                      const Spacer(),
                    Text(mm(d?.profundidadMm),
                        style: TextStyle(fontSize: 24, fontWeight: FontWeight.w900, color: color)),
                    const Text(' mm', style: TextStyle(fontSize: 11, color: AppColors.textSecondary)),
                  ],
                ),
              if (!sinMedir && !noAcc && d?.presionBar != null)
                Text('${d!.presionBar!.toStringAsFixed(1).replaceAll('.', ',')} bar',
                    style: const TextStyle(fontSize: 11, color: AppColors.textSecondary)),
              if (aviso != null)
                Padding(
                  padding: const EdgeInsets.only(top: 3),
                  child: Text(aviso, style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: avisoColor)),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
