package com.quikpair.billing

import org.json.JSONArray
import org.json.JSONObject
import java.net.ConnectException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.NoRouteToHostException
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.util.concurrent.Callable
import java.util.concurrent.Executors

/**
 * The network side of the shop PC fallback (docs/18 §7d, docs/23) — the same checks as the desktop app's fallback.ts /
 * lan-scan.ts: does the website answer, does a shop PC answer and hold this business, which shop PCs are on this Wi-Fi.
 * Every call blocks: run them off the main thread.
 */
object Net {
    data class Host(val name: String, val address: String, val port: Int) {
        val origin get() = "http://$address:$port"
        val label get() = if (name.isNotBlank()) "$name ($address)" else address
    }
    /** A shop PC that answered: where, how fast, and which business it holds (its global id). */
    data class Found(val host: Host, val ms: Long, val business: String?)
    data class Hosts(val business: String, val name: String, val enabled: Boolean, val hosts: List<Host>)

    sealed class Check {
        data class Ok(val ms: Long, val hub: Boolean, val pc: String?, val business: String?) : Check()
        data class Fail(val error: String) : Check()
    }

    /** The shop PC listens on the first free one of these (desktop/src/lan-scan.ts HUB_PORTS). */
    val HUB_PORTS = listOf(3017, 3018, 3019)

    private val IPV4 = Regex("^(25[0-5]|2[0-4]\\d|1?\\d?\\d)(\\.(25[0-5]|2[0-4]\\d|1?\\d?\\d)){3}$")
    private val HOSTNAME = Regex("^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$", RegexOption.IGNORE_CASE)
    private val DIGITS = Regex("^\\d+(\\.\\d+)*$")
    fun goodAddress(a: String) = IPV4.matches(a) || (HOSTNAME.matches(a) && !DIGITS.matches(a))

    /** What the website hands over (window.BillingAndroid.rememberHosts) — checked, since any page could call it. */
    fun parseHosts(json: String): Hosts? = try {
        val j = JSONObject(json)
        val arr = j.getJSONArray("hosts")
        if (arr.length() > 5) null else {
            val hosts = (0 until arr.length()).map { i ->
                val h = arr.getJSONObject(i)
                val address = h.getString("address").lowercase()
                val port = h.getInt("port")
                if (!goodAddress(address) || port !in 1..65535) return null
                Host(h.optString("name").take(40), address, port)
            }
            Hosts(j.optString("business").take(64), j.optString("name").take(120), j.getBoolean("enabled"), hosts)
        }
    } catch (_: Exception) { null }

    fun hostsJson(h: Hosts): String = JSONObject()
        .put("business", h.business).put("name", h.name).put("enabled", h.enabled)
        .put("hosts", JSONArray(h.hosts.map { JSONObject().put("name", it.name).put("address", it.address).put("port", it.port) }))
        .toString()

