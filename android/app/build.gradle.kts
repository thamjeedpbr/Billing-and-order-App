plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// 1.2.3 → versionCode 10203 (Android only installs an update with a higher code)
val appVersion = (findProperty("appVersion") as String?) ?: "0.1.0"
val versionParts = appVersion.split(".").map { it.toIntOrNull() ?: 0 } + listOf(0, 0, 0)
val appUrl = (findProperty("appUrl") as String?) ?: "https://erp.quikpair.com"

android {
    namespace = "com.quikpair.billing"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.quikpair.billing"
        minSdk = 26
        // Google Play needs the newest target (API 36 from 31 Aug 2026); 36 also always draws edge-to-edge (MainActivity insets)
        targetSdk = 36
        versionCode = versionParts[0] * 10000 + versionParts[1] * 100 + versionParts[2]
        versionName = appVersion
        buildConfigField("String", "APP_URL", "\"$appUrl\"")
    }

    // Release signing from the environment (the release job's secrets, docs/23 §Signing). Every release must be signed
    // with the same key, or tablets refuse the update; without one the build is signed with the debug key.
    val keystore = System.getenv("ANDROID_KEYSTORE_FILE")
    signingConfigs {
        if (!keystore.isNullOrBlank()) create("release") {
            storeFile = file(keystore)
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("ANDROID_KEY_ALIAS")
            keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
        }
    }
    // Two builds of the same app (same id and key, so a tablet can move from one to the other):
    //  direct — the APK on the download page; it offers "Update available" itself.
    //  play   — the bundle for Google Play, which does the updating; Play's rules forbid an app updating itself.
    flavorDimensions += "store"
    productFlavors {
        create("direct") { dimension = "store"; buildConfigField("boolean", "SELF_UPDATE", "true") }
        create("play") { dimension = "store"; buildConfigField("boolean", "SELF_UPDATE", "false") }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (!keystore.isNullOrBlank()) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin { jvmToolchain(17) }
