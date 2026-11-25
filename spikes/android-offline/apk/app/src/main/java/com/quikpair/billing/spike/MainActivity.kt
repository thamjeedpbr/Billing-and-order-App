package com.quikpair.billing.spike

import android.app.Activity
import android.os.Bundle
import android.util.Log
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.TextView
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.zip.ZipInputStream

/**
 * A0 trial (docs/24 §3.3a): can an installed Android app run the app's own server and database?
 *
 * On start it unpacks assets/payload.zip (PGlite, the desktop server build, Node's libraries) into the app's private
 * storage, then starts three Node programs the way the desktop app does (desktop/src/server.ts):
 *   1. the database  — pglite/pg-server.mjs on 127.0.0.1:55440
 *   2. the schema    — server/boot.cjs (migrations, custom SQL, permissions)
 *   3. the app server — server/app/server.js on 127.0.0.1:3317
 * and shows http://127.0.0.1:3317 in a WebView. Node itself is lib/arm64-v8a/libnode.so: Android (target 29+) only
 * starts programs from the app's native library folder. Every step is timed to logcat under the tag BOSPIKE.
 */
class MainActivity : Activity() {
    private val tag = "BOSPIKE"
    private val procs = mutableListOf<Process>()
    private lateinit var status: TextView
    private lateinit var root: File

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        status = TextView(this).apply { textSize = 16f; setPadding(48, 96, 48, 48) }
        setContentView(status)
        root = File(filesDir, "bo")
        Thread {
            try { start() } catch (e: Throwable) { Log.e(tag, "failed", e); say("FAILED: $e") }
        }.start()
    }

    override fun onDestroy() {
        procs.forEach { it.destroy() }
        super.onDestroy()
    }

    private fun say(s: String) {
        Log.i(tag, s)
        runOnUiThread { status.append(s + "\n") }
    }

    private fun start() {
        val t0 = System.currentTimeMillis()
        unpack()
        val t1 = System.currentTimeMillis()
        File(root, "tmp").mkdirs(); File(root, "home").mkdirs(); File(root, "data").mkdirs()
        val url = "postgres://postgres:postgres@127.0.0.1:55440/postgres"

        // 1. the database
        val pgLog = File(root, "tmp/pg.log").apply { delete() }
        val pg = node(root, pgLog, emptyMap(), "--liftoff-only", "pglite/pg-server.mjs", "--port", "55440", "--data", File(root, "data/pg").path, "--max", "8")
        waitFor("the database", 120_000) { if (!pg.isAlive) throw IllegalStateException("the database stopped: " + pgLog.readText().takeLast(600)); pgLog.exists() && pgLog.readText().contains("\"ready\"") }
        val t2 = System.currentTimeMillis()
        say("database open: ${t2 - t1} ms  ${pgLog.readText().trim()}")

        // 2. the schema
        val bootLog = File(root, "tmp/boot.log").apply { delete() }
        val boot = node(File(root, "server"), bootLog, mapOf("DATABASE_URL" to url, "DESKTOP_MIGRATIONS_DIR" to File(root, "server/drizzle").path, "DESKTOP_NODE" to "P1"), "boot.cjs")
        val code = boot.waitFor()
        val t3 = System.currentTimeMillis()
        if (code != 0) throw IllegalStateException("schema failed ($code): " + bootLog.readText().takeLast(600))
        say("schema check: ${t3 - t2} ms")

        // 3. the app server
        val secretFile = File(root, "home/secret")
        if (!secretFile.exists()) secretFile.writeText(UUID.randomUUID().toString() + UUID.randomUUID().toString())
        val secret = secretFile.readText()
        val srvLog = File(root, "tmp/srv.log").apply { delete() }
        val srv = node(File(root, "server/app"), srvLog, mapOf(
            "NODE_ENV" to "production", "APP_RUNTIME" to "desktop", "PORT" to "3317", "HOSTNAME" to "127.0.0.1",
            "DATABASE_URL" to url, "APP_SECRET" to secret, "JOB_RUNNER_SECRET" to secret,
            "DESKTOP_DATA_DIR" to File(root, "home").path, "NEXT_TELEMETRY_DISABLED" to "1",
        ), "server.js")
        var health = ""
        waitFor("the app server", 120_000) {
            if (!srv.isAlive) throw IllegalStateException("the app server stopped: " + srvLog.readText().takeLast(600))
            try {
                val c = URL("http://127.0.0.1:3317/api/health").openConnection() as HttpURLConnection
                c.connectTimeout = 500; c.readTimeout = 2000
                if (c.responseCode == 200) { health = c.inputStream.bufferedReader().readText(); true } else false
            } catch (_: Exception) { false }
        }
        val t4 = System.currentTimeMillis()
        say("server answering: ${t4 - t3} ms  $health")
        say("TOTAL unpack ${t1 - t0} ms + start ${t4 - t1} ms = ${t4 - t0} ms")

        runOnUiThread {
            val web = WebView(this)
            web.settings.javaScriptEnabled = true
            web.settings.domStorageEnabled = true
            web.webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, u: String) { Log.i(tag, "page shown: $u after ${System.currentTimeMillis() - t0} ms") }
            }
            setContentView(web)
            web.loadUrl("http://127.0.0.1:3317/")
        }
    }

    /** assets/payload.zip → files/bo, once per installed build. */
    private fun unpack() {
        val stamp = packageManager.getPackageInfo(packageName, 0).lastUpdateTime
        val marker = File(root, ".unpacked-$stamp")
        if (marker.exists()) return
        val t = System.currentTimeMillis()
        val data = File(root, "data")
        val keep = File(filesDir, "data-keep")
        if (data.exists()) data.renameTo(keep) // an app update must never lose the shop's data
        root.deleteRecursively(); root.mkdirs()
        var n = 0
        ZipInputStream(assets.open("payload.zip").buffered(1 shl 16)).use { zip ->
            var e = zip.nextEntry
            while (e != null) {
                val f = File(root, e.name)
                if (!f.canonicalPath.startsWith(root.canonicalPath + File.separator)) throw SecurityException("bad path in payload: ${e.name}")
                if (e.isDirectory) f.mkdirs() else { f.parentFile?.mkdirs(); f.outputStream().buffered(1 shl 16).use { zip.copyTo(it) }; n++ }
                e = zip.nextEntry
            }
        }
        if (keep.exists()) keep.renameTo(data)
        marker.createNewFile()
        say("unpacked $n files in ${System.currentTimeMillis() - t} ms")
    }

    private fun node(dir: File, log: File, env: Map<String, String>, vararg args: String): Process {
        val exe = File(applicationInfo.nativeLibraryDir, "libnode.so").path
        val pb = ProcessBuilder(listOf(exe) + args).directory(dir).redirectErrorStream(true).redirectOutput(log)
        val e = pb.environment()
        e["LD_LIBRARY_PATH"] = File(root, "lib").path
        e["HOME"] = File(root, "home").path
        e["TMPDIR"] = File(root, "tmp").path
        e.putAll(env)
        return pb.start().also { procs += it }
    }

    private fun waitFor(what: String, timeoutMs: Long, ready: () -> Boolean) {
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) { if (ready()) return; Thread.sleep(25) }
        throw IllegalStateException("$what did not start within ${timeoutMs / 1000} s")
    }
}
