// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs

/** Conversions between Lynx bridge values and org.json. */
object Json {
    private const val MAX_SAFE_INTEGER = 9007199254740991.0

    /**
     * A value from the Lynx bridge (the contents of `ReadableMap.toHashMap()`)
     * as an org.json value, with the same result `JSON.stringify` gives on
     * desktop: object keys whose value is null/undefined are left out, whole
     * numbers are written without a fraction, non-finite numbers become null.
     */
    fun fromBridge(v: Any?): Any = when (v) {
        null -> JSONObject.NULL
        is String -> v
        is Boolean -> v
        is Int, is Long, is Short, is Byte -> (v as Number).toLong()
        is Double, is Float -> {
            val d = (v as Number).toDouble()
            when {
                !d.isFinite() -> JSONObject.NULL
                d == Math.rint(d) && abs(d) <= MAX_SAFE_INTEGER -> d.toLong()
                else -> d
            }
        }
        is Map<*, *> -> JSONObject().also { o ->
            for ((k, x) in v) {
                if (k is String && x != null) o.put(k, fromBridge(x))
            }
        }
        is List<*> -> JSONArray().also { a -> v.forEach { a.put(fromBridge(it)) } }
        is Array<*> -> JSONArray().also { a -> v.forEach { a.put(fromBridge(it)) } }
        else -> JSONObject.NULL
    }

    /** An org.json value as a Lynx bridge value. */
    fun toBridge(v: Any?): Any? = when (v) {
        null -> null
        JSONObject.NULL -> null
        is JSONObject -> toBridgeMap(v)
        is JSONArray -> JavaOnlyArray().also { a -> for (i in 0 until v.length()) a.add(toBridge(v.opt(i))) }
        is Long -> if (v in Int.MIN_VALUE..Int.MAX_VALUE) v.toInt() else v.toDouble()
        is Int, is Double, is Boolean, is String -> v
        is Number -> v.toDouble()
        else -> v.toString()
    }

    fun toBridgeMap(o: JSONObject): JavaOnlyMap {
        val m = JavaOnlyMap()
        val keys = o.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            m[k] = toBridge(o.opt(k))
        }
        return m
    }

    /** `{ok: <ok>}` plus extra fields, for bridge replies. */
    fun reply(ok: Boolean, vararg extra: Pair<String, Any?>): JavaOnlyMap {
        val m = JavaOnlyMap()
        m["ok"] = ok
        for ((k, v) in extra) m[k] = v
        return m
    }
}
