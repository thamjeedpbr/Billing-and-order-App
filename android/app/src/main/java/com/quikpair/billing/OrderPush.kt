package com.quikpair.billing

import android.app.Application
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.net.Uri
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject

/**
 * New orders with the app closed (docs/41 §7, docs/23 §New orders). The website sends a Firebase message to each tablet
 * that switched it on; the notification is made here, with the app's own ring. Which Firebase project to listen to comes
 * from the website when somebody switches it on, and is kept: no build holds it, and until then Firebase isn't started.
 */
object OrderPush {
    private const val TAG = "BillingPush"
    private const val CONFIG = "push_config"
    private const val KEPT = "push_kept"
    /** Android keeps a channel's sound for good: a changed ring needs a new id. */
    private const val CHANNEL = "new_orders_1"
    /** Repair jobs (docs/modules/repair.md §Phone alerts): the phone's usual message sound, not the order ring. */
    private const val REPAIRS = "repair_jobs_1"
    private val KEYS = listOf("projectId", "appId", "apiKey", "senderId")

    private fun prefs(c: Context) = c.getSharedPreferences("billing", Context.MODE_PRIVATE)
    private fun manager(c: Context) = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    /** At every start of the app's process, also when a message starts it. */
    fun start(c: Context) { prefs(c).getString(CONFIG, null)?.let { runCatching { begin(c, JSONObject(it)) }.onFailure { e -> Log.w(TAG, "start: ${e.message}") } } }

    private fun begin(c: Context, v: JSONObject): Boolean {
        FirebaseApp.getApps(c).firstOrNull { it.name == FirebaseApp.DEFAULT_APP_NAME }?.let { return it.options.applicationId == v.getString("appId") }
        FirebaseApp.initializeApp(c, FirebaseOptions.Builder().setProjectId(v.getString("projectId")).setApplicationId(v.getString("appId"))
            .setApiKey(v.getString("apiKey")).setGcmSenderId(v.getString("senderId")).build())
        return true
    }

    /** false = it was started for another project: only a new start of the app can change that. */
    fun configure(c: Context, v: JSONObject): Boolean {
        val own = JSONObject().apply { for (k in KEYS) put(k, v.getString(k)) }
        val ok = begin(c, own)
        prefs(c).edit().putString(CONFIG, own.toString()).apply()
        return ok
    }

    /** Notifications are on for the app, and this channel wasn't switched off in Android's settings. */
    fun allowed(c: Context): Boolean {
        channel(c)
        return manager(c).areNotificationsEnabled() && manager(c).getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
    }

    fun kept(c: Context): String? = prefs(c).getString(KEPT, null)
    fun keep(c: Context, address: String?) { prefs(c).edit().apply { if (address == null) remove(KEPT) else putString(KEPT, address) }.apply() }

    /** Where messages for this tablet go, or null: not switched on yet, no Google Play services, no internet. */
    fun address(c: Context, done: (String?) -> Unit) {
        if (FirebaseApp.getApps(c).isEmpty()) return done(null)
        try {
            FirebaseMessaging.getInstance().token.addOnCompleteListener { t ->
                if (!t.isSuccessful) Log.w(TAG, "token: ${t.exception?.message}")
                done(if (t.isSuccessful) "fcm:${t.result}" else null)
            }
        } catch (e: Exception) { Log.w(TAG, "token: ${e.message}"); done(null) }
    }

    private fun channel(c: Context) {
        val ch = NotificationChannel(CHANNEL, "New orders", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Rings when a customer orders while the app is closed"
            setSound(Uri.parse("android.resource://${c.packageName}/${R.raw.new_order}"),
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 500, 250, 500, 250, 500)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC // a table and "Waiting for you to accept": no names, no prices
        }
        manager(c).createNotificationChannel(ch) // one that exists stays as the shop set it
    }

    private fun repairChannel(c: Context) = manager(c).createNotificationChannel(NotificationChannel(REPAIRS, "Repair jobs", NotificationManager.IMPORTANCE_HIGH).apply {
        description = "When a repair job is given to you, or is ready"
        enableVibration(true)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC // a job number and the item: no names, no prices
    })

    fun show(c: Context, title: String, body: String, path: String?, tag: String, repair: Boolean) {
        if (repair) repairChannel(c) else channel(c)
        val open = Intent(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).apply { if (path != null) putExtra(OPEN, path) }
        val n = Notification.Builder(c, if (repair) REPAIRS else CHANNEL).setSmallIcon(R.drawable.ic_stat_order).setColor(0xFF0B3D91.toInt())
            .setContentTitle(title).setContentText(body).setCategory(Notification.CATEGORY_EVENT).setShowWhen(true).setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(c, tag.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)).build()
        manager(c).notify(tag, if (repair) REPAIR_ID else ID, n)
    }

    /** The app is in front: its own alert shows the orders that still wait. Repair jobs stay until tapped. */
    fun clear(c: Context) { runCatching { manager(c).activeNotifications.filter { it.id == ID }.forEach { manager(c).cancel(it.tag, it.id) } } }

    private const val ID = 71
    private const val REPAIR_ID = 72
    const val OPEN = "open"
    /** A page of the website, and only that: other apps can start this one with any text. */
    fun path(v: String?): String? = v?.takeIf { it.length <= 200 && Regex("^/[A-Za-z0-9][A-Za-z0-9/_-]*$").matches(it) }
}

class BillingApp : Application() {
    override fun onCreate() { super.onCreate(); OrderPush.start(this) }
}

/** A message from the website. Firebase starts the app's process for it when needed, not its screen. */
class OrderPushService : FirebaseMessagingService() {
    override fun onMessageReceived(m: RemoteMessage) {
        val title = m.data["title"]?.takeIf { it.isNotBlank() } ?: return
        val repair = m.data["kind"] == "repair"
        if (MainActivity.onWebsite && !repair) return // on screen: the page itself shows the order and rings; nothing there tells of a repair job
        OrderPush.show(this, title.take(80), (m.data["body"] ?: "").take(200), OrderPush.path(m.data["url"]), (m.data["tag"] ?: "order").take(60), repair)
    }
}
