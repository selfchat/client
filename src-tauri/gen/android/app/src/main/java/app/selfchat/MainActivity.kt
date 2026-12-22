package app.selfchat

import android.app.KeyguardManager
import android.content.res.Configuration
import android.graphics.Color
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  private var webView: WebView? = null
  private var chatToOpen: String? = null
  private var callToAnswer: String? = null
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

      // Watching a video full screen: over the system bars, with the screen kept on.
      @android.webkit.JavascriptInterface
      fun setFullScreen(on: Boolean) {
        runOnUiThread { fullScreen(on) }
      }
    }, "SelfchatAndroid")
  }

  /** Watching full screen: the bars stay hidden, also after the shade or the lock screen brought them back. */
  private var full = false

  private fun fullScreen(on: Boolean) {
    full = on
    val bars = WindowCompat.getInsetsController(window, window.decorView)
    if (on) {
      bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      bars.hide(WindowInsetsCompat.Type.systemBars())
      window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    } else {
      bars.show(WindowInsetsCompat.Type.systemBars())
      window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
  }

  // Behind another app the web view rests, but it's what sends a shared screen: keep it going.
  override fun onPause() {
    super.onPause()
    if (ScreenShare.on) webView?.onResume()
  }

  // The app's screens showing or not decides who shows a new message's notification.
  override fun onStart() {
    super.onStart()
    showing()
  }

  // Unlocking the phone may bring the app back with no onStart.
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) showing()
    if (hasFocus && full) fullScreen(true)
  }

  /**
   * Behind the lock screen the app isn't showing: a call ringing a locked
   * phone opens it there, and must go on ringing.
   */
  private fun showing() {
    if (!getSystemService(KeyguardManager::class.java).isKeyguardLocked) WakeWorker.uiVisible(true)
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
    openFrom(intent)
  }

  /**
   * What the app was opened for: a selfchat link, or a notification's chat,
   * and the call to answer when it was Answer.
   */
  private fun openFrom(intent: Intent?) {
    if (intent == null) return
    val link = intent.dataString
    if (intent.action == Intent.ACTION_VIEW && link != null) {
      // Once: turning the phone or coming back mustn't open it again.
      intent.data = null
      Phone.linkOpened(link)
    }
    val chatId = intent.getStringExtra(Notifications.EXTRA_CHAT_ID) ?: return
    intent.removeExtra(Notifications.EXTRA_CHAT_ID)
    chatToOpen = chatId
    tell("__selfchatOpenChat", { chatToOpen }) { chatToOpen = null }
    callToAnswer = intent.getStringExtra(Notifications.EXTRA_ANSWER) ?: return
    intent.removeExtra(Notifications.EXTRA_ANSWER)
    tell("__selfchatAnswerCall", { callToAnswer }) { callToAnswer = null }
  }

  /** Calls the app's function `name` with `what` as soon as its screens are ready, for up to 20 seconds. */
  private fun tell(name: String, what: () -> String?, attempt: Int = 0, done: () -> Unit) {
    val value = what() ?: return
    if (attempt > 40) return done()
    fun again() {
      handler.postDelayed({ tell(name, what, attempt + 1, done) }, 500)
    }
    val view = webView ?: return again()
    val quoted = org.json.JSONObject.quote(value)
    view.evaluateJavascript("(window.$name ? (window.$name($quoted), 'ok') : 'wait')") { result ->
      if (result != null && result.contains("ok")) done() else again()
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    Phone.attach(this)
    super.onCreate(savedInstanceState)
    // Messages while the app is closed: a background connection by default,
    // or a push service when there is one (see ConnectionService).
    Notifications.createChannels(this)
    ConnectionService.sync(this)
    openFrom(intent)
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
