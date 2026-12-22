package app.selfchat

import android.Manifest
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Runs while you're in a call, so your microphone and a shared screen keep
 * going when another app is in front or the screen is off: Android stops both
 * for an app that shows nothing. Its notification says who you're talking to
 * and hangs up.
 */
class CallService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val sharing = ScreenShare.allowed
    var types = 0
    if (Build.VERSION.SDK_INT >= 30 && Phone.allowed(this, Manifest.permission.RECORD_AUDIO)) {
      types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    }
    if (Build.VERSION.SDK_INT >= 29 && sharing) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
    try {
      if (types != 0) startForeground(ID, notification(), types)
      // Android 14 won't run it without saying what it's for.
      else if (Build.VERSION.SDK_INT >= 34) stopSelf()
      else startForeground(ID, notification())
      if (sharing) sharingRuns.countDown()
      running = true
    } catch (e: Exception) {
      Logger.error("the call's service couldn't start: $e")
      // The call goes on while selfchat is in front. Already running, it just stays as it was.
      if (!running) stopSelf()
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    running = false
    super.onDestroy()
  }

  private fun notification() = NotificationCompat.Builder(this, Notifications.ONGOING_CHANNEL)
    .setSmallIcon(R.drawable.ic_stat_selfchat)
    .setContentTitle(with.ifEmpty { "selfchat" })
    .setContentText(if (ScreenShare.allowed) "In a call, sharing your screen" else "In a call")
    .setCategory(NotificationCompat.CATEGORY_CALL)
    .setOngoing(true)
    .setSilent(true)
    .setContentIntent(
      PendingIntent.getActivity(
        this, ID, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      )
    )
    .setStyle(NotificationCompat.CallStyle.forOngoingCall(Person.Builder().setName(with.ifEmpty { "selfchat" }).build(), hangUp()))
    .build()

  private fun hangUp() = PendingIntent.getBroadcast(
    this, ID, Intent(this, CallActionReceiver::class.java).setAction(CallActionReceiver.HANG_UP),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
  )

  companion object {
    private const val ID = 4

    /** Who the call is with. */
    @Volatile
    private var with = ""

    @Volatile
    private var running = false

    @Volatile
    private var sharingRuns = CountDownLatch(1)

    fun start(context: Context, name: String) {
      with = name
      refresh(context)
    }

    fun sharingEnded(context: Context) {
      if (running) refresh(context)
    }

    fun end(context: Context) {
      context.stopService(Intent(context, CallService::class.java))
    }

    /** Before Android hands over the screen, this must run as sharing it. False when it wouldn't. */
    fun waitForSharing(context: Context): Boolean {
      val runs = CountDownLatch(1)
      sharingRuns = runs
      refresh(context)
      return runs.await(5, TimeUnit.SECONDS)
    }

    /**
     * Runs with what's going on now. Started plainly, while the app is in
     * front: started as a foreground service, Android would close the app
     * if it then couldn't become one.
     */
    private fun refresh(context: Context) {
      Notifications.createChannels(context)
      try {
        context.startService(Intent(context, CallService::class.java))
      } catch (e: Exception) {
        // The app isn't in front, so Android won't start it.
      }
    }
  }
}
