// The Android tablet app (docs/23-android-app.md): the website in a full-screen WebView, plus the shop PC fallback.
pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); mavenCentral() }
}
rootProject.name = "billing-tablet"
include(":app")
