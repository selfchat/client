package app.selfchat

import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.DisplayMetrics
import android.view.Display
import androidx.activity.result.ActivityResult
import java.io.ByteArrayOutputStream
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * Sharing the phone's screen in a call. Android asks what to share; its
 * pictures go to Rust as JPEGs (src-tauri/src/capture.rs), the same way as a
 * shared screen on Windows, and the app sends them as video.
 */
object ScreenShare {
  /** You said yes, so the call's service may say it shares the screen. */
  @Volatile
  var allowed = false
    private set

  @Volatile
  private var running: Capture? = null

  /** Whether the screen is being shared, so the app keeps sending it from behind other apps. */
  val on: Boolean get() = allowed

  fun start(screens: MainActivity, session: Int, maxHeight: Int, maxFps: Int): String {
    val manager = screens.getSystemService(MediaProjectionManager::class.java)
    val answer = ArrayBlockingQueue<ActivityResult>(1)
    val no = ActivityResult(Activity.RESULT_CANCELED, null)
    screens.runOnUiThread {
      try {
        screens.launchActivityForResult(manager.createScreenCaptureIntent()) { answer.offer(it ?: no) }
      } catch (e: Exception) {
        answer.offer(no)
      }
    }
    val result = answer.poll(Phone.ANSWER_WITHIN_S, TimeUnit.SECONDS)
    val data = result?.data
    if (result == null || result.resultCode != Activity.RESULT_OK || data == null) return "cancelled"
    // Choosing again takes the place of what was shared.
    stopAll()
    allowed = true
    return try {
      if (!CallService.waitForSharing(screens)) throw IllegalStateException("The call's service didn't start.")
      val capture = Capture(
        screens.applicationContext, manager.getMediaProjection(result.resultCode, data)!!, session, maxHeight, maxFps
      )
      running = capture
      capture.begin()
      ""
    } catch (e: Exception) {
      Logger.error("couldn't share the screen: $e")
      stopAll()
      "Your screen couldn't be shared. Try again."
    }
  }

  fun stop(session: Int) {
    if (running?.session == session) stopAll()
  }

  fun setLimits(session: Int, maxHeight: Int, maxFps: Int) {
    running?.takeIf { it.session == session }?.limit(maxHeight, maxFps)
  }

  fun stopAll() {
    val was = running
    running = null
    allowed = false
    was?.end()
    // Its notification stops saying you're sharing.
    was?.let { CallService.sharingEnded(it.app) }
  }

  /** Android ended it: "Stop sharing" in the status bar, or the shared app closed. */
  private fun ended(capture: Capture) {
    if (running !== capture) return
    stopAll()
    Phone.frame(capture.session, ByteArray(0))
  }

  private class Capture(
    val app: Context,
    private val projection: MediaProjection,
    val session: Int,
    private var maxHeight: Int,
    private var maxFps: Int,
  ) {
    private val thread = HandlerThread("selfchat-screen").apply { start() }
    private val handler = Handler(thread.looper)
    private val displays = app.getSystemService(DisplayManager::class.java)
    private var display: VirtualDisplay? = null
    private var reader: ImageReader? = null
    private var size = 0 to 0
    private var lastSent = 0L
    private var waiting = false
    private var over = false

    /** The shared app's own size, where Android says (sharing one app, Android 14). */
    private var content: Pair<Int, Int>? = null

    private val turned = object : DisplayManager.DisplayListener {
      override fun onDisplayAdded(id: Int) {}
      override fun onDisplayRemoved(id: Int) {}
      override fun onDisplayChanged(id: Int) {
        if (id == Display.DEFAULT_DISPLAY) fit()
      }
    }

    fun begin() {
      // Android needs this before it hands over any picture.
      projection.registerCallback(object : MediaProjection.Callback() {
        override fun onStop() = ended(this@Capture)
        override fun onCapturedContentResize(width: Int, height: Int) {
          content = width to height
          fit()
        }
      }, handler)
      val (w, h, dpi) = wanted()
      size = w to h
      val first = newReader(w, h)
      reader = first
      display = projection.createVirtualDisplay(
        "selfchat", w, h, dpi, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, first.surface, null, handler
      )
      displays.registerDisplayListener(turned, handler)
    }

    fun limit(height: Int, fps: Int) {
      handler.post {
        maxHeight = height
        maxFps = fps
        fit()
      }
    }

    fun end() {
      handler.post {
        if (over) return@post
        over = true
        displays.unregisterDisplayListener(turned)
        display?.release()
        reader?.close()
        projection.stop()
        thread.quitSafely()
      }
    }

    private fun newReader(w: Int, h: Int) = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2).apply {
      setOnImageAvailableListener({ soon() }, handler)
    }

    /** The size to share at: the screen's shape, at most `maxHeight` lines, and even, which video needs. */
    private fun wanted(): Triple<Int, Int, Int> {
      val screen = DisplayMetrics()
      @Suppress("DEPRECATION")
      displays.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(screen)
      val (w, h) = content ?: (screen.widthPixels to screen.heightPixels)
      val scale = if (maxHeight in 1 until h) maxHeight.toFloat() / h else 1f
      fun even(n: Int) = maxOf(2, (n * scale).toInt() and 1.inv())
      return Triple(even(w), even(h), maxOf(1, (screen.densityDpi * scale).toInt()))
    }

    /** The phone turned, or the limits changed: the same capture at its new size. */
    private fun fit() {
      if (over || display == null) return
      val (w, h, dpi) = wanted()
      if (w to h == size) return
      size = w to h
      val next = newReader(w, h)
      display?.resize(w, h, dpi)
      display?.surface = next.surface
      reader?.close()
      reader = next
    }

    /** Sends the newest picture, no more often than `maxFps`; the last one always goes. */
    private fun soon() {
      if (waiting || over) return
      waiting = true
      val gap = 1000L / maxFps.coerceIn(1, 60)
      handler.postAtTime({
        waiting = false
        if (!over) send()
      }, maxOf(SystemClock.uptimeMillis(), lastSent + gap))
    }

    private fun send() {
      val image = try { reader?.acquireLatestImage() } catch (e: IllegalStateException) { null } ?: return
      lastSent = SystemClock.uptimeMillis()
      val jpeg = image.use {
        val plane = it.planes[0]
        // Rows can be longer than the picture is wide.
        val padded = Bitmap.createBitmap(plane.rowStride / plane.pixelStride, it.height, Bitmap.Config.ARGB_8888)
        padded.copyPixelsFromBuffer(plane.buffer)
        val picture = if (padded.width == it.width) padded else Bitmap.createBitmap(padded, 0, 0, it.width, it.height)
        val out = ByteArrayOutputStream(256 * 1024)
        picture.compress(Bitmap.CompressFormat.JPEG, 80, out)
        if (picture !== padded) picture.recycle()
        padded.recycle()
        out.toByteArray()
      }
      Phone.frame(session, jpeg)
    }
  }
}
