// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Saved passwords and sign-in tokens (the Android stand-in for the macOS
 * Keychain). Each secret is encrypted with AES-256-GCM under a non-exportable
 * key in the AndroidKeyStore; the file only holds ciphertext. The service and
 * account are bound to each entry as GCM associated data, so an entry can't be
 * moved to another account.
 *
 * Nothing in here is ever logged, and no exception message leaves this class.
 */
class SecretStore(private val file: File) {
    data class Item(val service: String, val account: String, val secret: String)

    companion object {
        private const val KEYSTORE = "AndroidKeyStore"
        private const val ALIAS = "arkta-secrets"
        private const val TRANSFORM = "AES/GCM/NoPadding"
        private const val MAX_ITEMS = 64
        val SERVICES = setOf("Arkta XMPP", "Arkta Spacebar", "Arkta history", "Arkta XMPP rooms", "Arkta OMEMO")
        /** Keys whose loss loses data (saved history, the OMEMO identity): never evicted. */
        private val KEEP = setOf("Arkta history", "Arkta OMEMO")
        const val MAX_ACCOUNT = 1100
        const val MAX_SECRET = 8192

        fun valid(service: String?, account: String?): Boolean =
            service != null && service in SERVICES && !account.isNullOrEmpty() && account.length <= MAX_ACCOUNT
    }

    private data class Entry(val service: String, val account: String, val iv: String, val ct: String)

    private fun aad(service: String, account: String): ByteArray =
        "arkta-secret-v1\u0000$service\u0000$account".toByteArray(Charsets.UTF_8)

    private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

    private fun existingKey(): SecretKey? = try {
        keyStore().getKey(ALIAS, null) as? SecretKey
    } catch (_: Exception) {
        null
    }

    private fun keyForWrite(): SecretKey {
        existingKey()?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build(),
        )
        return gen.generateKey()
    }

    private fun readEntries(): MutableList<Entry> {
        val out = mutableListOf<Entry>()
        val json = try {
            JSONObject(String(AtomicFile(file).readFully(), Charsets.UTF_8))
        } catch (_: Exception) {
            return out
        }
        val items = json.optJSONArray("items") ?: return out
        for (i in 0 until items.length()) {
            val o = items.optJSONObject(i) ?: continue
            val e = Entry(o.optString("service"), o.optString("account"), o.optString("iv"), o.optString("ct"))
            if (valid(e.service, e.account) && e.iv.isNotEmpty() && e.ct.isNotEmpty()) out.add(e)
        }
        return out
    }

    private fun writeEntries(entries: List<Entry>): Boolean {
        val arr = JSONArray()
        for (e in entries) {
            arr.put(JSONObject().put("service", e.service).put("account", e.account).put("iv", e.iv).put("ct", e.ct))
        }
        val af = AtomicFile(file)
        var out: java.io.FileOutputStream? = null
        return try {
            file.parentFile?.mkdirs()
            out = af.startWrite()
            out.write(JSONObject().put("v", 1).put("items", arr).toString().toByteArray(Charsets.UTF_8))
            af.finishWrite(out)
            true
        } catch (_: Exception) {
            if (out != null) af.failWrite(out)
            false
        }
    }

    /**
     * Every entry that still decrypts. Entries that don't (the Keystore key
     * was lost, e.g. after a restore) are dropped from the file.
     */
    @Synchronized
    fun loadAll(): List<Item> {
        val entries = readEntries()
        if (entries.isEmpty()) return emptyList()
        val key = existingKey()
        val good = mutableListOf<Entry>()
        val items = mutableListOf<Item>()
        if (key != null) {
            for (e in entries) {
                try {
                    val c = Cipher.getInstance(TRANSFORM)
                    c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, Base64.decode(e.iv, Base64.NO_WRAP)))
                    c.updateAAD(aad(e.service, e.account))
                    val secret = String(c.doFinal(Base64.decode(e.ct, Base64.NO_WRAP)), Charsets.UTF_8)
                    items.add(Item(e.service, e.account, secret))
                    good.add(e)
                } catch (_: Exception) {
                    // Undecryptable: dropped below.
                }
            }
        }
        if (good.size != entries.size) writeEntries(good)
        return items
    }

    @Synchronized
    fun set(service: String, account: String, secret: String): Boolean {
        if (!valid(service, account) || secret.isEmpty() || secret.length > MAX_SECRET) return false
        return try {
            val c = Cipher.getInstance(TRANSFORM)
            c.init(Cipher.ENCRYPT_MODE, keyForWrite())
            c.updateAAD(aad(service, account))
            val ct = c.doFinal(secret.toByteArray(Charsets.UTF_8))
            val e = Entry(service, account, Base64.encodeToString(c.iv, Base64.NO_WRAP), Base64.encodeToString(ct, Base64.NO_WRAP))
            val entries = readEntries()
            entries.removeAll { it.service == service && it.account == account }
            entries.add(e)
            // Full: drop the oldest, but never a key in KEEP (losing one loses saved history, or the
            // OMEMO identity contacts trust).
            while (entries.size > MAX_ITEMS) {
                val i = entries.indexOfFirst { it.service !in KEEP }
                if (i < 0) break
                entries.removeAt(i)
            }
            writeEntries(entries)
        } catch (_: Exception) {
            false
        }
    }

    @Synchronized
    fun delete(service: String, account: String): Boolean {
        if (!valid(service, account)) return false
        val entries = readEntries()
        if (!entries.removeAll { it.service == service && it.account == account }) return true
        return writeEntries(entries)
    }
}
