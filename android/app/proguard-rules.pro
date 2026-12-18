# Release builds are not minified (isMinifyEnabled = false). If that changes,
# keep the Lynx module and its @LynxMethod methods, which Lynx finds by reflection.
-keep class chat.arkta.android.BridgeModule { *; }
-keep class com.lynx.** { *; }
