package app.selfchat

import android.content.Context
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters

/**
 * A wake-up (from UnifiedPush or, if chosen, Google): collects the mail that
 * just arrived without opening the app, and posts a notification for each
 * new message. The collecting is Rust's (src-tauri/src/wake.rs).
 */
class WakeWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    val json = try {
      syncOnce(applicationContext.dataDir.absolutePath)
    } catch (e: Throwable) {
      "[]"
    }
    Notifications.show(applicationContext, json)
    return Result.success()
  }

  // Before Android 12 an expedited job runs as a foreground service.
  override fun getForegroundInfo(): ForegroundInfo {
    Notifications.createChannels(applicationContext)
    val notification = NotificationCompat.Builder(applicationContext, Notifications.CONNECTION_CHANNEL)
      .setSmallIcon(android.R.drawable.stat_notify_sync)
      .setContentTitle("Checking for messages")
      .setOngoing(true)
      .build()
    return if (Build.VERSION.SDK_INT >= 29) {
      ForegroundInfo(WAKE_NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
    } else {
      ForegroundInfo(WAKE_NOTIFICATION_ID, notification)
    }
  }

  companion object {
    private const val WAKE_NOTIFICATION_ID = 2

    init {
      System.loadLibrary("selfchat_app_lib")
    }

    /** Collects mail; returns the notifications to show, as JSON. */
    @JvmStatic external fun syncOnce(dataDir: String): String

    /** This phone's token from Google's push service (only if chosen). */
    @JvmStatic external fun pushToken(dataDir: String, token: String)

    /** The endpoint the UnifiedPush distributor gave this phone. */
    @JvmStatic external fun unifiedPush(dataDir: String, endpoint: String)

    /** No push service is in use: nothing wakes this phone. */
    @JvmStatic external fun clearWake(dataDir: String)

    /** `{"account","background","google"}` as JSON. */
    @JvmStatic external fun status(dataDir: String): String

    @JvmStatic external fun startConnection(dataDir: String): Boolean

    @JvmStatic external fun stopConnection()

    /** The app's screens are showing (true) or not. */
    @JvmStatic external fun uiVisible(visible: Boolean)

    /** Collects mail now, once. A wake-up that comes while one runs is run after it. */
    fun enqueue(context: Context) {
      val request = OneTimeWorkRequestBuilder<WakeWorker>()
        .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
        .build()
      WorkManager.getInstance(context).enqueueUniqueWork("selfchat-wake", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
    }
  }
}
