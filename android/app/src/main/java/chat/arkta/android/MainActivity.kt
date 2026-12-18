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
import androidx.core.view.WindowInsetsControllerCompat
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.tasm.LynxView
import com.lynx.tasm.LynxViewBuilder

/** The single activity: one LynxView filling the window. All UI is Lynx. */
class MainActivity : ComponentActivity() {
    private val host get() = ArktaApp.host
    private var lynxView: LynxView? = null

    private val picker = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        host.onPicked(uri)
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
        applySystemBars()

        val builder = LynxViewBuilder()
        builder.setTemplateProvider(AssetTemplateProvider(this))
        builder.addBehaviors(ArktaApp.xelementBehaviors())
        val view = builder.build(this)
        lynxView = view
        setContentView(view)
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
        host.foreground = true
        lynxView?.onEnterForeground()
    }

    override fun onPause() {
        host.foreground = false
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

    fun launchPicker(mimeTypes: Array<String>): Boolean = try {
        picker.launch(mimeTypes)
        true
    } catch (_: Exception) {
        false
    }

    /** Status/navigation bar colour and icon contrast: the UI's choice, else the theme's. */
    fun applySystemBars() {
        val (dark, color) = host.systemBars ?: run {
            val dark = host.appearanceOf(resources.configuration) == "dark"
            dark to ContextCompat.getColor(this, R.color.window_bg)
        }
        @Suppress("DEPRECATION")
        window.statusBarColor = color
        @Suppress("DEPRECATION")
        window.navigationBarColor = color
        window.setBackgroundDrawable(ColorDrawable(color))
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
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
