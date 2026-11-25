package com.quikpair.billing

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.util.TimeZone
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.zip.ZipInputStream

/**
 * "This tablet" (docs/24 §3): the app's own server and database running on the tablet, so it bills with no shop PC
 * and no internet. The work is done by one Node program (tablet/host.ts, packed by `pnpm build:android`); this class
 * only looks after it:
 *   - unpacks the build (assets/payload.zip) once per version into storage Android never backs up,
 *   - starts Node — lib/arm64-v8a/libnode.so, because Android only starts programs from the app's native library
 *     folder — and waits for its {"ready":…} line,
 *   - keeps the program's stdin open: when this app dies, that pipe closes and the program shuts the database down
 *     by itself, so it never lives on as an orphan holding the data,
 *   - starts it again if Android kills it (Android 12+ may kill an app's child processes at any time).
 * The shop's data lives apart from the unpacked build and is never touched by an update.
 *
 * Only in builds made with -Poffline=true (BuildConfig.OFFLINE), which carry the build and Node.
 */
class OfflineHost(private val app: Context, private val onState: (State) -> Unit) {
    sealed class State {
        object Stopped : State()
        /** `ownData`: an activated tablet that was set up on its own first — it can't download until it is cleared. */
        data class Starting(val step: String, val ownData: Boolean = false) : State()
        data class Ready(val port: Int, val ms: Long) : State()
        data class Failed(val message: String) : State()
    }

    private val work = Executors.newSingleThreadExecutor()
    private val lock = Any()
    @Volatile private var process: Process? = null
    @Volatile private var wanted = false
    @Volatile var state: State = State.Stopped
        private set
    private val restarts = ArrayDeque<Long>()
    @Volatile private var gen = 0 // which start a watcher belongs to: an old one never restarts a newer engine
    @Volatile private var lastNews = 0L // the start timeout counts from the engine's last progress line
    private val activation = Activation(app)

    private val base get() = File(app.noBackupFilesDir, "offline")
    private val code get() = File(base, "code")
    /** The shop's data: database, uploaded files, the server's secret. Never inside `code`. */
    private val data get() = File(base, "data")

    /** Start it, or do nothing if it is already running or starting. */
    fun ensure() {
        wanted = true
        if (process?.isAlive == true || state is State.Starting) return
        set(State.Starting("Starting…"))
        work.execute { runCatching { start() }.onFailure { fail(it.message ?: it.toString()) } }
    }

    /** Stop it and wait until the database is closed (a few seconds at most). */
    fun stop() {
        wanted = false
        val p = process ?: run { set(State.Stopped); return }
        runCatching { p.outputStream.close() } // the program reads this as "the app closed" and shuts down cleanly
        work.execute {
            if (!p.waitFor(8, TimeUnit.SECONDS)) { p.destroy(); if (!p.waitFor(3, TimeUnit.SECONDS)) p.destroyForcibly() }
            process = null
            set(State.Stopped)
        }
    }

    /**
     * Stop it and start it again — after an activation, so it starts with the licence and token. With `clearData`: an
     * activated tablet that had a business of its own (set up before activation) can't take the website's, so the
     * tablet's own database and files are deleted — only after the shop said yes on screen — and the new start
     * downloads the website's business. The activation (licence, token) and the server secret stay.
     */
    fun restart(clearData: Boolean = false) {
        wanted = false
        gen++
        val p = process
        runCatching { p?.outputStream?.close() }
        set(State.Starting(if (clearData) "Clearing this tablet's own data…" else "Starting…"))
        work.execute {
            if (p != null && !p.waitFor(8, TimeUnit.SECONDS)) { p.destroy(); if (!p.waitFor(3, TimeUnit.SECONDS)) p.destroyForcibly() }
            process = null
            if (clearData) {
                for (d in listOf("pg", "files", "run")) File(data, d).deleteRecursively()
                Log.w(TAG, "cleared the tablet's own data for the website's business")
            }
            wanted = true
            runCatching { start() }.onFailure { fail(it.message ?: it.toString()) }
        }
    }

