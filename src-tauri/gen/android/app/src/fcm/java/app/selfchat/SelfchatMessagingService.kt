package app.selfchat

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlin.concurrent.thread

/** Google's push, when chosen: a new token, and a wake-up that carries no message. */
class SelfchatMessagingService : FirebaseMessagingService() {
  override fun onNewToken(token: String) {
    val app = applicationContext
    thread {
      // Kept only if "push via Google" is on; Rust refuses it otherwise.
      WakeWorker.pushToken(app.dataDir.absolutePath, token)
      WakeWorker.enqueue(app)
    }
  }

  override fun onMessageReceived(message: RemoteMessage) {
    val kind = message.data["kind"]
    if (kind == "call") WakeWorker.enqueueCall(applicationContext)
    else if (kind == "mail") WakeWorker.enqueue(applicationContext)
  }
}
