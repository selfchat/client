package app.selfchat

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import java.util.concurrent.atomic.AtomicInteger

/** Notifications for messages that arrive while the app is closed. */
object Notifications {
  const val MESSAGES_CHANNEL = "messages"
  const val CONNECTION_CHANNEL = "connection"

  /** The chat to open: put on the intent that tapping a notification sends to MainActivity. */
  const val EXTRA_CHAT_ID = "chatId"
  private val next = AtomicInteger(1000)

  fun createChannels(context: Context) {
    if (Build.VERSION.SDK_INT < 26) return
    val manager = context.getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(NotificationChannel(MESSAGES_CHANNEL, "Messages", NotificationManager.IMPORTANCE_HIGH))
    manager.createNotificationChannel(
      NotificationChannel(CONNECTION_CHANNEL, "Background connection", NotificationManager.IMPORTANCE_MIN)
    )
  }

  private fun allowed(context: Context): Boolean =
    Build.VERSION.SDK_INT < 33 ||
      context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

  /** Posts one notification per message in `json` (what Rust's wake-up returns), grouped by chat. */
  fun show(context: Context, json: String) {
    if (!allowed(context)) return
    createChannels(context)
    val list = try { JSONArray(json) } catch (e: Exception) { return }
    val manager = NotificationManagerCompat.from(context)
    for (i in 0 until list.length()) {
      val item = list.getJSONObject(i)
      val chatId = item.getString("chatId")
      val open = PendingIntent.getActivity(
        context,
        chatId.hashCode(),
        Intent(context, MainActivity::class.java)
          .putExtra(EXTRA_CHAT_ID, chatId)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      val message = NotificationCompat.Builder(context, MESSAGES_CHANNEL)
        .setSmallIcon(android.R.drawable.stat_notify_chat)
        .setContentTitle(item.getString("title"))
        .setContentText(item.getString("body"))
        .setStyle(NotificationCompat.BigTextStyle().bigText(item.getString("body")))
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setGroup(chatId)
        .setAutoCancel(true)
        .setContentIntent(open)
        .build()
      val summary = NotificationCompat.Builder(context, MESSAGES_CHANNEL)
        .setSmallIcon(android.R.drawable.stat_notify_chat)
        .setContentTitle(item.getString("title"))
        .setGroup(chatId)
        .setGroupSummary(true)
        .setAutoCancel(true)
        .setContentIntent(open)
        .build()
      try {
        manager.notify(next.incrementAndGet(), message)
        manager.notify(chatId.hashCode(), summary)
      } catch (e: SecurityException) {
        return
      }
    }
  }
}