    private fun set(s: State) { state = s; onState(s) }
    private fun fail(message: String) { Log.e(TAG, message); set(State.Failed(message)) }

    private fun start() {
        val t0 = System.currentTimeMillis()
        val mine = ++gen
        unpack()
        data.mkdirs()
        stopStale()
        if (!wanted) { set(State.Stopped); return } // the connection was changed while this was getting ready
        set(State.Starting("Starting the database…"))
        val port = freePort()
        val node = File(app.applicationInfo.nativeLibraryDir, NODE)
        if (!node.canExecute()) throw IllegalStateException("This build has no offline engine in it ($NODE).")
        // --liftoff-only: without it the database engine's compiler takes ~1.3 GB for a moment at every start (docs/24 §3.3b)
        val pb = ProcessBuilder(node.path, "--liftoff-only", "host.cjs").directory(code).redirectErrorStream(true)
        pb.environment().apply {
            val libs = File(code, "lib")
            if (libs.isDirectory) put("LD_LIBRARY_PATH", libs.path) // only a trial build's Node needs loose libraries
            put("HOME", data.path)
            put("TMPDIR", app.cacheDir.path)
            put("TZ", TimeZone.getDefault().id)
            put("TABLET_DATA_DIR", data.path)
            put("TABLET_SERVER_DIR", code.path)
            put("PORT", port.toString())
            put("HOSTNAME", "127.0.0.1")
            put("TABLET_PARENT_PIPE", "1")
            put("TABLET_APP_VERSION", BuildConfig.VERSION_NAME)
            // activated (Activation.kt): the website, the token (unsealed only here), the licence key and this tablet's id
            val token = activation.token()
            if (token != null && activation.licenceFile.exists()) {
                put("DESKTOP_APP_URL", BuildConfig.APP_URL)
                put("DESKTOP_DEVICE_TOKEN", token)
                put("LICENCE_PUBLIC_KEY", BuildConfig.LICENCE_PUBLIC_KEY)
                put("DESKTOP_MACHINE_HASH", activation.machineHash())
            }
        }
        val p = pb.start()
        process = p
        val tail = ArrayDeque<String>()
        var ready = false
        Thread({
            runCatching {
                p.inputStream.bufferedReader().forEachLine { line ->
                    if (!ready && line.startsWith("{\"ready\"")) {
                        ready = true
                        val ms = System.currentTimeMillis() - t0
                        Log.i(TAG, "ready in $ms ms: $line")
                        set(State.Ready(JSONObject(line).optInt("port", port), ms))
                    } else if (!ready && line.startsWith("{\"progress\"")) {
                        // the first download of the business (an activated tablet on a sync plan)
                        lastNews = System.currentTimeMillis()
                        val j = runCatching { JSONObject(line) }.getOrNull()
                        if (j != null) set(State.Starting(j.optString("progress"), j.optBoolean("ownData")))
                        appendLog(line)
                    } else {
                        Log.i(TAG, line)
                        synchronized(tail) { tail.addLast(line); while (tail.size > 12) tail.removeFirst() }
                        appendLog(line)
                    }
                }
            }
            val code = runCatching { p.waitFor() }.getOrDefault(-1)
            if (process === p) process = null
            if (!wanted || gen != mine) return@Thread
            val why = when (code) {
                3 -> "This tablet's data is from a newer version of the app. Update the app."
                5 -> "The offline engine is already running."
                else -> "The offline engine stopped (code $code)." + synchronized(tail) { tail.lastOrNull()?.let { " $it" } ?: "" }
            }
            // Android killing it is normal: start again, but not in a loop — 3 times in 2 minutes, then say so
            val now = System.currentTimeMillis()
            val again = synchronized(lock) {
                while (restarts.isNotEmpty() && now - restarts.first() > 120_000) restarts.removeFirst()
                (code != 3 && restarts.size < 3).also { if (it) restarts.addLast(now) }
            }
            if (again) { Log.w(TAG, "$why Starting again."); set(State.Starting("Starting again…")); work.execute { Thread.sleep(800); runCatching { if (wanted) start() }.onFailure { fail(it.message ?: it.toString()) } } }
            else fail(why)
        }, "offline-host").start()
        work.execute {
            // a first start builds the whole database; anything longer than this is stuck
            lastNews = System.currentTimeMillis()
            while (process === p && p.isAlive && state is State.Starting && System.currentTimeMillis() < lastNews + START_TIMEOUT_MS) Thread.sleep(200)
            if (process === p && p.isAlive && state is State.Starting) { p.destroy(); fail("The offline engine did not start within ${START_TIMEOUT_MS / 1000} s.") }
        }
    }

