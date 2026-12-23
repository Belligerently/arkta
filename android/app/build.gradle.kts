// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val lynxVersion = "4.3.0"
val frescoVersion = "2.3.0"

android {
    namespace = "chat.arkta.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "chat.arkta.android"
        minSdk = 26
        // 34, not 35+: avoids Android 15's forced edge-to-edge, so
        // windowSoftInputMode=adjustResize keeps the composer above the keyboard.
        targetSdk = 34
        versionCode = 16
        versionName = "0.4.0-alpha"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        ndk {
            abiFilters += listOf("arm64-v8a")
        }
    }

    // Release signing comes only from the environment (scripts/build-android.sh
    // RELEASE=1 reads the password from the macOS Keychain); nothing secret is
    // in the repository. Without it, a release build is left unsigned.
    val releaseStore = System.getenv("ARKTA_KEYSTORE")
    signingConfigs {
        if (releaseStore != null) {
            create("release") {
                storeFile = file(releaseStore)
                storeType = "PKCS12"
                storePassword = System.getenv("ARKTA_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ARKTA_KEY_ALIAS") ?: "arkta-release"
                keyPassword = System.getenv("ARKTA_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            if (releaseStore != null) signingConfig = signingConfigs.getByName("release")
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        jniLibs {
            // The backend executable ships as lib/arm64-v8a/libxmppcore.so and must
            // be extracted to nativeLibraryDir, the only place an app may exec from.
            useLegacyPackaging = true
        }
    }

    androidResources {
        // The UI bundle is read as raw bytes.
        noCompress += listOf("bundle")
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.activity:activity-ktx:1.10.1")

    // Lynx (versions from lynxjs.org "Integrate with existing apps").
    implementation("org.lynxsdk.lynx:lynx:$lynxVersion")
    implementation("org.lynxsdk.lynx:lynx-jssdk:$lynxVersion")
    implementation("org.lynxsdk.lynx:lynx-trace:$lynxVersion")
    implementation("org.lynxsdk.lynx:primjs:$lynxVersion")
    implementation("org.lynxsdk.lynx:lynx-service-image:$lynxVersion")
    implementation("org.lynxsdk.lynx:lynx-service-log:$lynxVersion")
    // XElement: only <input>/<textarea> (xelement-input) and <svg> (xelement-svg)
    // are used by the UI. Everything else, notably xelement-webview, is excluded,
    // and ArktaApp registers only those behaviours.
    implementation("org.lynxsdk.lynx:xelement:$lynxVersion") {
        listOf(
            "xelement-webview", "xelement-video", "xelement-markdown", "xelement-refresh",
            "xelement-viewpager", "xelement-scroll-coordinator", "xelement-blur-view",
            "xelement-overlay", "xelement-animax",
        ).forEach { exclude(group = "org.lynxsdk.lynx", module = it) }
    }

    // Image service backend (Fresco), with animated GIF/WebP for data: URI GIFs.
    implementation("com.facebook.fresco:fresco:$frescoVersion")
    implementation("com.facebook.fresco:animated-gif:$frescoVersion")
    implementation("com.facebook.fresco:animated-webp:$frescoVersion")
    implementation("com.facebook.fresco:webpsupport:$frescoVersion")
    implementation("com.facebook.fresco:animated-base:$frescoVersion")

    // On-device tests of the secret store, the preference checks and JSON conversion.
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("junit:junit:4.13.2")
}
