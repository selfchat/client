package app.selfchat

import android.content.res.Configuration
import android.graphics.Color
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var webView: WebView? = null
  private var chatToOpen: String? = null
  private val handler = Handler(Looper.getMainLooper())

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    // Back on the first screen: to the background, so the connection keeps running.
    webView.addJavascriptInterface(object {
      @android.webkit.JavascriptInterface
      fun askForLocalNetwork() {
        if (android.os.Build.VERSION.SDK_INT < 37) return
        runOnUiThread {
          val permission = android.Manifest.permission.ACCESS_LOCAL_NETWORK
          val prefs = getSharedPreferences("permissions", MODE_PRIVATE)
          if (!isFinishing && !isDestroyed && !prefs.getBoolean("askedLocalNetwork", false) &&
              checkSelfPermission(permission) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            prefs.edit().putBoolean("askedLocalNetwork", true).apply()
            requestPermissions(arrayOf(permission)) { /* Relays still work if declined. */ }
          }
        }
      }

      @android.webkit.JavascriptInterface
      fun moveToBack() {
        runOnUiThread { moveTaskToBack(true) }
      }
    }, "SelfchatAndroid")
  }

  // The app's screens showing or not decides who shows a new message's notification.
  override fun onStart() {
    super.onStart()
    WakeWorker.uiVisible(true)
  }

  // Leaving the app: start or stop the background connection to match the
  // settings (Settings › Running in the background may have just changed).
  override fun onStop() {
    WakeWorker.uiVisible(false)
    super.onStop()
    ConnectionService.sync(this)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    openChatFrom(intent)
  }

  /** A notification was tapped: open its chat once the app's screens are ready. */
  private fun openChatFrom(intent: Intent?) {
    val chatId = intent?.getStringExtra(Notifications.EXTRA_CHAT_ID) ?: return
    intent.removeExtra(Notifications.EXTRA_CHAT_ID)
    chatToOpen = chatId
    tryOpenChat(0)
  }

  private fun tryOpenChat(attempt: Int) {
    val chatId = chatToOpen ?: return
    val view = webView
    if (view == null || attempt > 40) {
      if (view != null) chatToOpen = null
      if (view == null && attempt <= 40) handler.postDelayed({ tryOpenChat(attempt + 1) }, 500)
      return
    }
    val quoted = org.json.JSONObject.quote(chatId)
    view.evaluateJavascript("(window.__selfchatOpenChat ? (window.__selfchatOpenChat($quoted), 'ok') : 'wait')") { result ->
      if (result != null && result.contains("ok")) chatToOpen = null
      else handler.postDelayed({ tryOpenChat(attempt + 1) }, 500)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Messages while the app is closed: a background connection by default,
    // or a push service when there is one (see ConnectionService).
    Notifications.createChannels(this)
    ConnectionService.sync(this)
    openChatFrom(intent)
    // Keep the app clear of the status bar, the notch, the gesture bar and
    // the keyboard. Done here, for all four sides, because the web view
    // doesn't tell the page about the gesture bar or the keyboard; the web
    // view is then told there's nothing to avoid, so the page's
    // env(safe-area-inset-*) padding is zero and nothing is padded twice.
    val root = findViewById<View>(android.R.id.content)
    // Behind the status and gesture bars: selfchat's ground colour for the
    // system's light or dark look (Paper or Graphite, as the app follows it
    // by default), not the window's plain default.
    val night = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    root.setBackgroundColor(Color.parseColor(if (night) "#050606" else "#e2e7e4"))
    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
      )
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }
}
