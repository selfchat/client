package app.selfchat

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * The phone restarted, or selfchat was updated: the background connection
 * starts again if it was on, so messages don't wait until you open the app.
 */
class RestartReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    val pending = goAsync()
    ConnectionService.sync(context) { pending.finish() }
  }
}
