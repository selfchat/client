package app.selfchat

import android.content.Context
import org.unifiedpush.android.connector.UnifiedPush

/**
 * Push services, all optional. UnifiedPush (a distributor app on the phone,
 * which you can run yourself) is used when one is installed. Google's push
 * is compiled in only with a google-services.json, and used only when
 * "push via Google" is on in the settings.
 */
object Push {
  private fun prefs(context: Context) = context.getSharedPreferences("push", Context.MODE_PRIVATE)

  fun unifiedEndpoint(context: Context): String? = prefs(context).getString("up_endpoint", null)

  fun saveUnifiedEndpoint(context: Context, endpoint: String?) {
    prefs(context).edit().apply { if (endpoint == null) remove("up_endpoint") else putString("up_endpoint", endpoint) }.apply()
  }

  /** Registers with the phone's UnifiedPush distributor, if it has one. */
  fun registerUnifiedPush(context: Context) {
    try {
      if (UnifiedPush.getAckDistributor(context) == null) {
        val distributor = UnifiedPush.getDistributors(context).firstOrNull() ?: return
        UnifiedPush.saveDistributor(context, distributor)
      }
      UnifiedPush.register(context)
    } catch (e: Exception) {
      // No distributor, or it went away: the background connection stays.
    }
  }

  /** Whether this build has Google's push (a google-services.json was there at build time). */
  fun googleAvailable(): Boolean =
    try { Class.forName("app.selfchat.GoogleFcm"); true } catch (e: ClassNotFoundException) { false }

  fun registerGoogle(context: Context) {
    try {
      Class.forName("app.selfchat.GoogleFcm").getMethod("register", Context::class.java).invoke(null, context)
    } catch (e: Exception) {
      // Not set up: nothing to register.
    }
  }
}
