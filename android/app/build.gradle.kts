import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

/*
 * MatChat for Android — the native application.
 *
 * A Jetpack Compose client speaking the MatChat API directly (REST for data,
 * one resumable SSE stream for change notifications). No Google Play services
 * anywhere in the tree: updates arrive through the in-app updater against the
 * GitHub Releases manifest, and notifications are local notifications driven by
 * the event stream.
 *
 * minSdk 21 (Android 5.0) is deliberate — the widest range the modern toolchain
 * supports. coreLibraryDesugaring carries java.time back that far; where a
 * secure store needs API 23 the code degrades gracefully (see SessionStore).
 */
val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore/keystore.password.txt")
    if (f.exists()) f.inputStream().use { load(it) }
}
val releaseKeystore = rootProject.file("keystore/matchat-release.p12")
val releasePassword = (keystoreProps.getProperty("password")
    ?: (if (rootProject.file("keystore/keystore.password.txt").exists())
        rootProject.file("keystore/keystore.password.txt").readText().trim() else ""))

android {
    namespace = "com.matchat.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.matchat.app"
        minSdk = 21
        targetSdk = 35
        // 1.0.0 (code 1) was the TWA shell; the native app supersedes it in
        // place — same applicationId, same signing key, so existing installs
        // update straight into this app.
        versionCode = 2
        versionName = "2.0.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (releaseKeystore.exists() && releasePassword.isNotEmpty()) {
            create("release") {
                storeFile = releaseKeystore
                storePassword = releasePassword
                keyAlias = "matchat"
                keyPassword = releasePassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = if (releaseKeystore.exists() && releasePassword.isNotEmpty())
                signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
        debug {
            applicationIdSuffix = ".debug"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        isCoreLibraryDesugaringEnabled = true
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
        // AGP 8 keeps BuildConfig off unless asked for; the app reads its
        // versionCode/versionName from it (never from a hardcoded string).
        buildConfig = true
    }
    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
}

dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")

    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    androidTestImplementation(composeBom)

    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.navigation:navigation-compose:2.8.5")

    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    debugImplementation("androidx.compose.ui:ui-tooling")
    implementation("androidx.compose.ui:ui-tooling-preview")

    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("io.coil-kt:coil-compose:2.7.0")

    implementation("androidx.security:security-crypto:1.1.0")
    implementation("androidx.datastore:datastore-preferences:1.1.1")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")

    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.6.1")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
