package com.quikpair.billing

import android.os.Handler
import android.os.Looper
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Website → shop PC fallback on the tablet (docs/18 §7d) — the same rules as the desktop app's fallback.ts:
 * - every 5 s ask whether the website answers; two misses (or a page that fails to load) → open the first shop PC that
 *   answers and holds this business, on the same page; if none of the saved ones answers, look on the Wi-Fi (at most
 *   every 30 s);
 * - on the shop PC, go back to the website once it answers twice in a row and nobody has touched the tablet for 15 s.
 * Checks run on a background thread; everything that touches the page runs on the main thread (`ui`).
 */
class Fallback(
    private val appUrl: String,
    private val hosts: () -> Net.Hosts?,
    private val ui: Ui,
) {
    interface Ui {
        /** The page now showing (main thread only), to carry the path over. */
        fun currentUrl(): String?
        fun load(url: String)
        fun showOffline(backTo: String, hostsLabel: String?)
        fun isOfflinePage(url: String?): Boolean
        fun notify(text: String)
        fun changed()
    }

    @Volatile var via: Net.Host? = null; private set
    private val website = originOf(appUrl)
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadScheduledExecutor()
    private var down = 0
    private var up = 0
    private var hostMiss = 0
    @Volatile private var lastInput = System.currentTimeMillis()
    private var lastScan = 0L
    @Volatile private var path = "/"

    fun start() { worker.scheduleWithFixedDelay({ tick() }, TICK_MS, TICK_MS, TimeUnit.MILLISECONDS) }
    fun stop() { worker.shutdownNow() }
    fun input() { lastInput = System.currentTimeMillis() }

    /** A page of the website or the shop PC failed to load: check now. */
    fun loadFailed() { worker.execute { if (via == null) down = maxOf(down, 1) else hostMiss = maxOf(hostMiss, 1); tick() } }

    /** Main thread, on every page start: remember the path (/pos stays /pos when switching). */
    fun pageStarted(url: String) {
        val o = originOf(url) ?: return
        if (o == website || o == via?.origin) path = pathOf(url)
    }

    private fun list(): Net.Hosts? = hosts()?.takeIf { it.enabled && it.hosts.isNotEmpty() }

    private fun tick() {
        try {
            val h = list()
            val current = via
            if (current == null) {
                if (h == null) { down = 0; return }
                if (Net.websiteUp(appUrl)) { down = 0; return }
                if (++down < 2) return
                toHost(h)
                return
            }
            if (h == null) { toWebsite(back = false); return }
            if (Net.websiteUp(appUrl)) {
                if (++up >= 2 && System.currentTimeMillis() - lastInput >= IDLE_MS) toWebsite(back = true)
                return
            }
            up = 0
            // the shop PC itself went away: the next one, or the offline screen
            if (Net.checkHost(current.address, current.port, h.business.ifEmpty { null }) is Net.Check.Ok) { hostMiss = 0; return }
            if (++hostMiss < 2) return
            via = null
            main.post { ui.changed() }
            toHost(h)
        } catch (_: Exception) { /* a check that blew up counts as nothing this round */ }
    }

    private fun toHost(h: Net.Hosts) {
        val candidates = h.hosts.toMutableList()
        val business = h.business.ifEmpty { null }
        val now = System.currentTimeMillis()
        var found = candidates.firstOrNull { Net.checkHost(it.address, it.port, business) is Net.Check.Ok }
        // none of the saved addresses: look for the shop PC on this Wi-Fi (its address may have changed)
        if (found == null && now - lastScan >= SCAN_EVERY_MS) {
            lastScan = now
            found = Net.findHosts(business, h.hosts.map { it.port }).firstOrNull()?.host
                ?.let { f -> f.copy(name = f.name.ifBlank { h.hosts.firstOrNull()?.name ?: "" }) }
        }
        if (found != null) {
            via = found; hostMiss = 0; up = 0
            val target = found.origin + path
            main.post {
                ui.load(target)
                ui.notify("No internet — switched to the shop PC ${found.label}. Bills are saved there.")
                ui.changed()
            }
            return
        }
        val label = h.hosts.joinToString(", ") { it.label }
        main.post { if (!ui.isOfflinePage(ui.currentUrl())) ui.showOffline(website + path, label) }
    }

    private fun toWebsite(back: Boolean) {
        via = null; up = 0; down = 0
        val target = website + path
        main.post {
            ui.load(target)
            if (back) ui.notify("The internet is back — this tablet is on the website again.")
            ui.changed()
        }
    }

    companion object {
        const val TICK_MS = 5_000L
        const val IDLE_MS = 15_000L
        const val SCAN_EVERY_MS = 30_000L

        fun originOf(url: String?): String? = try {
            val u = java.net.URI(url ?: return null)
            if (u.scheme != "http" && u.scheme != "https") null
            else "${u.scheme}://${u.host}" + (if (u.port != -1) ":${u.port}" else "")
        } catch (_: Exception) { null }

        fun pathOf(url: String): String = try {
            val u = java.net.URI(url)
            (u.rawPath?.ifEmpty { "/" } ?: "/") + (u.rawQuery?.let { "?$it" } ?: "")
        } catch (_: Exception) { "/" }
    }
}
