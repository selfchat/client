package app.selfchat

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlin.concurrent.thread

/** Decline on a ringing call's notification. */
class CallActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != DECLINE) return
    Notifications.stopRing(context)
    val pending = goAsync()
    thread {
      try {
        WakeWorker.declineCall()
      } finally {
        pending.finish()
      }
    }
  }

  companion object {
    const val DECLINE = "app.selfchat.DECLINE_CALL"
  }
}
