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
import androidx.core.app.Person
import org.json.JSONArray
import java.util.concurrent.atomic.AtomicInteger

/** Notifications for messages that arrive while the app is closed. */
object Notifications {
  const val MESSAGES_CHANNEL = "messages"
  const val CONNECTION_CHANNEL = "connection"
  const val ONGOING_CHANNEL = "ongoing-call"
  /**
   * Calls have a channel that rings and a quiet one. A channel's sound can't
   * change, so a new ringtone needs a new channel and the old ones deleted.
   */
  private const val RING = "trill"
  private val OLD_RINGTONES = listOf("chime", "bells", "pulse", "ring")
  private const val RING_ID = 3
  private const val ANSWER_REQUEST = 5

  /** The chat to open: put on the intent that tapping a notification sends to MainActivity. */
  const val EXTRA_CHAT_ID = "chatId"

  /** The ringing call to answer: on the intent that Answer sends to MainActivity. */
  const val EXTRA_ANSWER = "answer"
  private val next = AtomicInteger(1000)

  fun createChannels(context: Context) {
    if (Build.VERSION.SDK_INT < 26) return
    val manager = context.getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(NotificationChannel(MESSAGES_CHANNEL, "Messages", NotificationManager.IMPORTANCE_HIGH))
    manager.createNotificationChannel(
      NotificationChannel(CONNECTION_CHANNEL, "Background connection", NotificationManager.IMPORTANCE_MIN)
    )
    manager.createNotificationChannel(NotificationChannel(ONGOING_CHANNEL, "Ongoing call", NotificationManager.IMPORTANCE_LOW))
    // selfchat's own ringtone (made from the app's notes by scripts/android-ringtone.mts).
    val ringing = android.media.AudioAttributes.Builder()
      .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
      .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()
    for (tone in OLD_RINGTONES) manager.deleteNotificationChannel(callChannel(tone))
    val calls = NotificationChannel(callChannel(RING), "Calls", NotificationManager.IMPORTANCE_HIGH)
    calls.setSound(android.net.Uri.parse("android.resource://${context.packageName}/${R.raw.ring}"), ringing)
    calls.enableVibration(true)
    manager.createNotificationChannel(calls)
    val quiet = NotificationChannel(callChannel("quiet"), "Calls on Do not disturb", NotificationManager.IMPORTANCE_HIGH)
    quiet.setSound(null, null)
    manager.createNotificationChannel(quiet)
  }

  private fun callChannel(tone: String) = "calls-$tone"

  /**
   * A call ringing while the app isn't showing (`{"callId","chatId","name","group"}`):
   * rings, shows on the lock screen, and opens the app when tapped. Answer
   * opens the app and answers (a locked phone asks you to unlock it first);
   * Decline ends it from here.
   */
  fun ring(context: Context, json: String) {
    if (!allowed(context)) return
    createChannels(context)
    val call = try { org.json.JSONObject(json) } catch (e: Exception) { return }
    fun opening(request: Int, answer: Boolean) = PendingIntent.getActivity(
      context,
      request,
      Intent(context, MainActivity::class.java)
        .putExtra(EXTRA_CHAT_ID, call.optString("chatId"))
        .apply { if (answer) putExtra(EXTRA_ANSWER, call.optString("callId")) }
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val open = opening(RING_ID, answer = false)
    // Android counts intents that differ only in what they carry as one: a number of its own keeps them apart.
    val answer = opening(ANSWER_REQUEST, answer = true)
    val decline = PendingIntent.getBroadcast(
      context,
      RING_ID,
      Intent(context, CallActionReceiver::class.java).setAction(CallActionReceiver.DECLINE),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val name = call.optString("name")
    val tone = if (call.optString("ringtone") == "quiet") "quiet" else RING
    val notification = NotificationCompat.Builder(context, callChannel(tone))
      .setSmallIcon(R.drawable.ic_stat_selfchat)
      .setContentTitle(name)
      .setContentText(if (call.optBoolean("group")) "Group call" else "Calling you")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      // Its own group, so Android doesn't bundle it with "selfchat is connected".
      .setGroup("call")
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setContentIntent(open)
      .setFullScreenIntent(open, true)
      .setStyle(NotificationCompat.CallStyle.forIncomingCall(Person.Builder().setName(name.ifEmpty { "selfchat" }).build(), decline, answer))
      // In case the ringing never hears that it stopped.
      .setTimeoutAfter(2 * 60 * 1000L)
      .build()
    notification.flags = notification.flags or android.app.Notification.FLAG_INSISTENT
    try {
      NotificationManagerCompat.from(context).notify(RING_ID, notification)
    } catch (e: SecurityException) {
      return
    }
  }

  /** No call rings here any more. */
  fun stopRing(context: Context) {
    NotificationManagerCompat.from(context).cancel(RING_ID)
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
        .setSmallIcon(R.drawable.ic_stat_selfchat)
        .setContentTitle(item.getString("title"))
        .setContentText(item.getString("body"))
        .setStyle(NotificationCompat.BigTextStyle().bigText(item.getString("body")))
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setGroup(chatId)
        .setAutoCancel(true)
        .setContentIntent(open)
        .build()
      val summary = NotificationCompat.Builder(context, MESSAGES_CHANNEL)
        .setSmallIcon(R.drawable.ic_stat_selfchat)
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
