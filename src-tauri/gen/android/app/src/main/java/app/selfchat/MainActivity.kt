package app.selfchat

import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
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
