package app.selfchat

import android.Manifest
import android.app.KeyguardManager
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.net.Uri
import android.os.Build
import android.os.CancellationSignal
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import org.json.JSONObject
import java.io.File
import java.lang.ref.WeakReference
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * What Rust asks the phone for (src-tauri/src/phone.rs): files picked in
 * Android's own picker, the microphone, the phone's own unlock, and calls and
 * screen sharing that go on while another app is in front.
 *
 * The functions Rust calls block until there's an answer, so Rust never
 * calls them on the main thread.
 */
object Phone {
  init {
    System.loadLibrary("selfchat_app_lib")
  }

  /** Lets Rust find this class later, from any thread. */
  @JvmStatic external fun ready()

  /** A selfchat link opened from another app. */
  @JvmStatic external fun linkOpened(url: String)

  /** Hang up on the ongoing call's notification. */
  @JvmStatic external fun hangUp()

  /** One picture of the shared screen, as a JPEG; empty when sharing ended. */
  @JvmStatic external fun frame(session: Int, jpeg: ByteArray)

  private var activity = WeakReference<MainActivity>(null)

  @Volatile
  private var context: Context? = null

  fun attach(main: MainActivity) {
    activity = WeakReference(main)
    context = main.applicationContext
    ready()
  }

  /** The app's screens, for the parts that ask the person something. */
  private fun screens(): MainActivity? = activity.get()?.takeUnless { it.isFinishing || it.isDestroyed }

  // Files ----------------------------------------------------------------

  /**
   * Copies a file chosen in Android's picker into the app's cache under its
   * own name, and returns the copy's path. The picker gives an address only
   * Android can open, and Rust needs a file. Empty when it can't be read.
   */
  @JvmStatic
  fun importFile(uri: String): String {
    val app = context ?: return ""
    val from = Uri.parse(uri)
    val folder = File(File(app.cacheDir, "picked"), UUID.randomUUID().toString())
    return try {
      folder.mkdirs()
      val to = File(folder, nameOf(app, from))
      app.contentResolver.openInputStream(from)!!.use { input -> to.outputStream().use { input.copyTo(it) } }
      to.absolutePath
    } catch (e: Exception) {
      folder.deleteRecursively()
      ""
    }
  }

  /** Copies the file at `path` to the place chosen in Android's save screen. */
  @JvmStatic
  fun exportFile(path: String, uri: String): Boolean {
    val app = context ?: return false
    return try {
      app.contentResolver.openOutputStream(Uri.parse(uri), "wt")!!.use { out -> File(path).inputStream().use { it.copyTo(out) } }
      true
    } catch (e: Exception) {
      false
    }
  }

  /** Takes away the empty file Android made for a save that didn't happen. */
  @JvmStatic
  fun discard(uri: String) {
    val app = context ?: return
    try {
      DocumentsContract.deleteDocument(app.contentResolver, Uri.parse(uri))
    } catch (e: Exception) {
      // Not every place lets the app delete.
    }
  }

  /** The file's own name, safe as a file name, with an ending that fits its type. */
  private fun nameOf(app: Context, uri: Uri): String {
    val shown = app.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
      if (it.moveToFirst()) it.getString(0) else null
    }
    val name = (shown ?: uri.lastPathSegment ?: "file")
      .map { if (it == '/' || it == '\\' || it.isISOControl()) '_' else it }
      .joinToString("")
      .trim()
      // File names hold 255 bytes, and a letter takes up to four.
      .takeLast(60)
    if (name.isEmpty() || name == "." || name == "..") return "file"
    if (name.contains('.')) return name
    val ending = app.contentResolver.getType(uri)?.let { MimeTypeMap.getSingleton().getExtensionFromMimeType(it) }
    return if (ending == null) name else "$name.$ending"
  }

  // The microphone -------------------------------------------------------

  /** Whether selfchat may use the microphone, asking the first time. */
  @JvmStatic
  fun askForMicrophone(): Boolean {
    val app = context ?: return false
    if (allowed(app, Manifest.permission.RECORD_AUDIO)) return true
    val screens = screens() ?: return false
    val answer = ArrayBlockingQueue<Boolean>(1)
    screens.runOnUiThread {
      screens.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO)) { answer.offer(it == true) }
    }
    return answer.poll(ANSWER_WITHIN_S, TimeUnit.SECONDS) ?: false
  }

  fun allowed(context: Context, permission: String): Boolean =
    context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

  // The phone's own unlock, for the app lock -------------------------------

  /** Whether the phone has a fingerprint, face or screen lock to ask for (Android 10 and newer). */
  @JvmStatic
  fun canUnlock(): Boolean {
    val app = context ?: return false
    return Build.VERSION.SDK_INT >= 29 && app.getSystemService(KeyguardManager::class.java).isDeviceSecure
  }

  /** Asks for the fingerprint, face or screen lock. True when it's you. */
  @JvmStatic
  fun unlock(title: String): Boolean {
    val screens = screens() ?: return false
    if (Build.VERSION.SDK_INT < 29 || !canUnlock()) return false
    val answer = ArrayBlockingQueue<Boolean>(1)
    val cancel = CancellationSignal()
    screens.runOnUiThread {
      try {
        val prompt = BiometricPrompt.Builder(screens).setTitle(title)
        if (Build.VERSION.SDK_INT >= 30) {
          prompt.setAllowedAuthenticators(
            BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL
          )
        } else {
          @Suppress("DEPRECATION")
          prompt.setDeviceCredentialAllowed(true)
        }
        prompt.build().authenticate(cancel, screens.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult?) {
            answer.offer(true)
          }

          override fun onAuthenticationError(code: Int, message: CharSequence?) {
            answer.offer(false)
          }
        })
      } catch (e: Exception) {
        Logger.error("couldn't ask for the phone's unlock: $e")
        answer.offer(false)
      }
    }
    val you = answer.poll(ANSWER_WITHIN_S, TimeUnit.SECONDS)
    if (you == null) screens.runOnUiThread { cancel.cancel() }
    return you ?: false
  }

  // Calls ----------------------------------------------------------------

  /** You're in a call (`{"name"}`), or not any more (empty). */
  @JvmStatic
  fun call(json: String) {
    val app = context ?: return
    if (json.isEmpty()) {
      ScreenShare.stopAll()
      CallService.end(app)
      return
    }
    val name = try { JSONObject(json).optString("name") } catch (e: Exception) { "" }
    CallService.start(app, name)
  }

  // Sharing the screen ----------------------------------------------------

  /**
   * Asks to share the screen and starts it. Empty when it started,
   * "cancelled" when you chose not to, else what went wrong.
   */
  @JvmStatic
  fun startCapture(session: Int, maxHeight: Int, maxFps: Int): String {
    val screens = screens() ?: return "Open selfchat to share your screen."
    return ScreenShare.start(screens, session, maxHeight, maxFps)
  }

  @JvmStatic
  fun stopCapture(session: Int) = ScreenShare.stop(session)

  @JvmStatic
  fun setCaptureLimits(session: Int, maxHeight: Int, maxFps: Int) = ScreenShare.setLimits(session, maxHeight, maxFps)

  /** How long a question to the person stays open. */
  const val ANSWER_WITHIN_S = 90L
}
