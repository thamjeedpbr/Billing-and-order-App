plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// 1.2.3 → versionCode 10203 (Android only installs an update with a higher code)
val appVersion = (findProperty("appVersion") as String?) ?: "0.1.0"
val versionParts = appVersion.split(".").map { it.toIntOrNull() ?: 0 } + listOf(0, 0, 0)
val appUrl = (findProperty("appUrl") as String?) ?: "https://erp.quikpair.com"
// the website's licence key (public half) — the same one the desktop app ships with (desktop/app.json);
// -PlicenceKey=… for a test website with its own key pair
val licenceKey = (findProperty("licenceKey") as String?)
    ?: Regex("\"licencePublicKey\"\\s*:\\s*\"([^\"]+)\"").find(rootProject.file("../desktop/app.json").readText())?.groupValues?.get(1)
    ?: error("no licence key: desktop/app.json has none and -PlicenceKey wasn't given")
// -Poffline=true: carry the tablet's own server and database (docs/24 §3) — `pnpm build:android` makes
// src/offline/assets (the build) and ../offline/jniLibs (Node for Android) first. Off by default: the ordinary app
// stays small and its release builds are unchanged.
val offline = (findProperty("offline") as String?) == "true"
if (offline) {
    require(file("src/offline/assets/payload.zip").exists()) { "-Poffline=true needs the offline build: run `pnpm build:android` first" }
    require(file("../offline/jniLibs/arm64-v8a/libnode.so").exists()) { "-Poffline=true needs Node for Android at android/offline/jniLibs/arm64-v8a/libnode.so (pnpm build:android --node <folder>)" }
}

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
        buildConfigField("boolean", "OFFLINE", offline.toString())
        buildConfigField("String", "LICENCE_PUBLIC_KEY", "\"$licenceKey\"")
        manifestPlaceholders["appLabel"] = "@string/app_name"
        if (offline) ndk { abiFilters += "arm64-v8a" } // the only Node build there is
        // a trial build of its own beside the installed app: a debug key can't update the release-signed app, and
        // replacing it would wipe that app's data. Dropped when "This tablet" ships in the real app (docs/24 §3.3d).
        if (offline) { applicationIdSuffix = ".offline"; manifestPlaceholders["appLabel"] = "Quikpair ERP (offline trial)" }
    }
    if (offline) {
        sourceSets["main"].assets.srcDir("src/offline/assets")
        sourceSets["main"].jniLibs.srcDir("../offline/jniLibs")
        // Node is started as a program: it must be a real file in the native library folder, not left inside the APK
        packaging { jniLibs { useLegacyPackaging = true } }
        androidResources { noCompress += "zip" }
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

dependencies {
    // new orders with the app closed (OrderPush.kt); no google-services plugin: the website hands over the project
    implementation("com.google.firebase:firebase-messaging:24.1.2")
}
