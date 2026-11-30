import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter_image_compress/flutter_image_compress.dart';
import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';
import '../config.dart';
import '../avisos.dart';
import '../models/job.dart';
import 'offline_store.dart';
import 'outbox_politica.dart';

bool _isNetworkError(Object e) =>
    e is SocketException || e is TimeoutException || e is http.ClientException;

/// Capa REST contra el backend Express. Auth por nombre+PIN (reusa el login
/// de operario) + endpoints /api/taller-operator/*. Offline-first con Hive.
class ApiService {
  final String techName;
  final String code;

  ApiService({required this.techName, required this.code});

  /// Minutos sin tocar la pantalla hasta pedir PIN o Face ID. Lo manda el
  /// servidor en /me (Configuración → Tiempos y radios); 5 si no dice nada.
  int bloqueoInactividadMin = 5;

  // ── Sesión (Bearer) ──────────────────────────────────────────
  static String? _accessToken;
  static DateTime? _tokenExpiresAt;

  static void _captureSession(Map<String, dynamic> data) {
    final session = data['session'];
    if (session is Map) {
      _accessToken = session['access_token'] as String?;
      final expiresIn = (session['expires_in'] as num?)?.toInt() ?? 3600;
      _tokenExpiresAt = DateTime.now().add(Duration(seconds: expiresIn - 300));
    }
  }

  bool get _tokenCaducado =>
      _accessToken == null ||
      _tokenExpiresAt == null ||
      DateTime.now().isAfter(_tokenExpiresAt!);

  /// Se envían las dos credenciales posibles: el backend acepta el PIN de
  /// taller (techs.workshopPin) o el código de operario
  /// (techs.roadsideOperatorCode), y el técnico no tiene por qué saber cuál de
  /// los dos tiene asignado.
  Map<String, String> get _operatorHeaders => {
        'x-roadside-operator-name': Uri.encodeComponent(techName),
        'x-roadside-operator-code': code,
        'x-operator-name': Uri.encodeComponent(techName),
        'x-operator-pin': code,
        if (_accessToken != null) 'Authorization': 'Bearer $_accessToken',
      };

  Map<String, String> get _headers => {
        'Content-Type': 'application/json',
        ..._operatorHeaders,
      };

  /// Cabeceras con clave de idempotencia: el servidor descarta el reintento de
  /// algo que ya aplicó en vez de duplicarlo.
  Map<String, String> _headersCon(String? clave) => {
        ..._headers,
        if (clave != null) 'x-idempotency-key': clave,
      };

  Future<Map<String, String>> _authHeaders() async {
    if (_tokenCaducado) {
      try {
        await ApiService.login(techName, code);
      } catch (_) {/* offline: seguimos con cabeceras legacy */}
    }
    return _headers;
  }

  // ── Login ────────────────────────────────────────────────────
  static Future<Map<String, dynamic>> login(String techName, String code) async {
    final res = await http.post(
      Uri.parse('$kBackendUrl/api/taller-operator/login'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({'techName': techName, 'code': code}),
    );
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode != 200) {
      throw Exception(data['error'] ?? 'Error de login');
    }
    _captureSession(data);
    return data;
  }

  static Future<List<String>> techNames() async {
    final res = await http.get(
        Uri.parse('$kBackendUrl/api/taller-operator/techs-list'));
    if (res.statusCode != 200) return [];
    final list = jsonDecode(res.body) as List<dynamic>;
    return list
        .map((e) => (e is Map ? e['name'] : e).toString())
        .where((s) => s.isNotEmpty)
        .toList();
  }

  Future<bool> esSupervisor() async {
    final res = await http.get(
      Uri.parse('$kBackendUrl/api/taller-operator/me'),
      headers: await _authHeaders(),
    );
    if (res.statusCode != 200) return false;
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    final min = (data['bloqueoTabletMin'] as num?)?.toInt();
    if (min != null && min >= 1 && min <= 120) bloqueoInactividadMin = min;
    return data['esSupervisor'] == true;
  }

