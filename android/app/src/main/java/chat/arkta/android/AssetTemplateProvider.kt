// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import android.content.Context
import com.lynx.tasm.provider.AbsTemplateProvider
import java.util.concurrent.Executors

/** Loads the UI bundle from the APK's assets (only that one file). */
class AssetTemplateProvider(context: Context) : AbsTemplateProvider() {
    companion object {
        const val BUNDLE = "main.lynx.bundle"
        private val loader = Executors.newSingleThreadExecutor { r -> Thread(r, "lynx-template") }
    }

    private val assets = context.applicationContext.assets

    override fun loadTemplate(uri: String, callback: Callback) {
        if (uri != BUNDLE) {
            callback.onFailed("not found")
            return
        }
        loader.execute {
            try {
                val bytes = assets.open(BUNDLE).use { it.readBytes() }
                callback.onSuccess(bytes)
            } catch (e: Exception) {
                callback.onFailed("could not read the UI bundle")
            }
        }
    }
}
