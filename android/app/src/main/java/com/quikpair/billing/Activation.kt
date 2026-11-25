package com.quikpair.billing

import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * "This tablet" on the website (docs/24 §3.3f): activation, exactly as a shop PC does it (desktop/src/licence.ts) —
 * the business admin's sign-in or an activation key, sent to /api/licence/activate with this tablet's id. The website
 * gives back a signed licence (plan, bill series S1/S2…, dates) and a device token.
 *   - the licence goes in the shop's data folder (offline/data/licence.txt): the offline engine reads it, renews it,
 *     and the app server checks it, as on a PC;
 *   - the token is sealed with a key kept in the Android Keystore (never leaves this tablet, not in any backup) and
 *     handed to the engine only when it starts.
 * The tablet's id: SHA-256 of the Android ID — itself different per app signing key, user and device — with the
 * app's signing certificate; it stays the same across reinstalls, so a reinstalled tablet keeps its slot and series.
 */
class Activation(private val app: Context) {
    private val base get() = File(app.noBackupFilesDir, "offline")
    val licenceFile get() = File(File(base, "data"), "licence.txt")
    private val tokenFile get() = File(base, "device.token")

    fun activated(): Boolean = licenceFile.exists() && token() != null

    /** What the licence says — read without checking the signature (the engine and the app server check it). */
    fun info(): JSONObject? = runCatching {
        val body = licenceFile.readText().trim().substringBefore('.')
        JSONObject(String(Base64.decode(body, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)))
    }.getOrNull()

    fun syncs(): Boolean = info()?.optJSONArray("setups")?.let { a -> (0 until a.length()).any { a.optString(it) in SYNC_SETUPS } } == true

    @SuppressLint("HardwareIds")
    fun machineHash(): String {
        val id = Settings.Secure.getString(app.contentResolver, Settings.Secure.ANDROID_ID) ?: ""
        return sha256("android|$id|${signingCert()}|${app.packageName}")
    }

    private fun signingCert(): String = runCatching {
        val pm = app.packageManager
        val sig = if (Build.VERSION.SDK_INT >= 28)
            pm.getPackageInfo(app.packageName, PackageManager.GET_SIGNING_CERTIFICATES).signingInfo?.apkContentsSigners?.firstOrNull()
        else @Suppress("DEPRECATION") pm.getPackageInfo(app.packageName, PackageManager.GET_SIGNATURES).signatures?.firstOrNull()
        sig?.toByteArray()?.let { sha256(it) } ?: ""
    }.getOrDefault("")

    /**
     * Network thread. `input`: {"method":"login","email","password"} or {"method":"key","key"}. Saves licence + token on
     * success and answers {"ok":true,"business","node","syncs"} or {"ok":false,"error"}.
     */
    fun activate(appUrl: String, input: JSONObject): JSONObject {
        val body = JSONObject()
            .put("method", input.optString("method"))
            .put("machineHash", machineHash())
            .put("name", "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(80))
            .put("platform", "android")
            .put("appVersion", BuildConfig.VERSION_NAME)
        when (input.optString("method")) {
            "login" -> body.put("email", input.optString("email").trim()).put("password", input.optString("password"))
            "key" -> body.put("key", input.optString("key").trim().uppercase().replace(Regex("\\s+"), ""))
            else -> return fail("Choose sign-in or activation key")
        }
        val r = runCatching { post(URL(URL(appUrl), "/api/licence/activate"), body) }.getOrElse { return fail("Can't reach ${URL(appUrl).host} — check the internet and try again") }
        if (!r.optBoolean("ok")) return fail(r.optString("error").ifBlank { "Activation failed" })
        val licence = r.optString("licence"); val token = r.optString("token")
        if (licence.isBlank() || token.isBlank()) return fail("The website's answer was incomplete — try again")
        licenceFile.parentFile?.mkdirs()
        val tmp = File(licenceFile.path + ".tmp"); tmp.writeText(licence); tmp.renameTo(licenceFile)
        saveToken(token)
        return JSONObject().put("ok", true).put("business", r.optString("business")).put("node", r.optString("nodeCode")).put("syncs", syncs())
    }

    /** Forget the activation (the slot on the website stays until the admin removes it in Settings › Devices). */
    fun clear() { licenceFile.delete(); tokenFile.delete() }

    fun token(): String? = runCatching {
        val raw = tokenFile.readBytes()
        val c = Cipher.getInstance(AES)
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw.copyOfRange(0, 12)))
        String(c.doFinal(raw.copyOfRange(12, raw.size)))
    }.getOrNull()

    private fun saveToken(token: String) {
        val c = Cipher.getInstance(AES)
        c.init(Cipher.ENCRYPT_MODE, key())
        base.mkdirs()
        val tmp = File(tokenFile.path + ".tmp")
        tmp.writeBytes(c.iv + c.doFinal(token.toByteArray()))
        tmp.renameTo(tokenFile)
    }

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        g.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        return g.generateKey()
    }

    private fun post(url: URL, body: JSONObject): JSONObject {
        val c = url.openConnection() as HttpURLConnection
        try {
            c.requestMethod = "POST"; c.connectTimeout = 15_000; c.readTimeout = 30_000; c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            c.outputStream.use { it.write(body.toString().toByteArray()) }
            val stream = if (c.responseCode in 200..299) c.inputStream else c.errorStream ?: c.inputStream
            return JSONObject(stream.bufferedReader().use { it.readText() })
        } finally { c.disconnect() }
    }

    private fun fail(error: String) = JSONObject().put("ok", false).put("error", error)

    companion object {
        private const val ALIAS = "billing_device_token"
        private const val AES = "AES/GCM/NoPadding"
        private val SYNC_SETUPS = setOf("hub_sync", "per_pc")
        private fun sha256(s: String) = sha256(s.toByteArray())
        private fun sha256(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }
    }
}
