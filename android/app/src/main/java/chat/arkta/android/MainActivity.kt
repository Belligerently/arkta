// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import android.Manifest
import android.content.Intent
import android.content.res.Configuration
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.tasm.LynxView
import com.lynx.tasm.LynxViewBuilder

/** The single activity: one LynxView filling the window. All UI is Lynx. */
/** themes.ts `skinText`: id, then nine colours for light and for dark (either may be missing). */
private val SKIN = Regex("^[a-z0-9-]{1,40}\\|((?:[0-9a-f]{54})?)\\|((?:[0-9a-f]{54})?)$")

class MainActivity : ComponentActivity() {
    private val host get() = ArktaApp.host
    private var lynxView: LynxView? = null

    private val picker = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        host.onPicked(uri)
    }
    private val multiPicker = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        host.onPickedMany(uris)
    }
    private var microphoneAnswer: ((Boolean) -> Unit)? = null
    private val microphonePermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        microphoneAnswer?.invoke(ok)
        microphoneAnswer = null
    }
    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Dev-only design preview: `adb shell am start ... --es preview "chat,dark"`.
        // Release builds ignore the extra.
        if (BuildConfig.DEBUG && savedInstanceState == null) {
            val p = intent?.getStringExtra("preview") ?: ""
            host.preview = if (Regex("^[a-z0-9,_=-]{0,200}$").matches(p)) p else ""
        }

        host.appearance = host.appearanceOf(resources.configuration)
        // Edge to edge: the UI draws behind the status and navigation bars (each screen
        // paints its own strip, so the chat's colour slides with the chat) and pads
        // itself by the insets it is sent, the keyboard's included.
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT >= 29) {
            window.isStatusBarContrastEnforced = false
            window.isNavigationBarContrastEnforced = false
        }
        applySystemBars()
        applySplashTheme()

        val builder = LynxViewBuilder()
        builder.setTemplateProvider(AssetTemplateProvider(this))
        builder.addBehaviors(ArktaApp.xelementBehaviors())
        val view = builder.build(this)
        lynxView = view
        // With a keyboard attached Android would shade the whole page as "focused" after a key press.
        view.defaultFocusHighlightEnabled = false
        window.decorView.defaultFocusHighlightEnabled = false
        setContentView(view)
        ViewCompat.setOnApplyWindowInsetsListener(view) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val d = resources.displayMetrics.density
            host.onInsets(bars.top / d, maxOf(bars.bottom, ime.bottom) / d, bars.left / d, bars.right / d)
            insets
        }
        host.onNewView()
        host.attach(this, view)
        view.renderTemplateUrl(AssetTemplateProvider.BUNDLE, "")

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (host.canGoBack) host.emitGlobal("app:back", JavaOnlyMap()) else moveTaskToBack(true)
            }
        })

        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        if (intent?.action == Notifier.ACTION_OPEN) {
            host.onNotificationTap(intent.getStringExtra(Notifier.EXTRA_TOKEN))
        }
    }

    override fun onResume() {
        super.onResume()
        host.onForeground()
        lynxView?.onEnterForeground()
    }

    override fun onPause() {
        host.onBackground()
        lynxView?.onEnterBackground()
        super.onPause()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        host.onAppearance(host.appearanceOf(newConfig))
        if (host.systemBars == null) applySystemBars()
    }

    override fun onDestroy() {
        host.detach(this)
        lynxView?.destroy()
        lynxView = null
        super.onDestroy()
    }

    fun launchPicker(mimeTypes: Array<String>, many: Boolean): Boolean = try {
        if (many) multiPicker.launch(mimeTypes) else picker.launch(mimeTypes)
        true
    } catch (_: Exception) {
        false
    }

    /** Status/navigation bar icon contrast and the window colour: the UI's choice, else the theme's. */
    fun applySystemBars() {
        val (dark, color) = host.systemBars ?: run {
            // Before the UI has drawn: what it is about to pick, from the saved settings.
            val s = host.prefs.loadSettings()
            val chosenDark = when (s.optString("mode")) {
                "dark" -> true
                "light" -> false
                else -> host.appearanceOf(resources.configuration) == "dark"
            }
            val m3 = s.optString("look") == "m3"
            // A plugin's theme (themes.ts skinText): its background, on the side that shows.
            val sides = SKIN.matchEntire(s.optString("skin"))?.groupValues
            val dark = if (sides == null || sides[1].isEmpty() == sides[2].isEmpty()) chosenDark else sides[1].isEmpty()
            val side = sides?.get(if (dark) 2 else 1).orEmpty()
            dark to if (side.isNotEmpty()) android.graphics.Color.parseColor("#" + side.take(6)) else ContextCompat.getColor(
                this,
                if (m3) (if (dark) R.color.window_m3_dark else R.color.window_m3_light)
                else (if (dark) R.color.window_dark else R.color.window_light),
            )
        }
        // The bars are see-through (the UI paints under them); the colour is the window's,
        // seen only before the UI's first frame.
        @Suppress("DEPRECATION")
        window.statusBarColor = android.graphics.Color.TRANSPARENT
        @Suppress("DEPRECATION")
        window.navigationBarColor = android.graphics.Color.TRANSPARENT
        window.setBackgroundDrawable(ColorDrawable(color))
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    /** The system's start-up screen in the UI's colours; Android remembers it for the next start. */
    fun applySplashTheme() {
        if (Build.VERSION.SDK_INT < 31 || host.preview.isNotEmpty()) return
        val s = host.prefs.loadSettings()
        val m3 = s.optString("look") == "m3"
        splashScreen.setSplashScreenTheme(
            // A plugin's theme with only one side: that side, whatever is chosen.
            when (SKIN.matchEntire(s.optString("skin"))?.groupValues?.let { if (it[2].isEmpty()) "light" else if (it[1].isEmpty()) "dark" else null } ?: s.optString("mode")) {
                "light" -> if (m3) R.style.Theme_Arkta_M3Light else R.style.Theme_Arkta_Light
                "dark" -> if (m3) R.style.Theme_Arkta_M3Dark else R.style.Theme_Arkta_Dark
                else -> if (m3) R.style.Theme_Arkta_M3 else R.style.Theme_Arkta
            }
        )
    }

    /** Asks for the microphone; Android answers "no" at once if it was refused for good. */
    fun askForMicrophone(then: (Boolean) -> Unit) {
        if (microphoneAnswer != null) return then(false)
        microphoneAnswer = then
        try {
            microphonePermission.launch(Manifest.permission.RECORD_AUDIO)
        } catch (_: Exception) {
            microphoneAnswer = null
            then(false)
        }
    }

    /**
     * Asked once, the first time an account comes online (when notifications
     * start to matter), and only if the UI's notify setting isn't "off".
     */
    fun maybeAskForNotifications() {
        if (Build.VERSION.SDK_INT < 33 || host.preview.isNotEmpty() || !host.foreground) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED) return
        val sp = getSharedPreferences("host", MODE_PRIVATE)
        if (sp.getBoolean("asked_notifications", false)) return
        if (host.prefs.loadSettings().optString("notify") == "off") return
        sp.edit().putBoolean("asked_notifications", true).apply()
        notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
}