  /// Taller al que pertenece este operario.
  ///
  /// Se pregunta al servidor en vez de elegirlo en un desplegable: el técnico
  /// ya está asignado a un taller, y un taller que se puede elegir es un
  /// taller que se puede equivocar. Null = el de por defecto.
  Future<String?> getMiTaller() async {
    try {
      final res = await http
          .get(
            Uri.parse('$kBackendUrl/api/taller-operator/me'),
            headers: await _authHeaders(),
          )
          .timeout(const Duration(seconds: 15));
      if (res.statusCode != 200) return null;
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      final w = data['workshopId'];
      return w == null || w.toString().isEmpty ? null : w.toString();
    } catch (_) {
      return null;
    }
  }

  // ── Trabajos (offline-first) ─────────────────────────────────
  Future<List<Job>> getJobs() async {
    await flushOutbox();
    try {
      final res = await http
          .get(
            Uri.parse('$kBackendUrl/api/taller-operator/jobs'),
            headers: await _authHeaders(),
          )
          .timeout(const Duration(seconds: 15));
      if (res.statusCode != 200) throw Exception('Error cargando trabajos');
      final list = (jsonDecode(res.body) as List<dynamic>).cast<Map<String, dynamic>>();
      OfflineStore.offline.value = false;
      await OfflineStore.cacheJobs(list);
      return list.map((e) => Job.fromJson(e)).toList();
    } catch (e) {
      if (_isNetworkError(e)) {
        OfflineStore.offline.value = true;
        return OfflineStore.cachedJobs().map((e) => Job.fromJson(e)).toList();
      }
      rethrow;
    }
  }

  Future<List<String>> getTechs() async {
    final res = await http.get(
      Uri.parse('$kBackendUrl/api/taller-operator/techs'),
      headers: await _authHeaders(),
    );
    if (res.statusCode != 200) return [];
    final list = jsonDecode(res.body) as List<dynamic>;
    return list.map((e) => (e as Map)['name'].toString()).toList();
  }

  /// Cambiar estado (activo | parado | cerrado | espera). Offline → se encola.
  Future<Job> setStatus(int id, String status) async {
    try {
      final res = await http
          .put(
            Uri.parse('$kBackendUrl/api/taller-operator/jobs/$id/status'),
            headers: await _authHeaders(),
            body: jsonEncode({'status': status}),
          )
          .timeout(const Duration(seconds: 15));
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      if (res.statusCode != 200) {
        throw Exception(data['error'] ?? 'Error cambiando estado');
      }
      OfflineStore.offline.value = false;
      return Job.fromJson(data);
    } catch (e) {
      if (_isNetworkError(e)) {
        OfflineStore.offline.value = true;
        await OfflineStore.enqueueStatus(jobId: id, status: status);
        final cached = OfflineStore.cachedJobs()
            .firstWhere((j) => OfflineStore.mismoJob(j['id'], id),
                orElse: () => <String, dynamic>{});
        if (cached.isNotEmpty) return Job.fromJson(cached);
        return Job.fromJson({'id': id, 'status': status, 'assignedNames': const []});
      }
      rethrow;
    }
  }

