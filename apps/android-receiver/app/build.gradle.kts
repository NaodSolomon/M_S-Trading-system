plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "et.masterclass.receiver"
    compileSdk = 35
    defaultConfig {
        applicationId = "et.masterclass.receiver"
        minSdk = 26
        targetSdk = 35
        versionCode = 4
        versionName = "0.4.0"
    }
    flavorDimensions += "evidence"
    productFlavors {
        // production: EMPTY template allowlist until real paired evidence exists (D02/D03/D04).
        create("production") {
            dimension = "evidence"
            buildConfigField("boolean", "SYNTHETIC", "false")
            manifestPlaceholders["cleartext"] = "false"
        }
        // synthetic: invented templates for local/emulator testing only; events are flagged synthetic
        // and the server refuses them in production.
        create("synthetic") {
            dimension = "evidence"
            applicationIdSuffix = ".synthetic"
            versionNameSuffix = "-synthetic"
            buildConfigField("boolean", "SYNTHETIC", "true")
            manifestPlaceholders["cleartext"] = "true" // emulator -> host loopback (10.0.2.2) only
        }
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation(project(":parser"))
    implementation("androidx.work:work-runtime-ktx:2.10.1")
}
