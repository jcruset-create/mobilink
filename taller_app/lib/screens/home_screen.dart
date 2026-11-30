import 'dart:async';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../avisos.dart';
import '../models/job.dart';
import '../nombres.dart';
import '../services/api_service.dart';
import '../services/biometria.dart';
import '../services/offline_store.dart';
import '../services/preferencias.dart';
import '../services/push.dart';
import '../theme.dart';
import '../widgets/bloqueo_inactividad.dart';
import '../widgets/boton_pausa.dart';
import '../widgets/version_app.dart';
import '../workshops.dart';
import 'aviso_screen.dart';
import 'login_screen.dart';
import 'task_detail_screen.dart';
import 'create_task_screen.dart';
import 'citas_recepcion_screen.dart';

class HomeScreen extends StatefulWidget {
  final ApiService api;
  final bool esSupervisor;
  const HomeScreen({super.key, required this.api, required this.esSupervisor});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> with WidgetsBindingObserver {
  List<Job> _jobs = [];

  // ── Avisos: trabajo nuevo y mensajes de la oficina ──
  Timer? _timerAvisos;
  StreamSubscription<Map<String, dynamic>>? _subPush;
  List<MensajeApp> _mensajes = [];
  final Set<int> _mensajesEnsenados = {};
  bool _avisando = false;
  bool _loading = true;
  String? _error;
  String _tallerFilter = 'all'; // 'all' | id de taller
  Job? _seleccionado; // panel derecho en tablet

  @override
  void initState() {
    super.initState();
    _load();
    _cargarBiometria();
    WidgetsBinding.instance.addObserver(this);
    _iniciarAvisos();
  }

  @override
  void dispose() {
    _timerAvisos?.cancel();
    _subPush?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Al volver a la app, lo que haya llegado mientras tanto.
    if (state == AppLifecycleState.resumed) _comprobarAvisos();
  }

  /// Avisos: se pregunta al servidor cada 15 segundos (y al volver a la app,
  /// y al llegar un push). Con push configurado suena también con la app
  /// cerrada; sin él, mientras está abierta.
  void _iniciarAvisos() {
    Future<void>.delayed(const Duration(seconds: 2), _comprobarAvisos);
    _timerAvisos = Timer.periodic(const Duration(seconds: 15), (_) => _comprobarAvisos());
    Push.init().then((_) {
      final t = Push.token;
      if (t != null) widget.api.registrarTokenPush(t);
    });
    _subPush = Push.eventos.listen((_) => _comprobarAvisos());
  }

  String get _claveVistos => 'avisos_trabajos_vistos_${normalizaNombre(widget.api.techName)}';

  Future<void> _comprobarAvisos() async {
    if (_avisando || !mounted) return;
    _avisando = true;
    try {
      // 1) Trabajos nuevos.
      List<Job>? jobs;
      try {
        jobs = await widget.api.getJobs();
      } catch (_) {
        jobs = null;
      }
      if (jobs != null && mounted) {
        setState(() => _jobs = jobs!);
        final prefs = await SharedPreferences.getInstance();
        final guardados = prefs.getStringList(_claveVistos);
        final vistos = (guardados ?? <String>[]).toSet();
        final mios = jobs.where((j) => j.isActive && estaAsignado(j.assignedNames, widget.api.techName));
        if (guardados == null) {
          // Primera vez en este móvil: lo que ya tiene no es nuevo, y la
          // oficina lo da por visto.
          await prefs.setStringList(_claveVistos, mios.map(claveDeTrabajo).toList());
          for (final j in mios) {
            widget.api.marcarTrabajoVisto(j.id);
          }
        } else {
          for (final j in trabajosNuevos(vistos, jobs, widget.api.techName)) {
            if (!mounted) return;
            vistos.add(claveDeTrabajo(j));
            final lista = vistos.toList();
            await prefs.setStringList(_claveVistos, lista.length > 200 ? lista.sublist(lista.length - 200) : lista);
            final papel = papelEnTrabajo(j, widget.api.techName);
            final otros = companeros(j, widget.api.techName);
            // Suena como alarma hasta pulsar «Ver la tarea»: no hay «Más tarde».
            await Navigator.of(context).push<bool>(MaterialPageRoute(
              fullscreenDialog: true,
              builder: (_) => AvisoScreen(
                tipo: TipoAviso.trabajo,
                titulo: 'TRABAJO NUEVO',
                matricula: j.plate,
                texto: [if (j.reason.isNotEmpty) j.reason.split('.').first, if (j.customerName.isNotEmpty) j.customerName]
                    .join(' · '),
                detalle: 'Eres $papel${otros.isEmpty ? '' : ' · ${papel == 'Responsable' ? 'Apoyo' : 'Con'}: ${otros.join(', ')}'}',
                botonPrincipal: 'Ver la tarea',
              ),
            ));
            // La oficina queda informada y deja de repetirse el aviso.
            final avisada = await widget.api.marcarTrabajoVisto(j.id);
            if (mounted && avisada) {
              ScaffoldMessenger.of(context).showSnackBar(
                SnackBar(content: Text('✓ Visto ${j.plate}: la oficina ya lo sabe')),
              );
            }
            if (mounted) {
              final changed = await Navigator.of(context).push<bool>(MaterialPageRoute(
                builder: (_) => TaskDetailScreen(api: widget.api, job: j, esSupervisor: widget.esSupervisor),
              ));
              if (changed == true) _load();
            }
          }
        }
      }

      // 2) Mensajes de la oficina.
      final mensajes = await widget.api.getMensajes();
      if (mensajes != null && mounted) {
        setState(() => _mensajes = mensajes);
        for (final m in mensajesPorAvisar(mensajes, _mensajesEnsenados)) {
          if (!mounted) return;
          _mensajesEnsenados.add(m.id);
          final ok = await Navigator.of(context).push<bool>(MaterialPageRoute(
            fullscreenDialog: true,
            builder: (_) => AvisoScreen(
              tipo: m.urgente ? TipoAviso.urgente : TipoAviso.mensaje,
              titulo: m.urgente ? 'URGENTE · ${m.autor}' : 'Mensaje de ${m.autor}',
              texto: m.texto,
              botonPrincipal: m.urgente ? 'Recibido' : 'Leído',
              botonSecundario: m.urgente ? null : 'Más tarde',
            ),
          ));
          if (ok == true) await _marcarLeido(m);
        }
      }
    } finally {
      _avisando = false;
    }
  }

  Future<void> _marcarLeido(MensajeApp m) async {
    final ok = await widget.api.marcarMensajeLeido(m.id);
    if (!ok || !mounted) return;
    setState(() {
      _mensajes = _mensajes.map((x) => x.id == m.id ? x.leidoAhora() : x).toList();
    });
  }

  int get _sinLeer => _mensajes.where((m) => !m.leido).length;

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final jobs = await widget.api.getJobs();
      if (!mounted) return;
      setState(() {
        _jobs = jobs;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  /// Face ID / huella: si hay sensor, si está activado y cómo se llama.
  bool _bioDisponible = false;
  bool _bioActivada = false;
  String _bioNombre = 'Face ID';

  Future<void> _cargarBiometria() async {
    final disponible = await Biometria.disponible();
    final activada = await Preferencias.biometriaActivada();
    final nombre = await Biometria.nombre();
    if (!mounted) return;
    setState(() {
      _bioDisponible = disponible;
      _bioActivada = activada;
      _bioNombre = nombre;
    });
  }

  /// Activar exige identificarse en el momento; desactivar no pide nada.
  Future<void> _cambiarBiometria() async {
    final activar = !_bioActivada;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        icon: const Icon(Icons.fingerprint, color: AppColors.primary),
        title: Text(activar ? '¿Entrar con $_bioNombre?' : '¿Dejar de usar $_bioNombre?'),
        content: Text(activar
            ? 'Al abrir la app y al desbloquearla se pedirá $_bioNombre en vez del PIN.'
            : 'Volverás a entrar eligiendo el nombre y escribiendo el PIN.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancelar')),
          FilledButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: Text(activar ? 'Activar' : 'Desactivar')),
        ],
      ),
    );
    if (ok != true) return;
    if (activar && !await Biometria.autenticar('Activa el acceso con $_bioNombre')) return;
    await Preferencias.activarBiometria(activar);
    if (!mounted) return;
    setState(() => _bioActivada = activar);
  }

  Future<void> _logout() async {
    await Preferencias.borrarSesion();
    await Preferencias.olvidarBiometria();
    if (!mounted) return;
    Navigator.of(context).pushReplacement(
      MaterialPageRoute(builder: (_) => const LoginScreen()),
    );
  }

  // Comparación tolerante: el backend ya filtra, pero aquí se volvía a filtrar
  // con igualdad exacta y un acento bastaba para dejar la lista vacía.
  List<Job> get _misTareas => _jobs
      .where((j) => estaAsignado(j.assignedNames, widget.api.techName) && !j.isClosed)
      .toList();

  List<Job> get _gestionJobs => _tallerFilter == 'all'
      ? _jobs
      : _jobs.where((j) => j.workshopId == _tallerFilter).toList();

  @override
  Widget build(BuildContext context) {
    final tabs = <Tab>[
      const Tab(text: 'Mis tareas'),
      // Recepción la ve cualquier operario, no sólo el supervisor: el que
      // recibe el coche en el patio normalmente no lo es.
      const Tab(text: 'Recepción'),
      // Los mensajes de la oficina, con cuántos hay sin leer.
      Tab(
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text('Mensajes'),
            if (_sinLeer > 0) ...[
              const SizedBox(width: 6),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                decoration: BoxDecoration(color: AppColors.primary, borderRadius: BorderRadius.circular(10)),
                child: Text('$_sinLeer', style: const TextStyle(fontSize: 11, color: Colors.white, fontWeight: FontWeight.bold)),
              ),
            ],
          ],
        ),
      ),
      if (widget.esSupervisor) const Tab(text: 'Gestión'),
    ];

    // A partir de ~900 px (tablet en horizontal) la lista y el detalle caben a
    // la vez: el técnico deja de perder el contexto cada vez que abre una
    // tarea, que es el gesto que más repite en el puesto.
    final anchoTablet = MediaQuery.of(context).size.width >= 900;

    return BloqueoInactividad(
      api: widget.api,
      limite: Duration(minutes: widget.api.bloqueoInactividadMin),
      child: DefaultTabController(
      length: tabs.length,
      child: Scaffold(
        appBar: AppBar(
          // El logotipo en la cabecera, no el rótulo. Va limitado en alto:
          // la barra mide 56 y el dibujo es dos veces y media más ancho que
          // alto, así que a 30 deja sitio de sobra para los tres botones de
          // la derecha incluso en un móvil estrecho.
          title: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Image.asset(
                'assets/logo-workplanner.png',
                height: 30,
                fit: BoxFit.contain,
                errorBuilder: (_, __, ___) => const Text('WorkPlanner Taller'),
              ),
              // La versión instalada, para saber de un vistazo si la tablet
              // está al día.
              const VersionApp(tamano: 10),
            ],
          ),
          actions: [
            if (_bioDisponible)
              IconButton(
                icon: Icon(Icons.fingerprint,
                    color: _bioActivada ? Colors.greenAccent : null),
                tooltip: _bioActivada
                    ? 'Entrando con $_bioNombre (pulsa para desactivar)'
                    : 'Entrar con $_bioNombre',
                onPressed: _cambiarBiometria,
              ),
            BotonPausa(api: widget.api),
            IconButton(icon: const Icon(Icons.refresh), onPressed: _load),
            IconButton(icon: const Icon(Icons.logout), onPressed: _logout),
          ],
          bottom: TabBar(
            tabs: tabs,
            indicatorColor: AppColors.primary,
            labelColor: Colors.white,
            unselectedLabelColor: AppColors.textMuted,
          ),
        ),
        floatingActionButton: widget.esSupervisor
            ? FloatingActionButton.extended(
                backgroundColor: AppColors.primary,
                icon: const Icon(Icons.add),
                label: const Text('Crear tarea'),
                onPressed: () async {
                  final created = await Navigator.of(context).push<bool>(
                    MaterialPageRoute(
                      builder: (_) => CreateTaskScreen(api: widget.api),
                    ),
                  );
                  if (created == true) _load();
                },
              )
            : null,
        body: Column(
          children: [
            _OfflineBanner(),
            Expanded(
              child: TabBarView(
                children: [
                  // El vacío dice de quién está hablando: si el nombre no es
                  // el esperado, el problema es el usuario con el que se ha
                  // entrado, no que falten tareas.
                  _panel(
                    _misTareas,
                    'No hay tareas asignadas a ${widget.api.techName}.\n'
                    'Si crees que deberías tener alguna, comprueba en oficina '
                    'que el trabajo está asignado a tu nombre.',
                    anchoTablet,
                  ),
                  _panelRecepcion(),
                  _panelMensajes(),
                  if (widget.esSupervisor) _buildGestion(anchoTablet),
                ],
              ),
            ),
          ],
        ),
      ),
      ),
    );
  }

  /// Pestaña de mensajes: el historial de lo que ha mandado la oficina.
  Widget _panelMensajes() {
    if (_mensajes.isEmpty) {
      return const Center(
        child: Padding(
          padding: EdgeInsets.all(24),
          child: Text(
            'No hay mensajes de la oficina.\nCuando llegue uno, sonará y saldrá en pantalla.',
            textAlign: TextAlign.center,
            style: TextStyle(color: AppColors.textMuted),
          ),
        ),
      );
    }
    String hora(int ms) {
      final d = DateTime.fromMillisecondsSinceEpoch(ms);
      final hoy = DateTime.now();
      final hh = '${d.hour.toString().padLeft(2, '0')}:${d.minute.toString().padLeft(2, '0')}';
      final mismoDia = d.year == hoy.year && d.month == hoy.month && d.day == hoy.day;
      return mismoDia ? hh : '${d.day}/${d.month} $hh';
    }

    return RefreshIndicator(
      onRefresh: _comprobarAvisos,
      child: ListView.separated(
        itemCount: _mensajes.length,
        separatorBuilder: (_, __) => const Divider(height: 1),
        itemBuilder: (_, i) {
          final m = _mensajes[i];
          return ListTile(
            tileColor: m.leido ? null : const Color(0x331E3A8A),
            leading: Text(m.urgente ? '🚨' : '✉️', style: const TextStyle(fontSize: 22)),
            title: Text(m.texto, style: TextStyle(fontWeight: m.leido ? FontWeight.normal : FontWeight.bold)),
            subtitle: Text(
              '${m.autor} · ${hora(m.createdAtMs)} · '
              '${m.leido ? (m.urgente ? 'Recibido ${hora(m.leidoAtMs!)}' : 'leído') : 'sin leer'}',
            ),
            trailing: m.leido
                ? null
                : TextButton(
                    onPressed: () => _marcarLeido(m),
                    child: Text(m.urgente ? 'Recibido' : 'Leído'),
                  ),
          );
        },
      ),
    );
  }

  /// Pestaña de recepción: una sola puerta a la pantalla de alta.
  ///
  /// La recepción no es una lista que consultar, es un gesto que se hace con
  /// el coche delante. Por eso aquí sólo hay el botón.
  Widget _panelRecepcion() {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.directions_car, size: 48, color: AppColors.textMuted),
            const SizedBox(height: 12),
            const Text(
              'Elige la cita del vehículo que acaba de entrar,\n'
              'o recíbelo sin cita si ha venido de improviso.',
              textAlign: TextAlign.center,
              style: TextStyle(color: AppColors.textMuted),
            ),
            const SizedBox(height: 20),
            FilledButton.icon(
              icon: const Icon(Icons.add),
              label: const Text('Recibir vehículo'),
              onPressed: () async {
                await Navigator.of(context).push<bool>(
                  MaterialPageRoute(
                    builder: (_) => CitasRecepcionScreen(api: widget.api),
                  ),
                );
              },
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildGestion(bool anchoTablet) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
          child: Row(
            children: [
              const Text('Taller:', style: TextStyle(color: AppColors.textMuted)),
              const SizedBox(width: 10),
              DropdownButton<String>(
                value: _tallerFilter,
                dropdownColor: AppColors.surface,
                underline: const SizedBox.shrink(),
                items: [
                  const DropdownMenuItem(value: 'all', child: Text('Todos')),
                  ...kWorkshops.map((w) => DropdownMenuItem(
                      value: w['id'], child: Text(w['label']!))),
                ],
                onChanged: (v) => setState(() => _tallerFilter = v ?? 'all'),
              ),
            ],
          ),
        ),
        Expanded(
          child: _panel(_gestionJobs, 'No hay trabajos en este taller.', anchoTablet),
        ),
      ],
    );
  }

  /// Lista sola (móvil) o lista + detalle (tablet en horizontal).
  Widget _panel(List<Job> jobs, String emptyMsg, bool anchoTablet) {
    if (!anchoTablet) return _buildList(jobs, emptyMsg);

    // Si el trabajo seleccionado ya no está en la lista (se ha cerrado, o ha
    // cambiado el filtro), se cae al primero en vez de dejar el panel colgado
    // enseñando algo que ya no existe.
    final seleccion = jobs.any((j) => j.id == _seleccionado?.id)
        ? jobs.firstWhere((j) => j.id == _seleccionado!.id)
        : (jobs.isNotEmpty ? jobs.first : null);

    return Row(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SizedBox(
          width: 380,
          child: _buildList(jobs, emptyMsg, seleccionado: seleccion),
        ),
        const VerticalDivider(width: 1, color: AppColors.border),
        Expanded(
          child: seleccion == null
              ? const _CenteredMessage(text: 'Selecciona una tarea de la lista.')
              : TaskDetailScreen(
                  // La key fuerza a reconstruir el detalle al cambiar de tarea:
                  // sin ella se quedarían las fotos y el estado de la anterior.
                  key: ValueKey(seleccion.id),
                  api: widget.api,
                  job: seleccion,
                  esSupervisor: widget.esSupervisor,
                  embebido: true,
                  onCambio: _load,
                ),
        ),
      ],
    );
  }

  Widget _buildList(List<Job> jobs, String emptyMsg, {Job? seleccionado}) {
    if (_loading) {
      return const Center(child: CircularProgressIndicator(color: AppColors.primary));
    }
    if (_error != null) {
      return _CenteredMessage(text: _error!, onRetry: _load);
    }
    return RefreshIndicator(
      color: AppColors.primary,
      onRefresh: _load,
      child: jobs.isEmpty
          ? ListView(children: [
              const SizedBox(height: 120),
              _CenteredMessage(text: emptyMsg),
            ])
          : ListView.builder(
              padding: const EdgeInsets.all(12),
              itemCount: jobs.length,
              itemBuilder: (_, i) => _JobCard(
                job: jobs[i],
                seleccionada: seleccionado?.id == jobs[i].id,
                onTap: () async {
                  if (seleccionado != null || MediaQuery.of(context).size.width >= 900) {
                    setState(() => _seleccionado = jobs[i]);
                    return;
                  }
                  final changed = await Navigator.of(context).push<bool>(
                    MaterialPageRoute(
                      builder: (_) => TaskDetailScreen(
                        api: widget.api,
                        job: jobs[i],
                        esSupervisor: widget.esSupervisor,
                      ),
                    ),
                  );
                  if (changed == true) _load();
                },
              ),
            ),
    );
  }
}