    /** assets/payload.zip → code/, once per build (payload.version). Unpacked beside it, then swapped in whole. */
    private fun unpack() {
        val version = app.assets.open(VERSION_ASSET).bufferedReader().use { it.readText().trim() }
        val marker = File(code, ".version")
        if (marker.isFile && marker.readText() == version) return
        set(State.Starting("Getting ready — the first start takes a minute…"))
        val t = System.currentTimeMillis()
        val tmp = File(base, "code.new")
        tmp.deleteRecursively(); tmp.mkdirs()
        val root = tmp.canonicalPath + File.separator
        var n = 0
        ZipInputStream(app.assets.open(PAYLOAD_ASSET).buffered(1 shl 16)).use { zip ->
            var e = zip.nextEntry
            while (e != null) {
                val f = File(tmp, e.name)
                if (!f.canonicalPath.startsWith(root)) throw SecurityException("bad path in the offline build: ${e.name}")
                if (e.isDirectory) f.mkdirs() else { f.parentFile?.mkdirs(); f.outputStream().buffered(1 shl 16).use { zip.copyTo(it) }; n++ }
                e = zip.nextEntry
            }
        }
        File(tmp, ".version").writeText(version)
        code.deleteRecursively()
        if (!tmp.renameTo(code)) throw IllegalStateException("Could not put the offline build in place.")
        Log.i(TAG, "unpacked $n files in ${System.currentTimeMillis() - t} ms (version $version)")
    }

    /** A program left over from a killed app still holds the database: ask it to stop, then make it. */
    private fun stopStale() {
        val pid = runCatching { File(data, "run/host.pid").readText().trim().toInt() }.getOrNull() ?: return
        if (pid == android.os.Process.myPid() || !File("/proc/$pid").exists()) return
        Log.w(TAG, "stopping a leftover offline engine (process $pid)")
        android.os.Process.sendSignal(pid, 15)
        for (i in 0 until 40) { if (!File("/proc/$pid").exists()) return; Thread.sleep(100) }
        android.os.Process.killProcess(pid)
        Thread.sleep(300)
    }

    /** The same port every time when it is free: the page's saved cart and settings belong to the address. */
    private fun freePort(): Int {
        for (p in PORT until PORT + 10) if (runCatching { ServerSocket(p, 1, InetAddress.getLoopbackAddress()).close() }.isSuccess) return p
        return ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { it.localPort }
    }

    private fun appendLog(line: String) = runCatching {
        val f = File(data, "logs/host.log")
        f.parentFile?.mkdirs()
        if (f.length() > 1_000_000) f.renameTo(File(data, "logs/host.1.log"))
        f.appendText(line + "\n")
    }

    companion object {
        private const val TAG = "BillingOffline"
        private const val NODE = "libnode.so"
        private const val PAYLOAD_ASSET = "payload.zip"
        private const val VERSION_ASSET = "payload.version"
        private const val PORT = 3017
        private const val START_TIMEOUT_MS = 180_000L

        /**
         * This build carries the offline engine and may use it. For now only a debug build may: activation and the
         * licence are built (docs/24 §3.3f), but the mid-range tablet checks (power cut, battery) and our own Node
         * build are not (§3.3e).
         */
        fun included(app: Context): Boolean =
            BuildConfig.OFFLINE && BuildConfig.DEBUG && File(app.applicationInfo.nativeLibraryDir, NODE).exists() && runCatching { app.assets.open(VERSION_ASSET).close() }.isSuccess
    }
}
