// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * UI preferences and the last signed-in accounts, as small JSON files in the
 * app's private files dir. A port of the cleanX, loadX and saveX functions in
 * app/src/main/desktop/main.ts: every value is checked the same way before
 * it is written, and nothing here is ever a password or token.
 *
 * In design-preview mode loads return nothing and saves succeed without
 * writing, exactly like desktop.
 */
class Prefs(private val dir: File, private val preview: () -> Boolean) {
    private val settingsFile = File(dir, "settings.json")
    private val sidebarFile = File(dir, "sidebar.json")
    private val accountFile = File(dir, "account.json")
    private val sbAccountFile = File(dir, "spacebar.json")

    companion object {
        private val SETTINGS_SCHEMA: Map<String, List<String>> = linkedMapOf(
            "look" to listOf("arkta", "m3"),
            "mode" to listOf("system", "light", "dark"),
            "motion" to listOf("full", "reduced"),
            "notify" to listOf("off", "names", "text"),
            "history" to listOf("keep", "off"),
            // Which platform's screens are showing (both can be signed in).
            "platform" to listOf("xmpp", "spacebar", "harmony"),
            "previews" to listOf("any", "instance"),
            "updates" to listOf("auto", "manual"),
            "cache" to listOf("keep", "off"),
            // The version of the terms accepted here.
            "terms" to listOf("1"),
            "noise" to listOf("on", "off"),
            "sounds" to listOf("on", "off"),
        )
        /** The chosen microphone and speakers, and people's volumes: any text of a sane length. */
        private val SETTINGS_IDS = listOf("voiceInput", "voiceOutput", "volumes", "skin")

        private val COLLAPSED_ID = Regex("^[ctmf]:[0-9]{1,25}$")
        private val COLLAPSED_XMPP = Regex("^x:(rooms|people)$")
        /** JavaScript's `\s`, spelled out (Android's regex engine has no (?U) flag). */
        const val JS_SPACE = "\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF"
        private val BARE_JID = Regex("^[^${JS_SPACE}@/]+@[^${JS_SPACE}@/]+$")
        private val WHITESPACE = Regex("[$JS_SPACE]")

        fun cleanSettings(raw: JSONObject?): JSONObject {
            val out = JSONObject()
            if (raw == null) return out
            for ((k, allowed) in SETTINGS_SCHEMA) {
                val v = raw.opt(k)
                if (v is String && v in allowed) out.put(k, v)
            }
            for (k in SETTINGS_IDS) {
                val v = raw.opt(k)
                if (v is String && v.isNotEmpty() && v.length <= 512) out.put(k, v)
            }
            return out
        }

        fun cleanCollapsed(raw: JSONObject?): JSONArray {
            val list = raw?.opt("collapsed") as? JSONArray ?: return JSONArray()
            val seen = LinkedHashSet<String>()
            for (i in 0 until list.length()) {
                val k = list.opt(i)
                if (k is String && (COLLAPSED_ID.matches(k) || COLLAPSED_XMPP.matches(k))) seen.add(k)
            }
            val all = seen.toList()
            return JSONArray(all.takeLast(2000))
        }

        fun cleanAccount(raw: JSONObject?): JSONObject? {
            if (raw == null) return null
            val jid = (raw.opt("jid") as? String)?.trim() ?: ""
            // A bare address only: something@domain, no spaces, sane length.
            if (!BARE_JID.matches(jid) || jid.length > 1024) return null
            val s = raw.opt("server") as? String
            val server = if (s != null && s.length <= 300 && !WHITESPACE.containsMatchIn(s)) s else ""
            return JSONObject().put("jid", jid).put("server", server).put("remember", raw.opt("remember") == true)
        }

        fun cleanSbAccount(raw: JSONObject?, one: Boolean = false): JSONObject? {
            if (raw == null) return null
            val instance = (raw.opt("instance") as? String)?.trim() ?: ""
            val login = (raw.opt("login") as? String)?.trim() ?: ""
            if (instance.isEmpty() || instance.length > 300 || WHITESPACE.containsMatchIn(instance)) return null
            if (login.isEmpty() || login.length > 320 || WHITESPACE.containsMatchIn(login)) return null
            val out = JSONObject().put("instance", instance).put("login", login).put("remember", raw.opt("remember") == true)
            // What to call it in the list of accounts.
            (raw.opt("name") as? String)?.trim()?.takeIf { it.isNotEmpty() }?.let { out.put("name", it.take(64)) }
            val others = raw.opt("others") as? JSONArray
            if (!one && others != null) {
                val clean = JSONArray()
                for (i in 0 until minOf(others.length(), 9)) cleanSbAccount(others.opt(i) as? JSONObject, true)?.let { clean.put(it) }
                out.put("others", clean)
            }
            return out
        }
    }

    private fun read(f: File): JSONObject? = try {
        JSONObject(String(AtomicFile(f).readFully(), Charsets.UTF_8))
    } catch (_: Exception) {
        null
    }

    private fun write(f: File, json: JSONObject): Boolean {
        val af = AtomicFile(f)
        var out: java.io.FileOutputStream? = null
        return try {
            dir.mkdirs()
            out = af.startWrite()
            out.write(json.toString(2).toByteArray(Charsets.UTF_8))
            af.finishWrite(out)
            true
        } catch (_: Exception) {
            if (out != null) af.failWrite(out)
            false
        }
    }

    fun loadSettings(): JSONObject = if (preview()) JSONObject() else cleanSettings(read(settingsFile))

    fun saveSettings(raw: JSONObject?): Boolean = if (preview()) true else write(settingsFile, cleanSettings(raw))

    fun loadCollapsed(): JSONArray = if (preview()) JSONArray() else cleanCollapsed(read(sidebarFile))

    fun saveCollapsed(raw: JSONObject?): Boolean =
        if (preview()) true else write(sidebarFile, JSONObject().put("collapsed", cleanCollapsed(raw)))

    fun loadAccount(): JSONObject? = if (preview()) null else cleanAccount(read(accountFile))

    fun saveAccount(raw: JSONObject?): Boolean {
        if (preview()) return true
        val acct = cleanAccount(raw) ?: return false
        return write(accountFile, acct)
    }

    fun loadSbAccount(): JSONObject? = if (preview()) null else cleanSbAccount(read(sbAccountFile))

    fun saveSbAccount(raw: JSONObject?): Boolean {
        if (preview()) return true
        val acct = cleanSbAccount(raw) ?: return false
        return write(sbAccountFile, acct)
    }
}
