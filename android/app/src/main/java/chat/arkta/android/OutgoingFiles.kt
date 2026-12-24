// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import java.io.File
import java.io.IOException
import java.security.SecureRandom

/**
 * Files the user picked, copied from their content:// URI into
 * cacheDir/outgoing/<random>/<name> so the backend (a separate process with no
 * access to content providers) can read them by path. The random directory
 * keeps the file's own name, which the backend uses as the upload name.
 */
class OutgoingFiles(private val context: Context) {
    sealed class Result {
        class Ok(val file: File, val size: Long) : Result()
        object TooBig : Result()
        object Failed : Result()
    }

    private val dir get() = File(context.cacheDir, "outgoing")
    private val random = SecureRandom()

    companion object {
        const val KEEP_MS = 60 * 60 * 1000L
    }

    /** Removes copies older than an hour (the backend has long finished with them). */
    fun cleanOld() {
        val cutoff = System.currentTimeMillis() - KEEP_MS
        dir.listFiles()?.forEach { f ->
            if (f.lastModified() < cutoff) f.deleteRecursively()
        }
    }

    private fun sanitize(name: String?): String {
        var n = (name ?: "").replace(Regex("[\\u0000-\\u001f\\u007f/\\\\:]"), "_").trim()
        while (n.startsWith(".")) n = n.substring(1)
        if (n.length > 120) {
            val dot = n.lastIndexOf('.')
            val ext = if (dot > 0 && n.length - dot <= 16) n.substring(dot) else ""
            n = n.take(120 - ext.length) + ext
        }
        return n.ifBlank { "file" }
    }

    fun copyIn(uri: Uri, limit: Long): Result {
        val cr = context.contentResolver
        var name: String? = null
        var declared = -1L
        try {
            cr.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val si = c.getColumnIndex(OpenableColumns.SIZE)
                    if (ni >= 0 && !c.isNull(ni)) name = c.getString(ni)
                    if (si >= 0 && !c.isNull(si)) declared = c.getLong(si)
                }
            }
        } catch (_: Exception) {
        }
        // Same limits the backend enforces; checked here too so nothing is sent.
        if (declared > limit) return Result.TooBig
        val bytes = ByteArray(8)
        random.nextBytes(bytes)
        val sub = File(dir, bytes.joinToString("") { "%02x".format(it) })
        if (!sub.mkdirs()) return Result.Failed
        val out = File(sub, sanitize(name))
        var total = 0L
        try {
            val input = cr.openInputStream(uri) ?: run {
                sub.deleteRecursively()
                return Result.Failed
            }
            input.use { ins ->
                out.outputStream().use { os ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = ins.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > limit) {
                            os.close()
                            sub.deleteRecursively()
                            return Result.TooBig
                        }
                        os.write(buf, 0, n)
                    }
                }
            }
        } catch (_: IOException) {
            sub.deleteRecursively()
            return Result.Failed
        } catch (_: SecurityException) {
            sub.deleteRecursively()
            return Result.Failed
        }
        if (total == 0L) {
            sub.deleteRecursively()
            return Result.Failed
        }
        return Result.Ok(out, total)
    }
}
