package com.quikpair.billing

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.pm.PackageManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
import android.util.Base64
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.WindowInsets
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.URLUtil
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
import java.io.File
import java.io.IOException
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
    private val notifyWaiting = mutableListOf<Int>() // switching on messages, waiting for the notification permission
    private val btWaiting = mutableListOf<Int>() // printer lists waiting for the "Nearby devices" permission
    private val ui = Handler(Looper.getMainLooper())
    private val prefs by lazy { getSharedPreferences("billing", Context.MODE_PRIVATE) }

    /** This tablet's id + secret for shop PCs (docs/18 §7h): made once, kept in the app's own storage. */
    private fun hubDeviceId(): String {
        prefs.getString("hub_device", null)?.let { if (Regex("^[A-Za-z0-9]{16,40}\\.[A-Za-z0-9]{24,64}$").matches(it)) return it }
        val abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        val rnd = java.security.SecureRandom()
        val pick = { n: Int -> (1..n).map { abc[rnd.nextInt(abc.length)] }.joinToString("") }
        val v = "${pick(20)}.${pick(32)}"
        prefs.edit().putString("hub_device", v).apply()
        return v
    }

    /** The name the shop PC lists this tablet under at first: the name set in Android's settings, else the model. */
    private fun tabletName(): String =
        (android.provider.Settings.Global.getString(contentResolver, "device_name")?.takeIf { it.isNotBlank() } ?: "${Build.MANUFACTURER} ${Build.MODEL}")
            .replace(Regex("[^\\x20-\\x7e]"), "").take(40).ifBlank { "Tablet" }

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
            // the shop PC tells devices apart by this id (docs/18 §7h, Settings › Shop PC › Devices) — a WebView can't add a
            // header to every request, but it sends its user agent on all of them
            userAgentString = "$userAgentString BillingOrdersTablet/${BuildConfig.VERSION_NAME} BoDevice/${hubDeviceId()} BoName/${Uri.encode(tabletName())}"
        }
        web.addJavascriptInterface(Bridge(), "BillingAndroid")
        web.addJavascriptInterface(Connect(), "BillingConnect")
        web.webChromeClient = Chrome()
        web.webViewClient = Client()
        web.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ -> download(url, userAgent, contentDisposition, mimeType) }
        // a tablet in use never jumps back to the website mid-bill (typing counts too: dispatchKeyEvent, Bridge.active)
        web.setOnTouchListener { _, e -> if (e.action == MotionEvent.ACTION_DOWN) fallback?.input(); false }
        io.execute { CaptureProvider.clean(this) }

        val back = savedInstanceState?.let { web.restoreState(it) }?.currentItem?.url
        if (mode() == "online") startFallback()
        // A restored page must still be one this tablet may show. After Android killed the app on a shop PC fallback
        // page, the new Fallback doesn't know that PC: the bridge would stay shut and every link would open in the
        // browser, with nothing ever going back to the website. Start again from the chosen connection instead.
        val restored = back != null && (back.startsWith(ASSETS) || allowed(Fallback.originOf(back)))
        if (!restored) open()
        // started again from the recent apps list: that order was opened the first time
        if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) openOrder(intent)
    }

    /** A tap on a new order's notification while the app is running. */
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); openOrder(intent) }
    private fun openOrder(intent: Intent) {
        val path = OrderPush.path(intent.getStringExtra(OrderPush.OPEN)) ?: return
        intent.removeExtra(OrderPush.OPEN)
        if (mode() == "online" && website != null) web.loadUrl(website + path)
    }

    private var inFront = false
    private fun seen() { onWebsite = inFront && pageOrigin != null && pageOrigin == website }
    override fun onPause() { inFront = false; seen(); super.onPause() }

    /** A hardware keyboard or a barcode scanner is use too (the idle check before going back to the website). */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean { fallback?.input(); return super.dispatchKeyEvent(event) }

    override fun onResume() {
        super.onResume()
        inFront = true; seen(); OrderPush.clear(this)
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

    // Android 16 no longer calls this for an app targeting it unless the activity opts out of predictive back:
    // android:enableOnBackInvokedCallback="false" in the manifest keeps Back going back in the page.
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
    /** "Take photo": the picker to fall back to while Android's camera permission is asked; the photo being taken. */
    private var photoAsk: WebChromeClient.FileChooserParams? = null
    private var photoFile: File? = null
    /** A page's "where am I" request waiting for Android's location permission. */
    private var locationAsk: Pair<String, GeolocationPermissions.Callback>? = null

    private fun has(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    /** The system file picker (gallery, files). */
    private fun openPicker(params: WebChromeClient.FileChooserParams): Boolean =
        try { startActivityForResult(params.createIntent(), REQ_FILE); true }
        catch (_: ActivityNotFoundException) { val cb = filePick; filePick = null; cb?.onReceiveValue(null); false }

    /** The camera app, saving into the app's own cache (CaptureProvider) — the photo never lands in the gallery. */
    private fun openCamera(): Boolean {
        val file = CaptureProvider.newFile(this)
        val uri = CaptureProvider.uriFor(this, file)
        val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, uri)
            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        intent.clipData = ClipData.newRawUri("photo", uri)
        return try { startActivityForResult(intent, REQ_PHOTO); photoFile = file; true }
        catch (_: Exception) { file.delete(); false } // no camera app
    }

    /**
     * The page may use the camera (barcode / IMEI scan) — only the website or the shop PC in use, only the camera (never
     * the microphone), and only after Android's camera permission (asked once). A "Take photo" button (an image input
     * with `capture`) opens the camera app; other upload buttons get the system file picker (gallery, files). The page
     * may ask where the tablet is (van-sales stops) — same origins, after Android's location permission.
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
            photoAsk = null
            photoFile?.delete(); photoFile = null
            if (params.isCaptureEnabled && params.acceptTypes.any { it.startsWith("image/") }) {
                if (!has(android.Manifest.permission.CAMERA)) {
                    // the manifest names CAMERA, so the camera app can only be opened once it is allowed
                    photoAsk = params
                    requestPermissions(arrayOf(android.Manifest.permission.CAMERA), REQ_CAMERA_PHOTO)
                    return true
                }
                if (openCamera()) return true
            }
            return openPicker(params)
        }

        override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
            runOnUiThread {
                if (!allowed(Fallback.originOf(origin))) { callback.invoke(origin, false, false); return@runOnUiThread }
                if (has(android.Manifest.permission.ACCESS_FINE_LOCATION) || has(android.Manifest.permission.ACCESS_COARSE_LOCATION)) {
                    callback.invoke(origin, true, false)
                } else {
                    locationAsk?.let { (o, cb) -> cb.invoke(o, false, false) }
                    locationAsk = origin to callback
                    requestPermissions(arrayOf(android.Manifest.permission.ACCESS_FINE_LOCATION, android.Manifest.permission.ACCESS_COARSE_LOCATION), REQ_LOCATION)
                }
            }
        }

        override fun onGeolocationPermissionsHidePrompt() { locationAsk = null }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_NOTIFY) {
            val ids = notifyWaiting.toList(); notifyWaiting.clear()
            for (id in ids) pushAddress(id)
            return
        }
        if (requestCode == REQ_BLUETOOTH) {
            val ids = btWaiting.toList(); btWaiting.clear()
            for (id in ids) btWork.execute { bridgeAnswer(id, printers.list().toString()) }
            return
        }
        val granted = grantResults.any { it == PackageManager.PERMISSION_GRANTED }
        val appName = getString(R.string.app_name)
        when (requestCode) {
            REQ_CAMERA -> {
                val ask = cameraAsk ?: return
                cameraAsk = null
                if (granted) ask.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                else { ask.deny(); Toast.makeText(this, "Camera not allowed — turn it on in Android Settings › Apps › $appName", Toast.LENGTH_LONG).show() }
            }
            REQ_CAMERA_PHOTO -> {
                val params = photoAsk ?: return
                photoAsk = null
                if (filePick == null) return
                // not allowed, or no camera app: the picker, so a photo already on the tablet can still be chosen
                if (!(granted && openCamera())) openPicker(params)
            }
            REQ_LOCATION -> {
                val (origin, callback) = locationAsk ?: return
                locationAsk = null
                callback.invoke(origin, granted, false)
                if (!granted) Toast.makeText(this, "Location not allowed — turn it on in Android Settings › Apps › $appName", Toast.LENGTH_LONG).show()
            }
        }
    }

    @Deprecated("Activity result of the file picker")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION") super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_FILE && requestCode != REQ_PHOTO) return
        val photo = photoFile
        photoFile = null
        val cb = filePick ?: run { photo?.delete(); return }
        filePick = null
        if (requestCode == REQ_FILE) { cb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data)); return }
        if (resultCode == RESULT_OK && photo != null && photo.length() > 0) cb.onReceiveValue(arrayOf(CaptureProvider.uriFor(this, photo)))
        else { photo?.delete(); cb.onReceiveValue(null) } // backed out of the camera
    }

    /**
     * A link the page asks to download. A file of the website / shop PC in use goes to Android's downloads, with the
     * sign-in cookie; a file the page built itself (blob: / data:) is read in the page and handed to Bridge.saveFile.
     */
    private fun download(url: String, userAgent: String?, contentDisposition: String?, mimeType: String?) {
        if (url.startsWith("blob:") || url.startsWith("data:")) {
            if (!allowed(pageOrigin)) return
            val name = JSONObject.quote(URLUtil.guessFileName(url, contentDisposition, mimeType))
            web.evaluateJavascript("""(async () => { try { const b = await (await fetch(${JSONObject.quote(url)})).blob(); const r = new FileReader();
                r.onload = () => { const s = String(r.result); BillingAndroid.saveFile($name, b.type || "", s.slice(s.indexOf(",") + 1)); };
                r.readAsDataURL(b); } catch (e) { BillingAndroid.saveFile($name, "", ""); } })()""", null)
            return
        }
        if (!allowed(Fallback.originOf(url))) { try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: Exception) {}; return }
        val name = safeName(URLUtil.guessFileName(url, contentDisposition, mimeType))
        try {
            val request = DownloadManager.Request(Uri.parse(url)).setTitle(name)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            if (!mimeType.isNullOrBlank()) request.setMimeType(mimeType)
            CookieManager.getInstance().getCookie(url)?.let { request.addRequestHeader("Cookie", it) }
            if (!userAgent.isNullOrBlank()) request.addRequestHeader("User-Agent", userAgent)
            // Android 10+: the shared Downloads folder needs no permission; before that, the app's own downloads folder
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
            else request.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, name)
            (getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(request)
            Toast.makeText(this, "Downloading $name — it will be in Downloads", Toast.LENGTH_LONG).show()
        } catch (_: Exception) {
            Toast.makeText(this, "Couldn't download $name on this tablet", Toast.LENGTH_LONG).show()
        }
    }

    private fun safeName(name: String) = name.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "_").trim().take(120).ifEmpty { "download" }

    /** Background thread: write a file into Downloads (Android 10+), or the app's own downloads folder before that. */
    private fun saveToDownloads(name: String, mime: String, bytes: ByteArray) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, name)
                put(MediaStore.Downloads.MIME_TYPE, mime.substringBefore(';').trim().ifEmpty { "application/octet-stream" })
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: throw IOException("no Downloads folder")
            try {
                (contentResolver.openOutputStream(uri) ?: throw IOException("can't write")).use { it.write(bytes) }
                contentResolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
            } catch (e: Exception) { contentResolver.delete(uri, null, null); throw e }
        } else {
            val dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: throw IOException("no storage")
            File(dir, name).writeBytes(bytes)
        }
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
            seen()
            if (mode() == "host" && pageOrigin != null && pageOrigin == shopPc()?.host?.origin) hostPath = Fallback.pathOf(url)
            if (mode() == "tablet" && pageOrigin != null && pageOrigin == tabletOrigin) tabletPath = Fallback.pathOf(url)
            fallback?.pageStarted(url)
        }

        override fun onPageFinished(view: WebView, url: String) {
            val host = fallback?.via ?: return
            if (!url.startsWith(host.origin)) return
            // a small note so staff know where their bills go; not clickable, never covers a button
            val text = JSONObject.quote("No internet — working on the shop PC ${host.label}. Bills are saved there and reach the website later.")
            // typing on the on-screen keyboard is use too (no touch on the page, no key event): tell the idle check
            view.evaluateJavascript("""(() => { if (!window.__shopPcActive) { window.__shopPcActive = true; let last = 0;
                const used = () => { const now = Date.now(); if (now - last > 2000) { last = now; try { BillingAndroid.active(); } catch (e) {} } };
                ["input", "keydown"].forEach((e) => document.addEventListener(e, used, true)); }
                if (document.getElementById("__shop_pc_note")) return; const n = document.createElement("div"); n.id = "__shop_pc_note";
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

        /** The page is being typed in (shop PC fallback): don't go back to the website mid-entry. */
        @JavascriptInterface fun active() { fallback?.input() }

        /**
         * A file the page made (src/lib/download.ts: a CSV export, a PDF, printer commands): written to the tablet's
         * Downloads folder, since a WebView can't download a blob: link. Called on a background thread.
         */
        @JavascriptInterface fun saveFile(name: String, mime: String, base64: String): Boolean {
            if (!allowed(pageOrigin)) return false
            val file = safeName(name)
            val ok = base64.isNotEmpty() && base64.length <= MAX_SAVE_BASE64 &&
                try { saveToDownloads(file, mime, Base64.decode(base64, Base64.DEFAULT)); true } catch (_: Exception) { false }
            val where = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) "Downloads" else "this app's Download folder"
            runOnUiThread { Toast.makeText(this@MainActivity, if (ok) "Saved in $where: $file" else "Couldn't save $file on this tablet", Toast.LENGTH_LONG).show() }
            return ok
        }

        /** Slow calls: answered through window.__billingAndroid.done(id, json). */
        @JavascriptInterface fun request(id: Int, op: String, json: String) {
            if (!allowed(pageOrigin)) return
            val v = try { JSONObject(json) } catch (_: Exception) { JSONObject() }
            when (op) {
                "print" -> runOnUiThread {
                    val pm = getSystemService(Context.PRINT_SERVICE) as PrintManager
                    val job = getString(R.string.app_name)
                    pm.print(job, web.createPrintDocumentAdapter(job), PrintAttributes.Builder().build())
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
                // new orders with the app closed (OrderPush.kt): the website's pages only, never a shop PC's
                "pushState" -> if (hasPush()) runOnUiThread {
                    OrderPush.address(this@MainActivity) { a ->
                        answer(id, JSONObject().put("allowed", OrderPush.allowed(this@MainActivity)).put("address", a ?: JSONObject.NULL).put("kept", OrderPush.kept(this@MainActivity) ?: JSONObject.NULL).toString())
                    }
                }
                "pushOn" -> if (hasPush()) runOnUiThread {
                    val ready = try { OrderPush.configure(this@MainActivity, v) } catch (_: Exception) { null }
                    if (ready != true) answer(id, pushFailed(if (ready == null) "google" else "restart"))
                    else if (Build.VERSION.SDK_INT >= 33 && !has(android.Manifest.permission.POST_NOTIFICATIONS)) {
                        notifyWaiting += id
                        if (notifyWaiting.size == 1) requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIFY)
                    } else pushAddress(id)
                }
                "pushKeep" -> if (hasPush()) {
                    OrderPush.keep(this@MainActivity, if (v.isNull("address")) null else v.optString("address").ifEmpty { null })
                    answer(id, "{}")
                }
                "findHosts" -> io.execute {
                    val ports = v.optJSONArray("ports")?.let { a -> (0 until minOf(a.length(), 5)).map { a.optInt(it) } } ?: emptyList()
                    answer(id, foundJson(Net.findHosts(v.optString("business").ifEmpty { null }, ports)).toString())
                }
            }
        }

        private fun answer(id: Int, json: String) = bridgeAnswer(id, json)

        /** This app can get new orders while closed (src/lib/desktop.ts offers `androidPush` only then). */
        @JavascriptInterface fun hasPush(): Boolean = !BuildConfig.OFFLINE && website != null && pageOrigin == website

        /** This app can print to Bluetooth printers (src/lib/desktop.ts offers `bluetooth` only then). */
        @JavascriptInterface fun hasBluetooth(): Boolean = allowed(pageOrigin) && printers.present()
    }

    private fun pushFailed(error: String) = JSONObject().put("ok", false).put("error", error).toString()
    private fun pushAddress(id: Int) {
        if (!OrderPush.allowed(this)) return bridgeAnswer(id, pushFailed("blocked"))
        OrderPush.address(this) { a -> bridgeAnswer(id, if (a == null) pushFailed("google") else JSONObject().put("ok", true).put("address", a).toString()) }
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
        const val REQ_CAMERA_PHOTO = 43
        const val REQ_PHOTO = 44
        const val REQ_LOCATION = 45
        /** The largest file a page may hand to saveFile: about 30 MB once decoded. */
        const val MAX_SAVE_BASE64 = 40_000_000
        const val REQ_BLUETOOTH = 46
        const val REQ_NOTIFY = 47
        /** The website is on screen right now, so its own alert rings (OrderPushService). */
        @Volatile var onWebsite = false
            private set
    }
}