class _JobCard extends StatelessWidget {
  final Job job;
  final VoidCallback onTap;
  final bool seleccionada;
  const _JobCard({
    required this.job,
    required this.onTap,
    this.seleccionada = false,
  });

  @override
  Widget build(BuildContext context) {
    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      color: AppColors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: BorderSide(
          color: seleccionada ? AppColors.primary : AppColors.border,
          width: seleccionada ? 2 : 1,
        ),
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Text(
                    job.plate.isEmpty ? 'Sin matrícula' : job.plate,
                    style: const TextStyle(
                        fontSize: 17, fontWeight: FontWeight.bold),
                  ),
                  const SizedBox(width: 8),
                  if (job.urgent) _pill('Urgente', AppColors.primary),
                  const Spacer(),
                  _pill(statusLabel(job.status), statusColor(job.status)),
                ],
              ),
              const SizedBox(height: 6),
              Text('${job.area} · ${job.reason}',
                  style: const TextStyle(color: AppColors.textMuted)),
              if (job.assignedNames.isNotEmpty) ...[
                const SizedBox(height: 6),
                Row(children: [
                  const Icon(Icons.person, size: 15, color: AppColors.textMuted),
                  const SizedBox(width: 4),
                  Expanded(
                    child: Text(job.assignedNames.join(', '),
                        style: const TextStyle(
                            fontSize: 12, color: AppColors.textMuted)),
                  ),
                ]),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _pill(String text, Color color) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
        decoration: BoxDecoration(
          color: color.withOpacity(0.18),
          borderRadius: BorderRadius.circular(20),
        ),
        child: Text(text,
            style: TextStyle(
                fontSize: 11, fontWeight: FontWeight.bold, color: color)),
      );
}

