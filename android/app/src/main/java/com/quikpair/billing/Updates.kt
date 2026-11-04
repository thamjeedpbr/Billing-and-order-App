package com.quikpair.billing

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * "Update available" for the tablet app (docs/23): the website's /download/latest says the newest release (the same
 * GitHub release the desktop app updates from) and where its APK is. Blocks: run it off the main thread.
 */
object Updates {
    data class Latest(val version: String, val apk: String?)

    fun latest(appUrl: String): Latest? = try {
        val c = URL(URL(appUrl), "/download/latest").openConnection() as HttpURLConnection
        c.connectTimeout = 5000; c.readTimeout = 5000; c.useCaches = false
        try {
            if (c.responseCode != 200) null
            else JSONObject(c.inputStream.bufferedReader().use { it.readText() }).let { j ->
                val v = j.optString("version")
                if (v.isEmpty() || j.isNull("version")) null else Latest(v, if (j.isNull("android")) null else j.optString("android").ifEmpty { null })
            }
        } finally { c.disconnect() }
    } catch (_: Exception) { null }

    /** Is version `a` newer than `b`? "0.3.0" > "0.2.10"; anything after a dash (0.3.0-beta) is ignored. */
    fun newer(a: String, b: String): Boolean {
        fun parts(v: String) = v.removePrefix("v").substringBefore('-').split('.').map { it.toIntOrNull() ?: 0 }
        val x = parts(a); val y = parts(b)
        for (i in 0 until maxOf(x.size, y.size)) {
            val d = x.getOrElse(i) { 0 } - y.getOrElse(i) { 0 }
            if (d != 0) return d > 0
        }
        return false
    }
}
