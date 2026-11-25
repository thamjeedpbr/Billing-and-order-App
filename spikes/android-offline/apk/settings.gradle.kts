// A0 trial only (docs/24 §3.3a): a throwaway app that starts Node, PGlite and the app server inside Android's app
// sandbox and shows the result in a WebView. Not the tablet app (android/).
pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); mavenCentral() }
}
rootProject.name = "billing-offline-spike"
include(":app")
