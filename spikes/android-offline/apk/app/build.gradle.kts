plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.quikpair.billing.spike"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.quikpair.billing.spike"
        minSdk = 26
        targetSdk = 36 // the real app's target: the rules about starting programs are the ones that will apply
        versionCode = 1
        versionName = "0.0.1"
        ndk { abiFilters += "arm64-v8a" }
    }
    // Node is shipped as lib/arm64-v8a/libnode.so and must be a real file on disk to be started as a program
    packaging { jniLibs { useLegacyPackaging = true } }
    androidResources { noCompress += "zip" }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin { jvmToolchain(17) }
