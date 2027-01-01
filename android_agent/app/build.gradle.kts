import java.io.File
import java.io.StringReader
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
}

val keystorePropsText = providers.fileContents(
    rootProject.layout.projectDirectory.file("keystore.properties")
).asText.orNull

val keystoreProps = Properties().apply {
    if (!keystorePropsText.isNullOrBlank()) {
        load(StringReader(keystorePropsText))
    }
}

fun resolveSigningValue(propKey: String, envKey: String): String {
    val fromFile = keystoreProps.getProperty(propKey)?.trim().orEmpty()
    if (fromFile.isNotEmpty()) return fromFile
    return providers.environmentVariable(envKey).orNull?.trim().orEmpty()
}

val releaseStorePath = resolveSigningValue("storeFile", "SGL_KEYSTORE_PATH")
val releaseStorePassword = resolveSigningValue("storePassword", "SGL_KEYSTORE_PASSWORD")
val releaseKeyAlias = resolveSigningValue("keyAlias", "SGL_KEY_ALIAS")
val releaseKeyPassword = resolveSigningValue("keyPassword", "SGL_KEY_PASSWORD")

val releaseStoreFile = if (releaseStorePath.isNotEmpty()) {
    val rawFile = File(releaseStorePath)
    if (rawFile.isAbsolute) rawFile else rootProject.file(releaseStorePath)
} else {
    null
}

val hasReleaseSigning = releaseStoreFile != null &&
    releaseStoreFile.isFile &&
    releaseStorePassword.isNotEmpty() &&
    releaseKeyAlias.isNotEmpty() &&
    releaseKeyPassword.isNotEmpty()

val requireReleaseSigning = providers.gradleProperty("sgl.requireReleaseSigning").orNull == "true"
if (requireReleaseSigning && !hasReleaseSigning) {
    val missing = buildList {
        if (keystorePropsText.isNullOrBlank()) add("keystore.properties")
        if (releaseStorePath.isEmpty()) add("storeFile")
        if (releaseStoreFile == null || !releaseStoreFile.isFile) add("storeFileExists(${releaseStoreFile?.path ?: "none"})")
        if (releaseStorePassword.isEmpty()) add("storePassword")
        if (releaseKeyAlias.isEmpty()) add("keyAlias")
        if (releaseKeyPassword.isEmpty()) add("keyPassword")
    }
    throw GradleException(
        "Release signing credentials missing (${missing.joinToString(", ")}). Configure android_agent/keystore.properties or SGL_KEYSTORE_* env vars."
    )
}

android {
    namespace = "com.sgl.autosetup"
    compileSdk {
        version = release(36) {
            minorApiLevel = 1
        }
    }

    defaultConfig {
        applicationId = "com.sgl.autosetup"
        minSdk = 23
        targetSdk = 36
        versionCode = 3
        versionName = "1.2.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = releaseStoreFile
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            // Never fall back to the debug signing key. Without release credentials,
            // Gradle produces app-release-unsigned.apk.
            signingConfig = if (hasReleaseSigning) signingConfigs.getByName("release") else null
            isShrinkResources = true
            optimization {
                enable = true
            }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    testOptions {
        unitTests {
            isReturnDefaultValues = true
        }
    }
    androidResources {
        noCompress += listOf("apk", "conf", "xml")
    }
    packaging {
        resources {
            excludes += setOf(
                "META-INF/*.version",
                "META-INF/*.kotlin_module",
                "META-INF/AL2.0",
                "META-INF/LGPL2.1",
                "kotlin/**",
                "DebugProbesKt.bin"
            )
        }
    }
}

dependencies {
    implementation(libs.okhttp)
    testImplementation(libs.junit)
    testImplementation("org.json:json:20240303")
    androidTestImplementation(libs.espresso.core)
    androidTestImplementation(libs.ext.junit)
}