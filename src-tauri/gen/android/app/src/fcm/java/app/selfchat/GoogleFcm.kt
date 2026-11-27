package app.selfchat

import android.content.Context
import com.google.firebase.messaging.FirebaseMessaging
import kotlin.concurrent.thread

/**
 * Google's push (Firebase Cloud Messaging), built in only when
 * `app/google-services.json` is there, and used only when "push via Google"
 * is on in the settings (see Push.kt). Called by reflection.
 */
object GoogleFcm {
  @JvmStatic
  fun register(context: Context) {
    val app = context.applicationContext
    FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
      thread { WakeWorker.pushToken(app.dataDir.absolutePath, token) }
    }
  }
}
