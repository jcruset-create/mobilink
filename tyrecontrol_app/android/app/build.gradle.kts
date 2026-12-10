plugins {
    id("com.android.application")
    id("kotlin-android")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// Firma de release a partir de variables de entorno (las inyecta el workflow
// build-tyrecontrol-apk.yml desde los secrets del repositorio).
//
// El keystore NUNCA se commitea: este repositorio es público y con la clave
// privada cualquiera podría firmar un APK que Android aceptaría como
// actualización legítima de Mobilink TyreControl.
// Se normaliza a String no nulo: Project.file() espera un Any no nulo y con un
// String? el script de Gradle ni siquiera compila.
val rutaKeystore: String = System.getenv("MOBILINK_KEYSTORE_PATH") ?: ""
val hayFirmaPropia = rutaKeystore.isNotBlank() && file(rutaKeystore).exists()

if (!hayFirmaPropia) {
    // Se cae a la clave de debug para que `flutter run --release` siga
    // funcionando en local. Esa clave es distinta en cada máquina y en cada
    // runner de CI, así que un APK así firmado NO se instala encima de otro:
    // Android lo rechaza con "conflicto con un paquete".
    println(
        "AVISO: se firmará el release con la clave de DEBUG. " +
        "El APK no se podrá instalar sobre una versión anterior.",
    )
}

// ── Compilación de STAGING (ver docs/apps-staging.md) ─────────────────────────
// Flutter pasa los --dart-define a Gradle en la propiedad «dart-defines», cada
// uno en base64 y separados por comas. Con ENTORNO=staging la APK se instala AL
// LADO de la de producción (applicationId con «.staging») y se llama «… STAGING».
// Sin ese define no cambia nada: mismo applicationId, nombre y versión de siempre.
val dartDefines: Map<String, String> =
    (project.findProperty("dart-defines") as String?)
        ?.split(",")
        ?.mapNotNull { trozo ->
            runCatching { String(java.util.Base64.getDecoder().decode(trozo)) }.getOrNull()
        }
        ?.mapNotNull { def ->
            val i = def.indexOf('=')
            if (i > 0) def.substring(0, i) to def.substring(i + 1) else null
        }
        ?.toMap()
        ?: emptyMap()
val esStaging = dartDefines["ENTORNO"] == "staging"

android {
    namespace = "com.seatarragona.tyrecontrol_app"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = "27.0.12077973"

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }

    kotlinOptions {
        jvmTarget = JavaVersion.VERSION_11.toString()
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.seatarragona.tyrecontrol_app"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
        // El nombre del lanzador sale de aquí (android:label="${appLabel}").
        manifestPlaceholders["appLabel"] = if (esStaging) "Mobilink TyreControl STAGING" else "Mobilink TyreControl"
        if (esStaging) applicationIdSuffix = ".staging"
    }

    signingConfigs {
        if (hayFirmaPropia) {
            create("mobilink") {
                storeFile = file(rutaKeystore)
                storePassword = System.getenv("MOBILINK_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("MOBILINK_KEY_ALIAS") ?: "mobilink"
                // El keystore se generó con la misma contraseña para el almacén
                // y para la clave; si algún día se separan, hará falta otra
                // variable.
                keyPassword = System.getenv("MOBILINK_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.getByName(
                if (hayFirmaPropia) "mobilink" else "debug",
            )
        }
    }
}

// ── Iconos de STAGING (ver docs/apps-staging.md) ──────────────────────────────
// Solo con ENTORNO=staging: genera, a partir de los iconos de producción de
// src/main/res, una copia con una banda naranja «STAGING» y fondo adaptativo
// naranja, en build/ (nunca en src/). Se añade a los sourceSets de debug, profile
// y release, que mandan sobre main: los iconos de producción no se tocan y, sin
// el define, este bloque no se ejecuta. Necesita python3 con Pillow >= 10.1.
if (esStaging) {
    val raizRepo = rootProject.projectDir.resolve("../..").canonicalFile
    val iconosStaging = layout.buildDirectory.dir("generated/iconos-staging/res").get().asFile
    val generarIconos = providers.exec {
        commandLine(
            "python3",
            raizRepo.resolve("scripts/apps-staging/generar-iconos-staging.py").path,
            "android",
            file("src/main/res").path,
            iconosStaging.path,
        )
        isIgnoreExitValue = true
    }
    if (generarIconos.result.get().exitValue != 0) {
        throw GradleException(
            "No se han podido generar los iconos de STAGING:\n" +
                generarIconos.standardError.asText.get() + generarIconos.standardOutput.asText.get(),
        )
    }
    android.sourceSets
        .matching { it.name in setOf("debug", "profile", "release") }
        .configureEach { res.srcDir(iconosStaging) }
}

flutter {
    source = "../.."
}