  Future<Job> createJob({
    required String area,
    required String plate,
    required String reason,
    required bool urgent,
    required List<String> assignedNames,
    String customerName = '',
    String customerPhone = '',
    String? workshopId,
  }) async {
    final res = await http.post(
      Uri.parse('$kBackendUrl/api/taller-operator/jobs'),
      headers: await _authHeaders(),
      body: jsonEncode({
        'area': area,
        'plate': plate,
        'reason': reason,
        'urgent': urgent,
        'assignedNames': assignedNames,
        'customerName': customerName,
        'customerPhone': customerPhone,
        'workshopId': workshopId,
      }),
    );
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode != 200) throw Exception(data['error'] ?? 'Error creando trabajo');
    return Job.fromJson(data);
  }

  Future<Job> assign(int id, List<String> assignedNames) async {
    final res = await http.put(
      Uri.parse('$kBackendUrl/api/taller-operator/jobs/$id/assign'),
      headers: await _authHeaders(),
      body: jsonEncode({'assignedNames': assignedNames}),
    );
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode != 200) throw Exception(data['error'] ?? 'Error reasignando');
    return Job.fromJson(data);
  }

  // ── Fotos ────────────────────────────────────────────────────
  Future<List<Map<String, dynamic>>> getFiles(int jobId) async {
    try {
      final res = await http.get(
        Uri.parse('$kBackendUrl/api/taller-operator/jobs/$jobId/files'),
        headers: await _authHeaders(),
      );
      if (res.statusCode != 200) return [];
      return (jsonDecode(res.body) as List<dynamic>).cast<Map<String, dynamic>>();
    } catch (_) {
      return [];
    }
  }

  /// Sube una foto (comprimida). Offline → se encola para reenvío.
  Future<void> uploadPhoto(int jobId, String localPath) async {
    // La clave se crea aquí y se reutiliza si hay que encolar: así el envío
    // directo y su posterior reintento son la misma operación para el servidor.
    final clave = OfflineStore.nuevaClave('up-$jobId');
    try {
      await _uploadFromPath(jobId, localPath, clave: clave);
      OfflineStore.offline.value = false;
    } catch (e) {
      if (_isNetworkError(e)) {
        OfflineStore.offline.value = true;
        await OfflineStore.enqueueUpload(
            jobId: jobId, localPath: localPath, clave: clave);
        return;
      }
      rethrow;
    }
  }

  Future<bool> _uploadFromPath(int jobId, String path,
      {String? clave, String tipo = 'foto'}) async {
    final compressed = await FlutterImageCompress.compressWithFile(
      path,
      quality: 70,
      minWidth: 1280,
      minHeight: 1280,
    );
    final bytes = compressed ?? await File(path).readAsBytes();
    final req = http.MultipartRequest(
      'POST',
      Uri.parse('$kBackendUrl/api/taller-operator/jobs/$jobId/files'),
    );
    req.headers.addAll(_operatorHeaders);
    if (clave != null) req.headers['x-idempotency-key'] = clave;
    req.fields['tipo'] = tipo;
    req.files.add(http.MultipartFile.fromBytes(
      'file',
      bytes,
      filename: '${tipo}_$jobId.jpg',
      contentType: MediaType('image', 'jpeg'),
    ));
    final streamed = await req.send().timeout(const Duration(seconds: 30));
    final res = await http.Response.fromStream(streamed);
    if (res.statusCode != 200) throw Exception('Error subiendo foto');
    return true;
  }

  /// Sube la firma del cliente. Va por la misma vía que las fotos —misma
  /// tabla, misma cola offline, misma clave de idempotencia— pero marcada como
  /// `firma`, y el servidor sustituye la anterior si ya había una.
  Future<void> subirFirma(int jobId, String localPath) async {
    final clave = OfflineStore.nuevaClave('firma-$jobId');
    try {
      await _uploadFromPath(jobId, localPath, clave: clave, tipo: 'firma');
      OfflineStore.offline.value = false;
    } catch (e) {
      if (_isNetworkError(e)) {
        OfflineStore.offline.value = true;
        await OfflineStore.enqueueUpload(
            jobId: jobId, localPath: localPath, clave: clave, tipo: 'firma');
        return;
      }
      rethrow;
    }
  }

  // ── Checklist ────────────────────────────────────────────────

  /// Plantillas activas, para elegir cuál aplicar al trabajo.
  Future<List<Map<String, dynamic>>> plantillasChecklist() async {
    try {
      final res = await http
          .get(Uri.parse('$kBackendUrl/api/taller-operator/checklist-plantillas'),
              headers: await _authHeaders())
          .timeout(const Duration(seconds: 15));
      if (res.statusCode != 200) return [];
      return (jsonDecode(res.body) as List<dynamic>).cast<Map<String, dynamic>>();
    } catch (_) {
      return [];
    }
  }

  /// Checklist del trabajo, o null si todavía no se le ha aplicado ninguno.
  Future<Map<String, dynamic>?> checklistDe(int jobId) async {
    try {
      final res = await http
          .get(Uri.parse('$kBackendUrl/api/taller-operator/jobs/$jobId/checklist'),
              headers: await _authHeaders())
          .timeout(const Duration(seconds: 15));
      if (res.statusCode != 200) return null;
      final data = jsonDecode(res.body);
      return data is Map ? Map<String, dynamic>.from(data) : null;
    } catch (_) {
      return null;
    }
  }

  Future<Map<String, dynamic>?> aplicarChecklist(int jobId, int plantillaId) async {
    final res = await http
        .post(Uri.parse('$kBackendUrl/api/taller-operator/jobs/$jobId/checklist'),
            headers: await _authHeaders(),
            body: jsonEncode({'plantillaId': plantillaId}))
        .timeout(const Duration(seconds: 15));
    if (res.statusCode != 200) {
      throw Exception(_errorDe(res.body, 'No se ha podido aplicar el checklist'));
    }
    return Map<String, dynamic>.from(jsonDecode(res.body) as Map);
  }

  /// Marca o desmarca UN punto. Se envía solo el índice, no la lista entera:
  /// con dos técnicos en el mismo trabajo, mandar todo haría que el último
  /// guardado borrase lo que marcó el otro.
  Future<Map<String, dynamic>?> marcarChecklist(
      int jobId, int indice, bool hecho) async {
    final res = await http
        .put(
            Uri.parse(
                '$kBackendUrl/api/taller-operator/jobs/$jobId/checklist/$indice'),
            headers: await _authHeaders(),
            body: jsonEncode({'hecho': hecho}))
        .timeout(const Duration(seconds: 15));
    if (res.statusCode != 200) {
      throw Exception(_errorDe(res.body, 'No se ha podido guardar el punto'));
    }
    return Map<String, dynamic>.from(jsonDecode(res.body) as Map);
  }

  // ── Pausas ───────────────────────────────────────────────────
  // Son las mismas que registra la pantalla /operario/taller: comparten
  // endpoint y tabla, así que el tiempo real del trabajo sale igual se marque
  // desde la tablet o desde el kiosko. No tienen nada que ver con el fichaje
  // de jornada del módulo Presencia, que es otra cosa.

  static const tiposPausa = <String, String>{
    'cigarro': 'Cigarro',
    'cafe': 'Café',
    'descanso': 'Descanso',
    'otro': 'Otro',
  };

  Map<String, String> get _headersPausa => {
        'Content-Type': 'application/json',
        'x-operator-name': Uri.encodeComponent(techName),
        'x-operator-pin': code,
      };

  /// Pausa abierta ahora mismo, o null. Devuelve null también si el técnico
  /// entró con código de operario y no tiene PIN de taller: en ese caso las
  /// pausas no le aplican y no tiene sentido dar un error.
  Future<Map<String, dynamic>?> pausaActual() async {
    try {
      final res = await http
          .get(Uri.parse('$kBackendUrl/api/workshop-operator/breaks/today'),
              headers: _headersPausa)
          .timeout(const Duration(seconds: 12));
      if (res.statusCode != 200) return null;

      final data = jsonDecode(res.body);
      final lista = data is List
          ? data
          : (data is Map ? (data['breaks'] as List<dynamic>? ?? const []) : const []);

      for (final item in lista) {
        if (item is Map && item['endedAtMs'] == null) {
          return Map<String, dynamic>.from(item);
        }
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  Future<void> iniciarPausa(String tipo) async {
    final res = await http
        .post(Uri.parse('$kBackendUrl/api/workshop-operator/break/start'),
            headers: _headersPausa, body: jsonEncode({'breakType': tipo}))
        .timeout(const Duration(seconds: 15));
    if (res.statusCode != 200) {
      throw Exception(_errorDe(res.body, 'No se ha podido iniciar la pausa'));
    }
  }

  /// Termina la pausa abierta y devuelve los minutos que ha durado.
  Future<int> terminarPausa() async {
    final res = await http
        .post(Uri.parse('$kBackendUrl/api/workshop-operator/break/end'),
            headers: _headersPausa)
        .timeout(const Duration(seconds: 15));
    if (res.statusCode != 200) {
      throw Exception(_errorDe(res.body, 'No se ha podido cerrar la pausa'));
    }
    final data = jsonDecode(res.body);
    return data is Map && data['durationMin'] is num
        ? (data['durationMin'] as num).toInt()
        : 0;
  }

  String _errorDe(String cuerpo, String porDefecto) {
    try {
      final data = jsonDecode(cuerpo);
      if (data is Map && data['error'] != null) return data['error'].toString();
    } catch (_) {/* respuesta no JSON */}
    return porDefecto;
  }

  // ── Recepción de vehículos en el patio ───────────────────────

  /// Operaciones que puede elegir el operario. Vienen de las plantillas que
  /// el taller ya mantiene; el servidor las manda SIN precio.
  ///
  /// Lanza si el servidor responde mal. Antes devolvía una lista vacía ante
  /// CUALQUIER fallo, y eso dejaba el desplegable de operaciones vacío y
  /// apagado sin decir por qué: desde el patio no hay forma de distinguir
  /// «este taller no tiene operaciones dadas de alta» de «el servidor está
  /// devolviendo un error». Sin cobertura sí se devuelve vacío, que es un
  /// caso distinto y previsto: la recepción se envía igual y la operación la
  /// decide quien valide en la oficina.
  Future<List<Map<String, dynamic>>> getCatalogoRecepcion() async {
    try {
      final res = await http
          .get(
            Uri.parse('$kBackendUrl/api/taller-operator/recepcion-vehiculos/catalogo'),
            headers: _headers,
          )
          .timeout(const Duration(seconds: 15));
      if (res.statusCode != 200) {
        throw Exception(_errorDe(res.body, 'No se ha podido cargar el catálogo'));
      }
      return (jsonDecode(res.body) as List<dynamic>)
          .map((e) => Map<String, dynamic>.from(e as Map))
          .toList();
    } catch (e) {
      if (_isNetworkError(e)) return [];
      rethrow;
    }
  }

  /// Citas de la agenda que se pueden recibir hoy en el patio.
  ///
  /// El día lo manda la APK con su fecha LOCAL: el taller y el servidor no
  /// tienen por qué estar en la misma zona horaria, y a las once de la noche
  /// eso son dos días distintos.
  ///
  /// Sin cobertura devuelve vacío, y entonces se recibe sin cita: la recepción
  /// sale igual y la oficina la empareja al validar.
  Future<List<Map<String, dynamic>>> getCitasDelDia(String dia) async {
    try {
      final res = await http
          .get(
            Uri.parse('$kBackendUrl/api/taller-operator/recepcion-vehiculos/citas'
                '?dia=${Uri.encodeQueryComponent(dia)}'),
            headers: _headers,
          )
          .timeout(const Duration(seconds: 15));
      if (res.statusCode != 200) {
        throw Exception(_errorDe(res.body, 'No se han podido cargar las citas'));
      }
      return (jsonDecode(res.body) as List<dynamic>)
          .map((e) => Map<String, dynamic>.from(e as Map))
          .toList();
    } catch (e) {
      if (_isNetworkError(e)) return [];
      rethrow;
    }
  }

  /// ¿Conocemos este vehículo? Devuelve null si no, o si no hay red.
  Future<Map<String, dynamic>?> buscarVehiculo(String matricula) async {
    try {
      final res = await http
          .get(
            Uri.parse(
                '$kBackendUrl/api/taller-operator/recepcion-vehiculos/vehiculo?matricula=${Uri.encodeQueryComponent(matricula)}'),
            headers: _headers,
          )
          .timeout(const Duration(seconds: 10));
      if (res.statusCode != 200) return null;
      final data = jsonDecode(res.body);
      final v = data is Map ? data['vehiculo'] : null;
      return v is Map ? Map<String, dynamic>.from(v) : null;
    } catch (_) {
      return null;
    }
  }

  /// Lee la matrícula de una foto. Lo que devuelve se le ENSEÑA al operario en
  /// un campo editable; nunca se manda sin que lo haya visto.
  /// Lee la matrícula de una foto. LANZA si no se ha podido preguntar.
  ///
  /// Distinguir «no he podido llamar» de «en la foto no hay matrícula» importa:
  /// el mismo mensaje para las dos cosas deja al operario sin saber si tiene
  /// que repetir la foto o si es que no hay cobertura.
  ///
  /// Un minuto de espera, no treinta segundos: el servidor se duerme cuando
  /// lleva un rato sin tráfico y la primera lectura del día lo despierta.
  Future<Map<String, dynamic>> leerMatricula(String dataUri) async {
    final res = await http
        .post(
          Uri.parse(
              '$kBackendUrl/api/taller-operator/recepcion-vehiculos/ocr-matricula'),
          headers: _headers,
          body: jsonEncode({'imagen': dataUri}),
        )
        .timeout(const Duration(seconds: 60));
    if (res.statusCode != 200) {
      throw Exception(_errorDe(res.body, 'No se ha podido leer la matrícula'));
    }
    final data = jsonDecode(res.body);
    return data is Map ? Map<String, dynamic>.from(data) : <String, dynamic>{};
  }

  /// Lee el cuentakilómetros de una foto del cuadro. Igual que la matrícula:
  /// lo que devuelve se ENSEÑA al operario, nunca se manda sin que lo vea.
  /// Lee el cuentakilómetros de una foto. LANZA si no se ha podido preguntar.
  Future<Map<String, dynamic>> leerKilometros(String dataUri) async {
    final res = await http
        .post(
          Uri.parse(
              '$kBackendUrl/api/taller-operator/recepcion-vehiculos/ocr-kilometros'),
          headers: _headers,
          body: jsonEncode({'imagen': dataUri}),
        )
        .timeout(const Duration(seconds: 60));
    if (res.statusCode != 200) {
      throw Exception(_errorDe(res.body, 'No se han podido leer los kilómetros'));
    }
    final data = jsonDecode(res.body);
    return data is Map ? Map<String, dynamic>.from(data) : <String, dynamic>{};
  }

  /// Envía la recepción. Si no hay red se encola y se manda al recuperarla.
  ///
  /// Devuelve el id de la recepción creada, o null si quedó en la cola. Las
  /// dos cosas son un final correcto; lo que no vale es perderla.
  ///
  /// Ojo con el null: sin id no se pueden colgar las fotos de la recepción,
  /// porque el servidor todavía no sabe a cuál. Quien llama tiene que decirlo
  /// en pantalla, no callárselo.
  Future<int?> crearRecepcion(Map<String, dynamic> datos,
      {List<FotoRecepcion> fotos = const []}) async {
    final clave = OfflineStore.nuevaClave('rc');
    // Si se queda en la cola, las fotos van con ella: antes se perdían.
    final fotosCola = fotos.map((f) => f.aMapa()).toList();
    try {
      final res = await http
          .post(
            Uri.parse('$kBackendUrl/api/taller-operator/recepcion-vehiculos'),
            headers: _headersCon(clave),
            body: jsonEncode(datos),
          )
          .timeout(const Duration(seconds: 20));
      if (res.statusCode == 200) {
        final data = jsonDecode(res.body);
        return data is Map ? (data['id'] as num?)?.toInt() : null;
      }
      if (res.statusCode >= 400 && res.statusCode < 500) {
        throw Exception(_errorDe(res.body, 'No se pudo enviar la recepción'));
      }
      // 5xx: el servidor está mal, no la petición. A la cola.
      await OfflineStore.enqueueRecepcion(datos, fotos: fotosCola);
      return null;
    } catch (e) {
      if (!_isNetworkError(e)) rethrow;
      await OfflineStore.enqueueRecepcion(datos, fotos: fotosCola);
      return null;
    }
  }

  /// Sube una foto del estado del vehículo a una recepción ya creada.
  ///
  /// No se encola si falla: sin recepción en el servidor no hay dónde
  /// colgarla, y una foto perdida es mucho menos grave que una recepción
  /// perdida. Devuelve false y quien llama lo dice en pantalla.
  Future<bool> subirFotoRecepcion(int recepcionId, String path,
      {String tipo = 'estado'}) async {
    try {
      final comprimida = await FlutterImageCompress.compressWithFile(
        path,
        quality: 70,
        minWidth: 1280,
        minHeight: 1280,
      );
      final bytes = comprimida ?? await File(path).readAsBytes();
      final req = http.MultipartRequest(
        'POST',
        Uri.parse(
            '$kBackendUrl/api/taller-operator/recepcion-vehiculos/$recepcionId/fotos'),
      );
      req.headers.addAll(_operatorHeaders);
      req.headers['x-idempotency-key'] = OfflineStore.nuevaClave('rf');
      // Cuál es: matrícula, kilómetros o estado. El panel la etiqueta con esto.
      req.fields['tipo'] = tipo;
      req.files.add(http.MultipartFile.fromBytes(
        'file',
        bytes,
        filename: 'recepcion_$recepcionId.jpg',
        contentType: MediaType('image', 'jpeg'),
      ));
      final streamed = await req.send().timeout(const Duration(seconds: 30));
      return streamed.statusCode == 200;
    } catch (_) {
      return false;
    }
  }

  // ── Mensajes de la oficina y avisos push ─────────────────────

  /// Mis mensajes (los últimos 50). Al pedirlos, el servidor los marca como
  /// entregados. Sin red devuelve null y la pantalla se queda con lo que tenía.
  Future<List<MensajeApp>?> getMensajes() async {
    try {
      final res = await http
          .get(Uri.parse('$kBackendUrl/api/taller-operator/mensajes'), headers: await _authHeaders())
          .timeout(const Duration(seconds: 15));
      if (res.statusCode != 200) return null;
      final l = jsonDecode(res.body);
      if (l is! List) return null;
      return l.whereType<Map>().map((m) => MensajeApp.fromJson(Map<String, dynamic>.from(m))).toList();
    } catch (_) {
      return null;
    }
  }

  /// El técnico ha pulsado «Ver la tarea»: la oficina lo ve en Operativo 2 y
  /// deja de repetirse el aviso.
  Future<bool> marcarTrabajoVisto(int jobId) async {
    try {
      final res = await http
          .post(Uri.parse('$kBackendUrl/api/taller-operator/jobs/$jobId/visto'), headers: await _authHeaders())
          .timeout(const Duration(seconds: 15));
      return res.statusCode == 200;
    } catch (_) {
      return false;
    }
  }

  /// «Leído» (o «Recibido» en un urgente).
  Future<bool> marcarMensajeLeido(int id) async {
    try {
      final res = await http
          .post(Uri.parse('$kBackendUrl/api/taller-operator/mensajes/$id/leido'), headers: await _authHeaders())
          .timeout(const Duration(seconds: 15));
      return res.statusCode == 200;
    } catch (_) {
      return false;
    }
  }

  /// El token de avisos push de esta app, para que la oficina pueda avisar
  /// con la app cerrada.
  Future<void> registrarTokenPush(String token) async {
    try {
      final h = await _authHeaders();
      await http
          .post(
            Uri.parse('$kBackendUrl/api/taller-operator/register-token'),
            headers: {...h, 'Content-Type': 'application/json'},
            body: jsonEncode({'fcmToken': token}),
          )
          .timeout(const Duration(seconds: 15));
    } catch (_) {/* se reintenta al volver a entrar */}
  }

  // ── Cola offline ─────────────────────────────────────────────
  bool _flushing = false;

  Future<void> flushOutbox() async {
    if (_flushing) return;
    _flushing = true;
    try {
      for (final entry in OfflineStore.pending()) {
        final item = entry.value;
        final type = item['type'] as String;
        // El `jobId` se lee DENTRO de cada rama, no aquí arriba. Cuando se
        // leía antes de mirar el tipo, un item sin trabajo asociado —una
        // recepción de patio— rompía el cast y tumbaba la cola entera: se
        // quedaban sin enviar también los cambios de estado y las fotos.
        try {
          if (type == 'status') {
            final jobId = item['jobId'] as int;
            final res = await http
                .put(
                  Uri.parse('$kBackendUrl/api/taller-operator/jobs/$jobId/status'),
                  headers: _headersCon(item['actionId'] as String?),
                  body: jsonEncode({'status': item['status']}),
                )
                .timeout(const Duration(seconds: 15));
            // Para un cambio de estado la política de siempre: se quite o
            // falle, fuera de la cola, que si no bloquea lo que viene detrás.
            if (accionPorRespuesta(tipo: type, codigo: res.statusCode) ==
                AccionCola.quitar) {
              await OfflineStore.removePending(entry.key);
            }
          } else if (type == 'upload_file') {
            final jobId = item['jobId'] as int;
            await _uploadFromPath(jobId, item['localPath'] as String,
                clave: item['actionId'] as String?,
                tipo: (item['tipo'] as String?) ?? 'foto');
            await OfflineStore.removePending(entry.key);
          } else if (type == 'recepcion') {
            final res = await http
                .post(
                  Uri.parse('$kBackendUrl/api/taller-operator/recepcion-vehiculos'),
                  headers: _headersCon(item['actionId'] as String?),
                  body: jsonEncode(item['datos']),
                )
                .timeout(const Duration(seconds: 20));
            // Un 4xx se descarta (reintentarlo no lo arregla); un 5xx se
            // conserva: una recepción que el operario cree haber enviado no
            // se tira en silencio delante del cliente.
            if (accionPorRespuesta(tipo: type, codigo: res.statusCode) ==
                AccionCola.quitar) {
              await OfflineStore.removePending(entry.key);
              // Las fotos que se quedaron con ella. Se suben una vez: si una
              // falla no se reintenta, como cuando se envía con cobertura.
              if (res.statusCode == 200) {
                final data = jsonDecode(res.body);
                final id = data is Map ? (data['id'] as num?)?.toInt() : null;
                final fotos = (item['fotos'] as List?) ?? const [];
                if (id != null) {
                  for (final f in fotos) {
                    final foto = FotoRecepcion.deMapa(Map<String, dynamic>.from(f as Map));
                    if (!File(foto.path).existsSync()) continue;
                    await subirFotoRecepcion(id, foto.path, tipo: foto.tipo);
                  }
                }
              }
            }
          } else {
            // Tipo desconocido (versión anterior de la app): fuera, o se queda
            // atascado para siempre bloqueando lo que viene detrás.
            await OfflineStore.removePending(entry.key);
          }
        } catch (e) {
          final accion =
              accionPorExcepcion(tipo: type, esDeRed: _isNetworkError(e));
          if (accion == AccionCola.parar) break; // sin red: más tarde
          if (accion == AccionCola.conservar) continue; // no se pierde
          await OfflineStore.removePending(entry.key);
        }
      }
    } finally {
      _flushing = false;
    }
  }
}

/// Una foto de la recepción todavía en el móvil, con lo que es.
///
/// `tipo` es `matricula`, `kilometros` o `estado`; el servidor la guarda con
/// esa etiqueta y el panel la enseña así.
class FotoRecepcion {
  final String path;
  final String tipo;
  const FotoRecepcion(this.path, this.tipo);

  Map<String, dynamic> aMapa() => {'path': path, 'tipo': tipo};

  static FotoRecepcion deMapa(Map<String, dynamic> m) =>
      FotoRecepcion(m['path'].toString(), (m['tipo'] ?? 'estado').toString());
}
