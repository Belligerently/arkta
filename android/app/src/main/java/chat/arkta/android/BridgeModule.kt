// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import android.content.Context
import com.lynx.jsbridge.LynxMethod
import com.lynx.jsbridge.LynxModule
import com.lynx.react.bridge.Callback
import com.lynx.react.bridge.ReadableMap
import org.json.JSONObject

/**
 * `NativeModules.bridge` for the UI: `call(name, params, callback)`, the same
 * names as the desktop host's lynxBridge.handle(...). Never logs arguments.
 */
class BridgeModule(context: Context) : LynxModule(context) {
    @LynxMethod
    fun call(name: String?, params: ReadableMap?, callback: Callback?) {
        val args = try {
            @Suppress("DEPRECATION")
            params?.toHashMap()?.let { Json.fromBridge(it) as? JSONObject } ?: JSONObject()
        } catch (_: Exception) {
            JSONObject()
        }
        ArktaApp.host.call(name ?: "", args) { res ->
            try {
                callback?.invoke(res)
            } catch (_: Exception) {
                // The view that asked is gone.
            }
        }
    }
}
