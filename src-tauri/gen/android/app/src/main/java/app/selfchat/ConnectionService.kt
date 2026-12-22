package app.selfchat

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * The background connection: keeps selfchat's engine running while the app
 * is closed, so messages arrive and notify, with no one else's servers.
 * Shows a quiet "selfchat is connected" notification, as Android requires.
 * Stops when a push service (UnifiedPush, or Google if chosen) wakes the
 * phone instead, or when the setting is off.
 */
class ConnectionService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    Notifications.createChannels(this)
    val open = PendingIntent.getActivity(
      this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
    val notification: Notification = NotificationCompat.Builder(this, Notifications.CONNECTION_CHANNEL)
      .setSmallIcon(R.drawable.ic_stat_selfchat)
      .setContentTitle("selfchat is connected")
      .setOngoing(true)
      .setShowWhen(false)
      .setContentIntent(open)
      .build()
    if (Build.VERSION.SDK_INT >= 34) {
      startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
    } else {
      startForeground(ID, notification)
    }
    appContext = applicationContext
    val dir = dataDir.absolutePath
    thread(name = "selfchat-connection") {
      if (!WakeWorker.startConnection(dir)) stopSelf()
    }
    return START_STICKY
  }

  override fun onDestroy() {
    WakeWorker.stopConnection()
    super.onDestroy()
  }

  companion object {
    private const val ID = 1

    @Volatile
    private var appContext: Context? = null

    /** Rust has a message to show (the engine is running here, without the app's screens). */
    @JvmStatic
    fun notify(json: String) {
      appContext?.let { Notifications.show(it, json) }
    }

    /** Where Rust's notifications go, for a wake-up that comes without this service. */
    fun remember(context: Context) {
      appContext = context.applicationContext
    }

    /** Rust: a call rings here while the app isn't showing. */
    @JvmStatic
    fun ring(json: String) {
      appContext?.let { Notifications.ring(it, json) }
    }

    /** Rust: no call rings here any more. */
    @JvmStatic
    fun stopRing() {
      appContext?.let { Notifications.stopRing(it) }
    }

    /** Rust says an account now exists or a setting changed. */
    @JvmStatic
    fun syncFromRust() {
      appContext?.let { sync(it) }
    }

    /**
     * Decides what keeps this phone connected, and starts it: a push service
     * if there is one in use, else the background connection (the default).
     * Safe to call again whenever something may have changed. `done` runs
     * once it's decided.
     */
    fun sync(context: Context, done: () -> Unit = {}) {
      val app = context.applicationContext
      appContext = app
      thread(name = "selfchat-sync") {
        try {
          decide(app)
        } finally {
          done()
        }
      }
    }

    private fun decide(app: Context) {
      val dir = app.dataDir.absolutePath
      val status = try { JSONObject(WakeWorker.status(dir)) } catch (e: Exception) { return }
      val account = status.optBoolean("account")
      val google = status.optBoolean("google") && Push.googleAvailable()
      val unified = Push.unifiedEndpoint(app) != null
      if (account) {
        Push.registerUnifiedPush(app)
        // Google's push only when chosen; its token goes to Rust when it arrives.
        if (google) Push.registerGoogle(app) else if (!unified) WakeWorker.clearWake(dir)
      }
      val keepConnected = account && status.optBoolean("background") && !unified && !google
      val intent = Intent(app, ConnectionService::class.java)
      try {
        if (keepConnected) {
          if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(intent) else app.startService(intent)
        } else {
          app.stopService(intent)
        }
      } catch (e: Exception) {
        // Android won't start a service from the background; the next time the app opens does.
      }
    }
  }
}
