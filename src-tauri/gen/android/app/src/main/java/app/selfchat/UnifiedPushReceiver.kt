package app.selfchat

import android.content.Context
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.MessagingReceiver
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage
import kotlin.concurrent.thread

/** What the phone's UnifiedPush distributor tells selfchat. */
class UnifiedPushReceiver : MessagingReceiver() {
  override fun onNewEndpoint(context: Context, endpoint: PushEndpoint, instance: String) {
    val app = context.applicationContext
    Push.saveUnifiedEndpoint(app, endpoint.url)
    val pending = goAsync()
    thread {
      try {
        WakeWorker.unifiedPush(app.dataDir.absolutePath, endpoint.url)
        // A push service is in use: the background connection can stop.
        ConnectionService.sync(app)
      } finally {
        pending.finish()
      }
    }
  }

  // `{"kind":"mail"}` or `{"kind":"call"}`: nothing else, never a message.
  override fun onMessage(context: Context, message: PushMessage, instance: String) {
    val kind = try { org.json.JSONObject(String(message.content)).optString("kind") } catch (e: Exception) { "" }
    if (kind == "call") WakeWorker.enqueueCall(context.applicationContext) else WakeWorker.enqueue(context.applicationContext)
  }

  override fun onRegistrationFailed(context: Context, reason: FailedReason, instance: String) {}

  override fun onUnregistered(context: Context, instance: String) {
    val app = context.applicationContext
    Push.saveUnifiedEndpoint(app, null)
    val pending = goAsync()
    thread {
      try {
        WakeWorker.clearWake(app.dataDir.absolutePath)
        ConnectionService.sync(app)
      } finally {
        pending.finish()
      }
    }
  }
}
