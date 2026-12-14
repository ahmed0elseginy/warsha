import groovy.json.JsonSlurper
import java.util.Properties

plugins {
    id("com.android.application")
}

// One version for the whole app, from this package's package.json.
val pkg = JsonSlurper().parse(rootProject.file("package.json")) as Map<*, *>
val appVersion = pkg["version"] as String
val (major, minor, patch) = appVersion.split("-")[0].split(".").map { it.toInt() }

// The release key lives outside the repository: keystore.properties next to this
// project, or WARSHA_KEYSTORE_* in the environment (the release workflow).
val keys = Properties().apply {
    val file = rootProject.file("keystore.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}
fun key(name: String, env: String): String? = keys.getProperty(name) ?: System.getenv(env)

android {
    namespace = "app.warsha.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.warsha.android"
        minSdk = 29
        targetSdk = 36
        versionCode = major * 10000 + minor * 100 + patch
        versionName = appVersion
    }

    signingConfigs {
        create("release") {
            val store = key("storeFile", "WARSHA_KEYSTORE_FILE")
            if (store != null) {
                storeFile = file(store)
                storePassword = key("storePassword", "WARSHA_KEYSTORE_PASSWORD")
                keyAlias = key("keyAlias", "WARSHA_KEY_ALIAS")
                keyPassword = key("keyPassword", "WARSHA_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            val release = signingConfigs.getByName("release")
            if (release.storeFile != null) signingConfig = release
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    // UnifiedPush: notices through a distributor app such as ntfy, with no Google service.
    implementation("org.unifiedpush.android:connector:3.3.6")
}
