package com.quikpair.billing

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.UUID

/**
 * Bluetooth receipt / kitchen printers (kitchen-orders.md §3, "Bluetooth"). The page names the printer (one of the
 * devices paired in Android's Bluetooth settings) and hands over printer-ready bytes — ESC/POS, made by the server, the
 * same bytes a network printer gets. They go over Bluetooth Classic's serial port profile (SPP), which almost every
 * 58 / 80 mm thermal printer speaks. One print at a time (the caller runs this on one thread): a printer takes one
 * connection, and two tickets must not interleave.
 * Android 12+ asks the shop once for "Nearby devices" (BLUETOOTH_CONNECT); no scanning, so no location permission.
 */
class BluetoothPrinters(private val app: Context) {
    private val adapter: BluetoothAdapter? get() = (app.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

    fun present(): Boolean = app.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH) && adapter != null
    fun allowed(): Boolean = Build.VERSION.SDK_INT < 31 || app.checkSelfPermission(CONNECT) == PackageManager.PERMISSION_GRANTED

    /**
     * The paired devices that could be a printer: classic Bluetooth (SPP needs it), and not headphones, phones, watches
     * or computers — so the list is short and shows nothing personal the shop doesn't need to see.
     */
    @SuppressLint("MissingPermission")
    fun list(): JSONObject {
        val a = adapter ?: return fail("This device has no Bluetooth")
        if (!allowed()) return fail(NOT_ALLOWED)
        if (!a.isEnabled) return fail("Bluetooth is off — turn it on, then look again")
        val out = JSONArray()
        for (d in a.bondedDevices.orEmpty().sortedBy { (it.name ?: "").lowercase() }) {
            if (d.type == BluetoothDevice.DEVICE_TYPE_LE) continue
            if (d.bluetoothClass?.majorDeviceClass in SKIP) continue
            out.put(JSONObject().put("id", d.address).put("name", d.name?.takeIf { it.isNotBlank() } ?: d.address))
        }
        return JSONObject().put("ok", true).put("devices", out)
    }

    /** Send one ticket. Blocks for the connection (a few seconds at most when the printer is off). */
    @SuppressLint("MissingPermission")
    fun write(address: String, bytes: ByteArray): JSONObject {
        val a = adapter ?: return fail("This device has no Bluetooth")
        if (!allowed()) return fail(NOT_ALLOWED)
        if (!a.isEnabled) return fail("Bluetooth is off on this device")
        if (!BluetoothAdapter.checkBluetoothAddress(address)) return fail("That isn't a Bluetooth printer — choose it again")
        val dev = a.getRemoteDevice(address)
        val name = dev.name ?: address
        if (dev.bondState != BluetoothDevice.BOND_BONDED) return fail("$name is no longer paired with this device — pair it again in Bluetooth settings")
        runCatching { a.cancelDiscovery() } // discovery slows a connection right down
        var sock: BluetoothSocket? = null
        try {
            sock = connect(dev)
            val out = sock.outputStream
            // small pieces: cheap printers have small buffers and drop what overflows
            var i = 0
            while (i < bytes.size) { val n = minOf(CHUNK, bytes.size - i); out.write(bytes, i, n); out.flush(); i += n; if (i < bytes.size) Thread.sleep(15) }
            // closing at once can cut the end of the ticket off on some printers: let it take the last bytes
            Thread.sleep((150 + bytes.size / 8).coerceAtMost(1500).toLong())
            return JSONObject().put("ok", true)
        } catch (e: IOException) {
            Log.w(TAG, "print to $address failed: ${e.message}")
            return fail("Can't reach $name — is it on, with paper, and near this device?")
        } catch (e: SecurityException) {
            return fail(NOT_ALLOWED)
        } finally { runCatching { sock?.close() } }
    }

    /** The printer's serial port: the standard service first; some printers only answer on channel 1. */
    @SuppressLint("MissingPermission")
    private fun connect(dev: BluetoothDevice): BluetoothSocket {
        val first = dev.createRfcommSocketToServiceRecord(SPP)
        try { first.connect(); return first } catch (e: IOException) {
            runCatching { first.close() }
            val s = runCatching { dev.javaClass.getMethod("createRfcommSocket", Int::class.javaPrimitiveType).invoke(dev, 1) as BluetoothSocket }.getOrNull() ?: throw e
            try { s.connect(); return s } catch (e2: IOException) { runCatching { s.close() }; throw e2 }
        }
    }

    private fun fail(error: String) = JSONObject().put("ok", false).put("error", error)

    companion object {
        private const val TAG = "BillingBluetooth"
        const val CONNECT = "android.permission.BLUETOOTH_CONNECT"
        const val NOT_ALLOWED = "Bluetooth isn't allowed for this app — allow \"Nearby devices\" in Android Settings › Apps"
        private val SPP: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
        private const val CHUNK = 512
        private val SKIP = setOf(BluetoothClass.Device.Major.AUDIO_VIDEO, BluetoothClass.Device.Major.PHONE, BluetoothClass.Device.Major.WEARABLE,
            BluetoothClass.Device.Major.COMPUTER, BluetoothClass.Device.Major.HEALTH, BluetoothClass.Device.Major.TOY)
    }
}
