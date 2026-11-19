package com.quikpair.billing

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.pm.PackageManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.print.PrintAttributes
import android.print.PrintManager
import android.view.MotionEvent
import android.view.WindowInsets
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * The Android tablet app (docs/23-android-app.md). On first start it asks how this tablet connects (connect.html):
 * - **Online** — the website full-screen, as the desktop app's "Open the website" mode does on a PC, with the shop PC
 *   fallback (Fallback.kt) when the internet drops;
 * - **Shop PC** — straight to the shop PC on the Wi-Fi (a company that runs offline only, or wants its tablets on the
 *   PC): found by itself on the Wi-Fi or typed in, remembered with its business so a new IP address is found again.
 * The choice stays until changed (sign-in page, user menu, offline screen). A small bridge the web app reads as
 * `window.desktop` (src/lib/desktop.ts) adds the shop PC list, Check / Find on Settings › Business, and printing.
 */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private var fallback: Fallback? = null
    private val appUrl = BuildConfig.APP_URL
    private val activation by lazy { Activation(applicationContext) }
    private val website = Fallback.originOf(BuildConfig.APP_URL)
    private val io = Executors.newCachedThreadPool()
    private val printers by lazy { BluetoothPrinters(this) }
    private val btWork = Executors.newSingleThreadExecutor() // one Bluetooth print at a time
    private val btWaiting = mutableListOf<Int>() // printer lists waiting for the "Nearby devices" permission
    private val ui = Handler(Looper.getMainLooper())
    private val prefs by lazy { getSharedPreferences("billing", Context.MODE_PRIVATE) }

    /** The origin of the page now showing — the bridge only answers the website / the shop PC in use. */
    @Volatile private var pageOrigin: String? = null
    /** The page now showing is one of the app's own (connect / offline screen) — only those may change the connection. */
    @Volatile private var onAsset = false
    /** Shop PC mode: the page to go back to once the PC answers again. */
    @Volatile private var hostPath = "/"

    /** "This tablet" mode (docs/24 §3): the server and database on the tablet itself, and where it answers. */
    private var offline: OfflineHost? = null
    @Volatile private var tabletOrigin: String? = null
    @Volatile private var tabletPath = "/"

    private fun savedHosts(): Net.Hosts? = prefs.getString("hosts", null)?.let { Net.parseHosts(it) }

    /** The connection chosen on this tablet: "online", "host" (a shop PC), "tablet" (this tablet itself), or null — not chosen yet. */
    private fun mode(): String? = prefs.getString("mode", null)

    data class ShopPc(val host: Net.Host, val business: String?)
    private fun shopPc(): ShopPc? {
        val a = prefs.getString("pc_address", null) ?: return null
        val p = prefs.getInt("pc_port", 0)
        if (!Net.goodAddress(a) || p !in 1..65535) return null
        return ShopPc(Net.Host(prefs.getString("pc_name", "") ?: "", a, p), prefs.getString("pc_business", null))
    }

    private fun homeOrigin(): String? = when (mode()) { "host" -> shopPc()?.host?.origin; "tablet" -> tabletOrigin; else -> website }

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        web = WebView(this)
        setContentView(FrameLayout(this).apply { addView(web); keepClearOfSystemBars(this) })
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false // the POS's tick / chime and the spoken total
            setSupportZoom(false)
            userAgentString = "$userAgentString BillingOrdersTablet/${BuildConfig.VERSION_NAME}"
        }
        web.addJavascriptInterface(Bridge(), "BillingAndroid")
        web.addJavascriptInterface(Connect(), "BillingConnect")
        web.webChromeClient = Chrome()
        web.webViewClient = Client()
        // a tablet in use never jumps back to the website mid-bill
        web.setOnTouchListener { _, e -> if (e.action == MotionEvent.ACTION_DOWN) fallback?.input(); false }

        val restored = savedInstanceState != null && web.restoreState(savedInstanceState) != null
        if (mode() == "online") startFallback()
        if (!restored) open()
    }

    override fun onResume() {
        super.onResume()
        if (BuildConfig.SELF_UPDATE && !BuildConfig.OFFLINE) checkForUpdate() // the offline trial is its own app: the store version is not its update
        // Android may have stopped the tablet's own server while the app was in the background
        if (mode() == "tablet" && offline != null && offline?.state !is OfflineHost.State.Ready && offline?.state !is OfflineHost.State.Starting && web.url?.startsWith(ACTIVATE_PAGE) != true) startTablet()
    }

    /**
     * Android 15+ draws an app targeting 35+ under the status and navigation bars, and doesn't shrink it for the keyboard
     * (adjustResize no longer does): keep the page clear of the bars, the camera cut-out and the keyboard.
     */
    private fun keepClearOfSystemBars(root: FrameLayout) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) return
        root.setOnApplyWindowInsetsListener { v, insets ->
            val b = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
            v.setPadding(b.left, b.top, b.right, b.bottom)
            WindowInsets.CONSUMED
        }
    }
    override fun onSaveInstanceState(outState: Bundle) { super.onSaveInstanceState(outState); web.saveState(outState) }
    override fun onDestroy() { ui.removeCallbacksAndMessages(null); fallback?.stop(); offline?.stop(); io.shutdownNow(); web.destroy(); super.onDestroy() }

    @Deprecated("Back goes back in the page history first")
    override fun onBackPressed() { if (web.canGoBack()) web.goBack() else @Suppress("DEPRECATION") super.onBackPressed() }

    /** Where this tablet goes: the connect screen until a connection is chosen, else the website or the shop PC. */
    private fun open() {
        when (mode()) {
            "online" -> web.loadUrl(appUrl)
            "host" -> shopPc()?.let { web.loadUrl(it.host.origin + "/") } ?: showConnect()
            "tablet" -> if (OfflineHost.included(this)) startTablet() else showConnect()
            else -> showConnect()
        }
    }

    private fun startFallback() {
        fallback?.stop()
        fallback = Fallback(appUrl, ::savedHosts, object : Fallback.Ui {
            override fun currentUrl() = web.url
            override fun load(url: String) = web.loadUrl(url)
            override fun showOffline(backTo: String, hostsLabel: String?) = showOfflinePage(backTo, hostsLabel)
            override fun isOfflinePage(url: String?) = url?.startsWith(OFFLINE_PAGE) == true
            override fun notify(text: String) = Toast.makeText(this@MainActivity, text, Toast.LENGTH_LONG).show()
            override fun changed() {}
        }).also { it.start() }
    }

    /**
     * "This tablet": show the starting screen, start the tablet's own server (or find it running) and open it when it
     * says it is ready. Called again whenever its page fails to load — Android may stop the server at any time.
     */
    private fun startTablet() {
        fallback?.stop(); fallback = null
        ui.removeCallbacks(hostRetry)
        // not activated yet: the activation screen first (a development build may also try it without: "tablet_trial")
        if (!activation.activated() && !(BuildConfig.DEBUG && prefs.getBoolean("tablet_trial", false))) { web.loadUrl(ACTIVATE_PAGE); return }
        if (web.url?.startsWith(STARTING_PAGE) != true) web.loadUrl(STARTING_PAGE)
        val host = offline ?: OfflineHost(applicationContext) { s -> ui.post { tabletState(s) } }.also { offline = it }
        val now = host.state
        if (now is OfflineHost.State.Ready) tabletState(now) else host.ensure()
    }

    private fun tabletState(s: OfflineHost.State) {
        if (mode() != "tablet") return
        when (s) {
            is OfflineHost.State.Ready -> {
                tabletOrigin = "http://127.0.0.1:${s.port}"
                if (web.url?.startsWith(STARTING_PAGE) == true) web.loadUrl(tabletOrigin + tabletPath)
            }
            is OfflineHost.State.Starting -> startingNote(s.step, false, s.ownData)
            is OfflineHost.State.Failed -> startingNote(s.message, true)
            OfflineHost.State.Stopped -> {}
        }
    }

    /** Text for the starting screen (it also asks for it itself when it opens: Connect.tabletState). */
    private fun startingNote(text: String, failed: Boolean, ownData: Boolean = false) {
        if (web.url?.startsWith(STARTING_PAGE) != true) return
        web.evaluateJavascript("window.__starting && window.__starting(${JSONObject.quote(text)}, $failed, $ownData)", null)
    }

    private fun useTablet() {
        prefs.edit().putString("mode", "tablet").apply()
        tabletPath = "/"
        startTablet()
    }

    private fun leaveTablet() { offline?.stop(); offline = null; tabletOrigin = null }

    private fun showConnect() {
        ui.removeCallbacks(hostRetry)
        web.loadUrl(CONNECT_PAGE + (if (mode() == null) "?first=1" else ""))
    }

    /** Main thread: save the choice and go there. */
    private fun useOnline() {
        prefs.edit().putString("mode", "online").apply()
        leaveTablet()
        ui.removeCallbacks(hostRetry)
        startFallback()
        web.loadUrl(appUrl)
    }

    private fun useShopPc(pc: ShopPc) {
        prefs.edit().putString("mode", "host").putString("pc_address", pc.host.address).putInt("pc_port", pc.host.port)
            .putString("pc_name", pc.host.name).putString("pc_business", pc.business).apply()
        leaveTablet()
        fallback?.stop(); fallback = null
        hostPath = "/"
        web.loadUrl(pc.host.origin + "/")
    }

    private fun allowed(origin: String?) = origin != null && (origin == homeOrigin() || origin == fallback?.via?.origin)

    private fun showOfflinePage(backTo: String, hostsLabel: String?, mode: String? = null) {
        val q = "url=" + Uri.encode(backTo) + (hostsLabel?.let { "&host=" + Uri.encode(it) } ?: "") + (mode?.let { "&mode=$it" } ?: "")
        web.loadUrl("$OFFLINE_PAGE?$q")
    }

    /**
     * Shop PC mode, while its page can't be loaded: every 5 s ask the PC again; when it doesn't answer at its address,
     * look for the same business on the Wi-Fi (its address may have changed) at most every 30 s, then go back to the page.
     */
    @Volatile private var lastFind = 0L
    private val hostRetry: Runnable = object : Runnable {
        override fun run() {
            val pc = shopPc() ?: return
            if (mode() != "host" || web.url?.startsWith(OFFLINE_PAGE) != true) return
            val again = this
            io.execute {
                var to: ShopPc? = pc.takeIf { Net.checkHost(pc.host.address, pc.host.port, pc.business) is Net.Check.Ok }
                val now = System.currentTimeMillis()
                if (to == null && pc.business != null && now - lastFind >= 30_000) {
                    lastFind = now
                    to = Net.findHosts(pc.business, listOf(pc.host.port)).firstOrNull()
                        ?.let { f -> ShopPc(f.host.copy(name = f.host.name.ifBlank { pc.host.name }), pc.business) }
                }
                val found = to
                ui.post {
                    if (mode() != "host" || web.url?.startsWith(OFFLINE_PAGE) != true) return@post
                    if (found == null) { ui.postDelayed(again, 5_000); return@post }
                    val path = hostPath
                    if (found.host.address != pc.host.address || found.host.port != pc.host.port) {
                        useShopPc(found)
                        Toast.makeText(this@MainActivity, "Found the shop PC at its new address ${found.host.address}", Toast.LENGTH_LONG).show()
                    }
                    web.loadUrl(found.host.origin + path)
                }
            }
        }
    }

    /**
     * At most every 4 hours (on opening the app or coming back to it): a newer release → "Update available". "Later" asks
     * again the next day; no internet (shop PC mode, a drop) just means no check this time.
     */
    private fun checkForUpdate() {
        val now = System.currentTimeMillis()
        if (now - prefs.getLong("update_checked", 0) < UPDATE_EVERY_MS) return
        io.execute {
            val l = Updates.latest(appUrl) ?: return@execute
            prefs.edit().putLong("update_checked", now).apply()
            if (!Updates.newer(l.version, BuildConfig.VERSION_NAME)) return@execute
            if (now < prefs.getLong("update_later_${l.version}", 0)) return@execute
            runOnUiThread { if (!isFinishing && !isDestroyed) offerUpdate(l) }
        }
    }

    private fun offerUpdate(l: Updates.Latest) {
        AlertDialog.Builder(this)
            .setTitle("Update available")
            .setMessage("Version ${l.version} of the tablet app is ready — this tablet has ${BuildConfig.VERSION_NAME}.\n\n" +
                "Tap Download, then open the downloaded file and tap Update. Sign-ins and settings stay.")
            .setPositiveButton("Download") { _, _ ->
                val url = l.apk ?: ((website ?: appUrl).trimEnd('/') + "/download/android")
                try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: Exception) {}
            }
            .setNegativeButton("Later") { _, _ -> prefs.edit().putLong("update_later_${l.version}", System.currentTimeMillis() + 24 * 3600_000L).apply() }
            .show()
    }

    /** A page's camera request waiting for Android's camera permission; a file picker waiting for its result. */
    private var cameraAsk: PermissionRequest? = null
    private var filePick: ValueCallback<Array<Uri>>? = null

    /**
     * The page may use the camera (barcode / IMEI scan) — only the website or the shop PC in use, only the camera (never
     * the microphone), and only after Android's camera permission (asked once). Photo / ID-proof upload buttons get the
     * system file picker (gallery, files, or the camera app where the picker offers it).
     */
    private inner class Chrome : WebChromeClient() {
        override fun onPermissionRequest(request: PermissionRequest) {
            runOnUiThread {
                val wantsCamera = PermissionRequest.RESOURCE_VIDEO_CAPTURE in request.resources
                if (!wantsCamera || !allowed(Fallback.originOf(request.origin.toString()))) { request.deny(); return@runOnUiThread }
                if (checkSelfPermission(android.Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                } else {
                    cameraAsk?.deny()
                    cameraAsk = request
                    requestPermissions(arrayOf(android.Manifest.permission.CAMERA), REQ_CAMERA)
                }
            }
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) { if (cameraAsk == request) cameraAsk = null }

        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            filePick?.onReceiveValue(null)
            filePick = callback
            return try { startActivityForResult(params.createIntent(), REQ_FILE); true }
            catch (_: ActivityNotFoundException) { filePick = null; callback.onReceiveValue(null); false }
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_BLUETOOTH) {
            val ids = btWaiting.toList(); btWaiting.clear()
            for (id in ids) btWork.execute { bridgeAnswer(id, printers.list().toString()) }
            return
        }
        if (requestCode != REQ_CAMERA) return
        val ask = cameraAsk ?: return
        cameraAsk = null
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) ask.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
        else { ask.deny(); Toast.makeText(this, "Camera not allowed — turn it on in Android Settings › Apps › Billing & Orders", Toast.LENGTH_LONG).show() }
    }

    @Deprecated("Activity result of the file picker")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION") super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_FILE) return
        val cb = filePick ?: return
        filePick = null
        cb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url.toString()
            if (url.startsWith(ASSETS) || allowed(Fallback.originOf(url))) return false
            // anything else (WhatsApp, maps, payment links, the APK download…) opens outside the app
            try { startActivity(Intent(Intent.ACTION_VIEW, request.url)) } catch (_: Exception) {}
            return true
        }

        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
            onAsset = url.startsWith(ASSETS)
            pageOrigin = Fallback.originOf(url)
            if (mode() == "host" && pageOrigin != null && pageOrigin == shopPc()?.host?.origin) hostPath = Fallback.pathOf(url)
            if (mode() == "tablet" && pageOrigin != null && pageOrigin == tabletOrigin) tabletPath = Fallback.pathOf(url)
            fallback?.pageStarted(url)
        }

        override fun onPageFinished(view: WebView, url: String) {
            val host = fallback?.via ?: return
            if (!url.startsWith(host.origin)) return
            // a small note so staff know where their bills go; not clickable, never covers a button
            val text = JSONObject.quote("No internet — working on the shop PC ${host.label}. Bills are saved there and reach the website later.")
            view.evaluateJavascript("""(() => { if (document.getElementById("__shop_pc_note")) return; const n = document.createElement("div"); n.id = "__shop_pc_note";
                n.textContent = $text; n.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:2147483647;pointer-events:none;background:#0B3D91;color:#fff;font:600 12px/1.3 system-ui,sans-serif;padding:6px 10px;border-radius:8px;max-width:60vw;opacity:.92";
                document.body.appendChild(n); })()""", null)
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            val url = request.url.toString()
            val origin = Fallback.originOf(url)
            if (!allowed(origin)) return
            if (mode() == "tablet") {
                // the tablet's own server isn't answering (Android stopped it, or it is still starting): back to the
                // starting screen, start it again, and return to this page when it is ready
                tabletPath = Fallback.pathOf(url)
                startTablet()
                return
            }
            val pc = shopPc()
            if (mode() == "host" && pc != null && origin == pc.host.origin) {
                // the shop PC is off or moved: the offline screen, while it is asked again / looked for on the Wi-Fi
                hostPath = Fallback.pathOf(url)
                showOfflinePage(url, pc.host.label, "host")
                ui.removeCallbacks(hostRetry)
                ui.postDelayed(hostRetry, 1_000)
                return
            }
            // a shop PC page that failed: the offline screen goes back to the website's same page, never to that PC again
            val back = if (origin == website) url else (website ?: appUrl) + Fallback.pathOf(url)
            showOfflinePage(back, null)
            fallback?.loadFailed()
        }
    }

    /** window.BillingAndroid — adapted to window.desktop's shape by src/lib/desktop.ts. */
    private inner class Bridge {
        @JavascriptInterface fun version(): String = BuildConfig.VERSION_NAME

        /** How this tablet is connected, for the sign-in page and the user menu: {mode, label}. */
        @JavascriptInterface fun connection(): String {
            if (!allowed(pageOrigin)) return "{}"
            val pc = shopPc()
            if (mode() == "tablet") return JSONObject().put("mode", "tablet").put("label", "This tablet").toString()
            return if (mode() == "host" && pc != null) JSONObject().put("mode", "host").put("label", "Shop PC ${pc.host.label}").toString()
            else JSONObject().put("mode", "online").put("label", "Online").toString()
        }

        /** Sign-in page / user menu: open the connect screen (the choice itself is only made there). */
        @JavascriptInterface fun changeConnection() { if (allowed(pageOrigin)) ui.post { showConnect() } }

        /** The website hands over the company's shop PC list (every page, Settings › Business). */
        @JavascriptInterface fun rememberHosts(json: String): Boolean {
            if (pageOrigin != website) return false
            val h = Net.parseHosts(json) ?: return false
            prefs.edit().putString("hosts", Net.hostsJson(h)).apply()
            return true
        }

        /** Slow calls: answered through window.__billingAndroid.done(id, json). */
        @JavascriptInterface fun request(id: Int, op: String, json: String) {
            if (!allowed(pageOrigin)) return
            val v = try { JSONObject(json) } catch (_: Exception) { JSONObject() }
            when (op) {
                "print" -> runOnUiThread {
                    val pm = getSystemService(Context.PRINT_SERVICE) as PrintManager
                    pm.print("Billing & Orders", web.createPrintDocumentAdapter("Billing & Orders"), PrintAttributes.Builder().build())
                    answer(id, JSONObject().put("ok", true).toString())
                }
                "checkHost" -> io.execute {
                    answer(id, checkJson(Net.checkHost(v.optString("address").trim().lowercase(), v.optInt("port"), v.optString("business").ifEmpty { null })).toString())
                }
                // Bluetooth printers (BluetoothPrinters.kt): the paired ones, and one ticket's bytes to one of them
                "btList" -> runOnUiThread {
                    if (printers.allowed()) btWork.execute { answer(id, printers.list().toString()) }
                    else { btWaiting += id; if (btWaiting.size == 1) requestPermissions(arrayOf(BluetoothPrinters.CONNECT), REQ_BLUETOOTH) }
                }
                "btWrite" -> btWork.execute {
                    val bytes = runCatching { android.util.Base64.decode(v.optString("data"), android.util.Base64.DEFAULT) }.getOrNull()
                    answer(id, (if (bytes == null || bytes.isEmpty()) JSONObject().put("ok", false).put("error", "Nothing to print") else printers.write(v.optString("device"), bytes)).toString())
                }
                "findHosts" -> io.execute {
                    val ports = v.optJSONArray("ports")?.let { a -> (0 until minOf(a.length(), 5)).map { a.optInt(it) } } ?: emptyList()
                    answer(id, foundJson(Net.findHosts(v.optString("business").ifEmpty { null }, ports)).toString())
                }
            }
        }

        private fun answer(id: Int, json: String) = bridgeAnswer(id, json)

        /** This app can print to Bluetooth printers (src/lib/desktop.ts offers `bluetooth` only then). */
        @JavascriptInterface fun hasBluetooth(): Boolean = allowed(pageOrigin) && printers.present()
    }

    private fun bridgeAnswer(id: Int, json: String) = runOnUiThread {
        web.evaluateJavascript("window.__billingAndroid && window.__billingAndroid.done($id, ${JSONObject.quote(json)})", null)
    }

    /** window.BillingConnect — only for the app's own connect / offline screens (assets). */
    private inner class Connect {
        @JavascriptInterface fun state(): String {
            if (!onAsset) return "{}"
            val pc = shopPc()
            return JSONObject()
                .put("mode", mode() ?: JSONObject.NULL)
                .put("website", website ?: appUrl)
                .put("onLan", Net.onLan())
                .put("version", BuildConfig.VERSION_NAME)
                .put("offline", OfflineHost.included(this@MainActivity))
                .put("activated", activation.activated())
                .put("trial", BuildConfig.DEBUG) // a development build may try "This tablet" without activating
                .put("shopPc", pc?.let { JSONObject().put("name", it.host.name).put("address", it.host.address).put("port", it.host.port) } ?: JSONObject.NULL)
                .toString()
        }

        /** Every shop PC on this Wi-Fi (any business), fastest first — a few seconds. */
        @JavascriptInterface fun find(id: Int) {
            if (!onAsset) return
            val ports = listOfNotNull(shopPc()?.host?.port)
            io.execute { answer(id, foundJson(Net.findHosts(null, ports)).toString()) }
        }

        @JavascriptInterface fun websiteUp(id: Int) {
            if (!onAsset) return
            io.execute { answer(id, JSONObject().put("ok", Net.websiteUp(appUrl)).toString()) }
        }

        @JavascriptInterface fun useOnline() { if (onAsset) ui.post { this@MainActivity.useOnline() } }

        /** Keep the data on this tablet itself (only in a build that carries the offline engine). */
        @JavascriptInterface fun useTablet() { if (onAsset && OfflineHost.included(this@MainActivity)) ui.post { this@MainActivity.useTablet() } }

        /** The starting screen asks where the tablet's own server has got to, and asks for another try. */
        @JavascriptInterface fun tabletState(): String {
            if (!onAsset) return "{}"
            return when (val s = offline?.state) {
                is OfflineHost.State.Starting -> JSONObject().put("text", s.step).put("failed", false).put("ownData", s.ownData)
                is OfflineHost.State.Failed -> JSONObject().put("text", s.message).put("failed", true)
                else -> JSONObject().put("text", "Starting…").put("failed", false)
            }.toString()
        }
        @JavascriptInterface fun retryTablet() { if (onAsset && mode() == "tablet") ui.post { startTablet() } }

        /** The activation screen: sign-in or key → the website (Activation.kt); a running engine restarts with the licence. */
        @JavascriptInterface fun activate(id: Int, json: String) {
            if (!onAsset || !OfflineHost.included(this@MainActivity)) return
            io.execute {
                val r = runCatching { activation.activate(appUrl, JSONObject(json)) }.getOrElse { JSONObject().put("ok", false).put("error", "Activation failed — try again") }
                if (r.optBoolean("ok")) ui.post {
                    prefs.edit().remove("tablet_trial").apply()
                    offline?.let { if (it.state !is OfflineHost.State.Stopped) it.restart() }
                }
                answer(id, r.toString())
            }
        }
        /** Development builds: use "This tablet" without activating (no website, no licence check). */
        @JavascriptInterface fun skipActivation() {
            if (!onAsset || !BuildConfig.DEBUG) return
            ui.post { prefs.edit().putString("mode", "tablet").putBoolean("tablet_trial", true).apply(); tabletPath = "/"; startTablet() }
        }
        /** The starting screen, after the shop confirmed: delete the tablet's own business so the website's can come down. */
        @JavascriptInterface fun clearTabletData() {
            if (onAsset && mode() == "tablet" && (offline?.state as? OfflineHost.State.Starting)?.ownData == true) ui.post { offline?.restart(clearData = true) }
        }

        /** Connect to this shop PC (found or typed) — checked here first, so only a running billing app is ever saved. */
        @JavascriptInterface fun useShopPc(id: Int, address: String, port: Int, name: String) {
            if (!onAsset) return
            val a = address.trim().lowercase()
            io.execute {
                val r = Net.checkHost(a, port, null)
                answer(id, checkJson(r).toString())
                if (r is Net.Check.Ok) ui.post { this@MainActivity.useShopPc(ShopPc(Net.Host((r.pc ?: name).take(40), a, port), r.business)) }
            }
        }

        /** The offline screen's "Change connection". */
        @JavascriptInterface fun open() { if (onAsset) ui.post { showConnect() } }

        /** Keep the connection as it was (connect screen opened by mistake). */
        @JavascriptInterface fun back() { if (onAsset && mode() != null) ui.post { this@MainActivity.open() } }

        private fun answer(id: Int, json: String) = runOnUiThread {
            web.evaluateJavascript("window.__connect && window.__connect.done($id, ${JSONObject.quote(json)})", null)
        }
    }

    private fun checkJson(r: Net.Check) = when (r) {
        is Net.Check.Ok -> JSONObject().put("ok", true).put("ms", r.ms).put("hub", r.hub).put("pc", r.pc ?: JSONObject.NULL)
        is Net.Check.Fail -> JSONObject().put("ok", false).put("error", r.error)
    }

    private fun foundJson(found: List<Net.Found>) =
        JSONArray(found.map { f -> JSONObject().put("name", f.host.name).put("address", f.host.address).put("port", f.host.port).put("ms", f.ms) })

    companion object {
        const val ASSETS = "file:///android_asset/"
        const val OFFLINE_PAGE = "${ASSETS}offline.html"
        const val CONNECT_PAGE = "${ASSETS}connect.html"
        const val STARTING_PAGE = "${ASSETS}starting.html"
        const val ACTIVATE_PAGE = "${ASSETS}activate.html"
        const val UPDATE_EVERY_MS = 4 * 3600_000L
        const val REQ_CAMERA = 41
        const val REQ_FILE = 42
        const val REQ_BLUETOOTH = 43
    }
}
