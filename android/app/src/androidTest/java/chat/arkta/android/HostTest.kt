// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Runs on a device/emulator: `gradle connectedDebugAndroidTest`. Dummy values only. */
@RunWith(AndroidJUnit4::class)
class HostTest {
    private val ctx = InstrumentationRegistry.getInstrumentation().targetContext

    @Test
    fun secretStoreRoundTrip() {
        val f = File(ctx.cacheDir, "secrets-test.json").apply { delete() }
        val s = SecretStore(f)
        assertTrue(s.loadAll().isEmpty())
        assertTrue(s.set("Arkta XMPP", "test@example.invalid", "dummy-1"))
        assertTrue(s.set("Arkta Spacebar", "t@example.invalid on example.invalid", "dummy-2"))
        // Replaces, does not duplicate.
        assertTrue(s.set("Arkta XMPP", "test@example.invalid", "dummy-3"))
        val all = s.loadAll().associate { (it.service to it.account) to it.secret }
        assertEquals(2, all.size)
        assertEquals("dummy-3", all["Arkta XMPP" to "test@example.invalid"])
        // Only ciphertext on disk.
        val text = f.readText()
        assertFalse(text.contains("dummy-"))
        // Validation.
        assertFalse(s.set("Other", "a", "b"))
        assertFalse(s.set("Arkta XMPP", "", "b"))
        assertFalse(s.set("Arkta XMPP", "a", ""))
        assertFalse(s.set("Arkta XMPP", "a", "x".repeat(8193)))
        // An entry moved to another account no longer decrypts (AAD), and is dropped.
        // Entry 0 is the Spacebar one (the XMPP one was re-added at the end).
        val json = JSONObject(text)
        assertEquals("Arkta Spacebar", json.getJSONArray("items").getJSONObject(0).getString("service"))
        json.getJSONArray("items").getJSONObject(0).put("account", "moved@example.invalid")
        f.writeText(json.toString())
        assertEquals(1, s.loadAll().size)
        assertEquals(1, JSONObject(f.readText()).getJSONArray("items").length())
        assertEquals("dummy-3", s.loadAll().single().secret)
        assertTrue(s.delete("Arkta XMPP", "test@example.invalid"))
        assertTrue(s.loadAll().isEmpty())
        f.delete()
    }

    @Test
    fun prefsCleaning() {
        val st = Prefs.cleanSettings(JSONObject().put("look", "m3").put("mode", "neon").put("extra", "x"))
        assertEquals("""{"look":"m3"}""", st.toString())
        assertNull(Prefs.cleanAccount(JSONObject().put("jid", "no spaces@x.y")))
        assertNull(Prefs.cleanAccount(JSONObject().put("jid", "a\u00A0b@x.y")))
        assertNull(Prefs.cleanAccount(JSONObject().put("jid", "a@b/res")))
        val a = Prefs.cleanAccount(JSONObject().put("jid", " a@b.example ").put("server", "bad server").put("remember", true))!!
        assertEquals("a@b.example", a.getString("jid"))
        assertEquals("", a.getString("server"))
        assertTrue(a.getBoolean("remember"))
        assertNull(Prefs.cleanSbAccount(JSONObject().put("instance", "x").put("login", "")))
        val c = Prefs.cleanCollapsed(JSONObject().put("collapsed", JSONArray(listOf("c:1", "t:22", "c:1", "x:rooms", "x:other", "c:abc", 5))))
        assertEquals("""["c:1","t:22","x:rooms"]""", c.toString())
    }

    @Test
    fun bridgeJson() {
        val m = hashMapOf<String, Any?>(
            "type" to "sb_send",
            "n" to 3.0,
            "f" to 1.5,
            "gone" to null,
            "list" to arrayListOf<Any?>(1, null, "x"),
            "obj" to hashMapOf<String, Any?>("b" to true),
        )
        val o = Json.fromBridge(m) as JSONObject
        assertEquals(3L, o.get("n"))
        assertEquals(1.5, o.getDouble("f"), 0.0)
        assertFalse(o.has("gone"))
        assertEquals("""[1,null,"x"]""", o.getJSONArray("list").toString())
        assertTrue(o.getJSONObject("obj").getBoolean("b"))
        val back = Json.toBridgeMap(JSONObject("""{"a":1,"b":[true,null],"c":{"d":"e"},"z":null}"""))
        assertEquals(1, back["a"])
        assertTrue(back.containsKey("z") && back["z"] == null)
    }
}