class _OfflineBanner extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<bool>(
      valueListenable: OfflineStore.offline,
      builder: (_, offline, __) {
        return ValueListenableBuilder<int>(
          valueListenable: OfflineStore.pendingCount,
          builder: (_, pending, __) {
            if (!offline && pending == 0) return const SizedBox.shrink();
            final msg = offline
                ? 'Sin conexión${pending > 0 ? ' · $pending cambio(s) pendiente(s)' : ''}'
                : '$pending cambio(s) pendiente(s) de enviar';
            return Container(
              width: double.infinity,
              color: const Color(0xFFF59E0B),
              padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 12),
              child: Row(
                children: [
                  const Icon(Icons.cloud_off, size: 16, color: Colors.black87),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(msg,
                        style: const TextStyle(
                            color: Colors.black87, fontWeight: FontWeight.w600)),
                  ),
                ],
              ),
            );
          },
        );
      },
    );
  }
}

class _CenteredMessage extends StatelessWidget {
  final String text;
  final VoidCallback? onRetry;
  const _CenteredMessage({required this.text, this.onRetry});

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(text,
              textAlign: TextAlign.center,
              style: const TextStyle(color: AppColors.textMuted)),
          if (onRetry != null) ...[
            const SizedBox(height: 12),
            TextButton(onPressed: onRetry, child: const Text('Reintentar')),
          ],
        ],
      ),
    );
  }
}