    /** Does that shop PC answer, and does it hold this business? `business` = the website's global id of the company. */
    fun checkHost(address: String, port: Int, business: String?): Check {
        if (!goodAddress(address) || port !in 1..65535) return Check.Fail("Enter an IP address such as 192.168.1.20 and a port")
        val t0 = System.currentTimeMillis()
        return try {
            val c = URL("http://$address:$port/api/health").openConnection() as HttpURLConnection
            c.connectTimeout = 2500; c.readTimeout = 2500; c.instanceFollowRedirects = false; c.useCaches = false
            val body = try {
                (if (c.responseCode < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
            } finally { c.disconnect() }
            val j = try { JSONObject(body) } catch (_: Exception) { null }
            if (j == null || !j.has("ok")) return Check.Fail("Something answers at $address:$port, but it isn't the billing app")
            if (!j.optBoolean("ok")) return Check.Fail("The app on that PC is running, but its database isn't ready yet")
            val theirs = if (!j.has("business") || j.isNull("business")) null else j.getString("business")
            if (!business.isNullOrEmpty() && theirs != null && theirs != business) {
                return Check.Fail("That PC holds a different business — it must be connected to this business's website account (cloud sync)")
            }
            Check.Ok(System.currentTimeMillis() - t0, j.optBoolean("hub", true), if (j.has("pc")) j.getString("pc").take(40) else null, theirs?.take(64))
        } catch (_: SocketTimeoutException) {
            Check.Fail("No answer from $address — is that PC switched on and on this Wi-Fi?")
        } catch (_: ConnectException) {
            Check.Fail("$address is there, but nothing answers on port $port — is the app open on it, with This PC › Share on shop Wi-Fi on?")
        } catch (_: NoRouteToHostException) {
            Check.Fail("$address can't be reached from this tablet — is it on the same Wi-Fi?")
        } catch (_: UnknownHostException) {
            Check.Fail("Can't find a PC called $address on this network")
        } catch (e: Exception) {
            Check.Fail("Can't reach $address:$port (${e.javaClass.simpleName})")
        }
    }

    /** Does the website answer at all? A static file, so the check costs the website nothing. */
    fun websiteUp(appUrl: String): Boolean = try {
        val c = URL(URL(appUrl), "/favicon.ico?t=${System.currentTimeMillis()}").openConnection() as HttpURLConnection
        c.requestMethod = "HEAD"; c.connectTimeout = 4000; c.readTimeout = 4000; c.instanceFollowRedirects = false; c.useCaches = false
        try { c.responseCode < 500 } finally { c.disconnect() }
    } catch (_: Exception) { false }

    /** This tablet's addresses on the shop network (private IPv4), with their prefix length and broadcast address. */
    private fun lanInterfaces() = try {
        NetworkInterface.getNetworkInterfaces().toList()
            .filter { it.isUp && !it.isLoopback }
            .flatMap { it.interfaceAddresses }
            .filter { (it.address as? Inet4Address)?.isSiteLocalAddress == true }
    } catch (_: Exception) { emptyList() }

    private fun lanAddresses(): List<Pair<Inet4Address, Int>> = lanInterfaces().map { (it.address as Inet4Address) to it.networkPrefixLength.toInt() }

    /** Is this tablet on a shop network at all (Wi-Fi / cable with a private address)? */
    fun onLan(): Boolean = lanAddresses().isNotEmpty()

    /** The shop PC's discovery (desktop/src/lan-scan.ts): UDP port and question. */
    private const val DISCOVERY_PORT = 3017
    private const val DISCOVER_ASK = "BILLING-ORDERS?"

    /** Ask the Wi-Fi who's a shop PC — the answers (address, port) within `ms`; nothing where broadcasts are dropped. */
    fun discover(ms: Int = 1200): List<Pair<String, Int>> {
        val found = LinkedHashSet<Pair<String, Int>>()
        try {
            DatagramSocket().use { s ->
                s.broadcast = true
                s.soTimeout = 200
                val ask = DISCOVER_ASK.toByteArray()
                val to = (listOf("255.255.255.255") + lanInterfaces().mapNotNull { it.broadcast?.hostAddress }).distinct()
                to.forEach { a -> try { s.send(DatagramPacket(ask, ask.size, InetAddress.getByName(a), DISCOVERY_PORT)) } catch (_: Exception) {} }
                val end = System.currentTimeMillis() + ms
                val buf = ByteArray(1024)
                while (System.currentTimeMillis() < end) {
                    val p = DatagramPacket(buf, buf.size)
                    try { s.receive(p) } catch (_: SocketTimeoutException) { continue }
                    try {
                        val j = JSONObject(String(p.data, 0, p.length))
                        val port = j.optInt("port")
                        if (j.optString("app") == "billing-orders" && port in 1..65535) found.add((p.address.hostAddress ?: continue) to port)
                    } catch (_: Exception) { /* not ours */ }
                }
            }
        } catch (_: Exception) { /* no network */ }
        return found.toList()
    }

    /** The other addresses of the tablet's network(s) — a wider network is cut to the /24 around it. */
    private fun neighbours(): List<String> = lanAddresses().flatMap { (ip, len) ->
        val prefix = maxOf(24, len)
        if (prefix >= 31) return@flatMap emptyList<String>()
        val n = ip.address.fold(0L) { acc, b -> (acc shl 8) or (b.toLong() and 0xff) }
        val mask = (0xffffffffL shl (32 - prefix)) and 0xffffffffL
        val base = n and mask
        (1 until (1L shl (32 - prefix)) - 1).map { i -> (base + i).let { v -> "${v shr 24 and 255}.${v shr 16 and 255}.${v shr 8 and 255}.${v and 255}" } }
    }.distinct()

    private fun portOpen(host: String, port: Int, timeoutMs: Int) = try {
        Socket().use { it.connect(InetSocketAddress(host, port), timeoutMs); true }
    } catch (_: Exception) { false }

    /**
     * This business's shop PCs on this tablet's Wi-Fi (any business's when `business` is null): the ones that answer the
     * broadcast, plus a scan on the hub ports and any port already saved — a few seconds.
     */
    fun findHosts(business: String?, ports: List<Int>): List<Found> {
        val allPorts = (HUB_PORTS + ports).filter { it in 1..65535 }.distinct()
        val pool = Executors.newFixedThreadPool(64)
        try {
            val heard = pool.submit(Callable { discover() })
            val scanned = pool.invokeAll(neighbours().flatMap { a -> allPorts.map { p -> Callable { if (portOpen(a, p, 400)) a to p else null } } })
                .mapNotNull { it.get() }
            val open = (heard.get() + scanned).distinct()
            return pool.invokeAll(open.map { (a, p) -> Callable { (a to p) to checkHost(a, p, business) } })
                .map { it.get() }
                .mapNotNull { (ap, r) -> (r as? Check.Ok)?.let { Found(Host(it.pc ?: "", ap.first, ap.second), it.ms, it.business) } }
                .sortedBy { it.ms }
        } finally { pool.shutdownNow() }
    }
}
