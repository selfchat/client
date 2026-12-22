package app.selfchat

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlin.concurrent.thread

/** Decline on a ringing call's notification, and Hang up on an ongoing one's. */
class CallActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val decline = intent.action == DECLINE
    if (!decline && intent.action != HANG_UP) return
    if (decline) Notifications.stopRing(context)
    val pending = goAsync()
    thread {
      try {
        if (decline) WakeWorker.declineCall() else Phone.hangUp()
      } finally {
        pending.finish()
      }
    }
  }

  companion object {
    const val DECLINE = "app.selfchat.DECLINE_CALL"
    const val HANG_UP = "app.selfchat.HANG_UP"
  }
}
