import java.util.Properties
import java.io.FileInputStream

plugins {
    id("com.android.application")
    id("kotlin-android")
    id("dev.flutter.flutter-gradle-plugin")
}

val keyPropertiesFile = rootProject.file("key.properties")
val keyProperties = Properties()
if (keyPropertiesFile.exists()) {
    keyProperties.load(FileInputStream(keyPropertiesFile))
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
    namespace = "com.example.sea_tarragona_operario"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = "27.0.12077973"

    compileOptions {
        // flutter_local_notifications lo necesita (APIs de fecha de Java 8+
        // en Android antiguos).
        isCoreLibraryDesugaringEnabled = true
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }

    kotlinOptions {
        jvmTarget = JavaVersion.VERSION_11.toString()
    }

    defaultConfig {
        applicationId = "com.example.sea_tarragona_operario"
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
        // El nombre del lanzador sale de aquí (android:label="${appLabel}").
        manifestPlaceholders["appLabel"] = if (esStaging) "Mobilink Assist STAGING" else "Mobilink Assist"
        if (esStaging) applicationIdSuffix = ".staging"
    }

    signingConfigs {
        create("release") {
            keyAlias = keyProperties["keyAlias"] as String?
            keyPassword = keyProperties["keyPassword"] as String?
            storeFile = keyProperties["storeFile"]?.let { rootProject.file(it) }
            storePassword = keyProperties["storePassword"] as String?
        }
    }

    buildTypes {
        release {
            val keystoreFile = keyProperties["storeFile"]?.let { rootProject.file(it.toString()) }
            signingConfig = if (keyPropertiesFile.exists() && keystoreFile != null && keystoreFile.exists())
                signingConfigs.getByName("release")
            else
                signingConfigs.getByName("debug")
        }
    }
}

flutter {
    source = "../.."
}

dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
}
