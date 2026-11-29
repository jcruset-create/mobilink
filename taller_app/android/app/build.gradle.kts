import java.util.Properties
import java.io.FileInputStream

plugins {
    id("com.android.application")
    id("kotlin-android")
    id("dev.flutter.flutter-gradle-plugin")
}

// Firebase solo si hay fichero de configuración. La CI lo escribe desde el
// secret TALLER_GOOGLE_SERVICES_BASE64; sin él la app compila igual y avisa
// solo con la app abierta (lib/services/push.dart).
val googleServices = file("google-services.json")
if (googleServices.exists()) {
    apply(plugin = "com.google.gms.google-services")
} else {
    logger.lifecycle("google-services.json no encontrado: se compila SIN notificaciones push.")
}

// Firma de la casa. El fichero lo escribe la CI a partir de los secrets y está
// en .gitignore: la clave privada nunca entra en el repositorio, que es público.
val keyPropertiesFile = rootProject.file("key.properties")
val keyProperties = Properties()
if (keyPropertiesFile.exists()) {
    keyProperties.load(FileInputStream(keyPropertiesFile))
}

android {
    // El applicationId es INMUTABLE una vez publicado (Play Store y también las
    // actualizaciones instaladas a mano): cambiarlo obligaría a desinstalar la
    // app de cada tablet. Se estrena con el dominio de Mobilink.
    namespace = "com.mobilink.taller"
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
        applicationId = "com.mobilink.taller"
        // 24 es lo que exige local_auth_android (huella / cara); flutter_secure_storage pide 23.
        minSdk = 24
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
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
            // Sin keystore se cae a la firma de depuración para que el build
            // local siga funcionando; la CI comprueba que la APK publicada NO
            // salga firmada así.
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
