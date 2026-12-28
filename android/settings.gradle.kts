// Appli Android compagnon du module Communications de Memory (hors déploiement du Worker).
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
    plugins {
        id("com.android.application") version "8.7.3"
        id("org.jetbrains.kotlin.android") version "2.1.0"
        id("org.jetbrains.kotlin.jvm") version "2.1.0"
        id("org.jetbrains.kotlin.plugin.compose") version "2.1.0"
    }
}

dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "memory-compagnon"

// Logique pure (conversion, filtres, lots) : testable sur la JVM, sans SDK Android.
include(":core")

// L'appli elle-même : incluse seulement si un SDK Android est disponible (local.properties ou ANDROID_HOME).
if (file("local.properties").exists() || System.getenv("ANDROID_HOME") != null || System.getenv("ANDROID_SDK_ROOT") != null) {
    include(":app")
}
