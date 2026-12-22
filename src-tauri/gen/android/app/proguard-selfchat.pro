# Called from Rust (JNI) and by name.
-keep class app.selfchat.WakeWorker { *; }
-keep class app.selfchat.ConnectionService { *; }
-keep class app.selfchat.Phone { *; }
# Called from the app's screens.
-keepclassmembers class * {
  @android.webkit.JavascriptInterface <methods>;
}
-keep class app.selfchat.GoogleFcm { *; }

# WorkManager makes its database by name, which R8 can't see: without this
# the release app closes as it opens.
-keep class * extends androidx.room.RoomDatabase { <init>(); }
-keep class * extends androidx.work.ListenableWorker { <init>(...); }
-keep class * extends androidx.work.InputMerger { <init>(); }
