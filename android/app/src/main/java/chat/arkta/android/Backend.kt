// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/**
 * Owns the `xmpp-core` process: spawns it from nativeLibraryDir, writes
 * commands to its stdin and hands each stdout line to [onLine]. Restarts it
 * after an unexpected exit, like the desktop host (at most 5 times in a row,
 * 1 s, 2 s, ... apart; a `ready` event resets the count).
 *
 * Never logs a command or an event: either can contain a password or token.
 */
class Backend(
    private val context: Context,
    private val secrets: SecretStore,
    /** The local socket for calls' sound. */
    private val audio: String,
    private val onLine: (String) -> Unit,
    private val onExit: (code: Int) -> Unit,
    private val onMissing: () -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val starter = Executors.newSingleThreadExecutor { r -> Thread(r, "xmpp-core-start") }
    private val lock = Any()
    private var proc: Process? = null
    private var stdin: OutputStream? = null
    private var generation = 0
    private val restarts = AtomicInteger(0)
    private val firstSpawn = CountDownLatch(1)

    @Volatile
    var quitting = false
        private set

    val running: Boolean
        get() = synchronized(lock) { proc != null }

    fun start() {
        starter.execute { spawn() }
    }

    /**
     * Wait (off the main thread) until the first start has been tried, so a UI that
     * loads faster than the process starts doesn't think there is no backend.
     */
    fun awaitFirstStart(ms: Long) {
        try {
            firstSpawn.await(ms, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
        }
    }

    /** A `ready` event: the backend is up, so the restart budget is reset. */
    fun resetRestarts() = restarts.set(0)

    private fun spawn() {
        try {
            spawnOnce()
        } finally {
            firstSpawn.countDown()
        }
    }

    private fun spawnOnce() {
        if (quitting) return
        val bin = File(context.applicationInfo.nativeLibraryDir, "libxmppcore.so")
        if (!bin.isFile) {
            onMissing()
            return
        }
        val dataDir = File(context.filesDir, "arkta").apply { mkdirs() }
        // No credentials in argv or env: they are only ever written to stdin.
        val pb = ProcessBuilder(bin.absolutePath).directory(dataDir)
        pb.environment()["ARKTA_DATA_DIR"] = dataDir.absolutePath
        pb.environment()["ARKTA_AUDIO"] = audio
        val p = try {
            pb.start()
        } catch (_: IOException) {
            handleExit(-1, null)
            return
        }
        synchronized(lock) {
            generation++
            val gen = generation
            proc = p
            stdin = BufferedOutputStream(p.outputStream, 64 * 1024)
            thread(name = "xmpp-core-out", isDaemon = true) { readStdout(p) }
            thread(name = "xmpp-core-err", isDaemon = true) { drainStderr(p) }
            thread(name = "xmpp-core-wait", isDaemon = true) {
                val code = try {
                    p.waitFor()
                } catch (_: InterruptedException) {
                    -1
                }
                handleExit(code, gen)
            }
            // The saved secrets go first, before any command from the UI (which
            // waits on this lock), so a "sign in with the saved password" finds them.
            val items = try {
                secrets.loadAll()
            } catch (_: Exception) {
                emptyList()
            }
            if (items.isNotEmpty()) {
                val arr = JSONArray()
                for (it in items) {
                    arr.put(JSONObject().put("service", it.service).put("account", it.account).put("secret", it.secret))
                }
                writeLocked(JSONObject().put("type", "host_secrets").put("items", arr).toString())
            }
        }
    }

    private fun readStdout(p: Process) {
        try {
            p.inputStream.bufferedReader(Charsets.UTF_8).use { r ->
                while (true) {
                    val line = r.readLine() ?: break
                    try {
                        onLine(line)
                    } catch (_: Exception) {
                        // Never let one bad line stop the reader (and never log it).
                    }
                }
            }
        } catch (_: IOException) {
        }
    }

    private fun drainStderr(p: Process) {
        // Discarded: backend diagnostics could mention account names. Debug
        // builds note only how much was written.
        var total = 0L
        try {
            val buf = ByteArray(8192)
            val s = p.errorStream
            while (true) {
                val n = s.read(buf)
                if (n < 0) break
                total += n
            }
        } catch (_: IOException) {
        }
        if (BuildConfig.DEBUG && total > 0) Log.d("Arkta", "backend stderr: $total bytes")
    }

    private fun handleExit(code: Int, gen: Int?) {
        synchronized(lock) {
            if (gen != null && gen != generation) return
            proc = null
            try {
                stdin?.close()
            } catch (_: IOException) {
            }
            stdin = null
        }
        if (quitting) return
        onExit(code)
        val n = restarts.getAndIncrement()
        if (n < 5) main.postDelayed({ start() }, 1000L * (n + 1))
    }

    private fun writeLocked(line: String): Boolean {
        val s = stdin ?: return false
        return try {
            s.write(line.toByteArray(Charsets.UTF_8))
            s.write('\n'.code)
            s.flush()
            true
        } catch (_: IOException) {
            false
        }
    }

    /** Write one command line to the backend. Never logged. */
    fun send(json: String): Boolean = synchronized(lock) { writeLocked(json) }

    /** App shutdown: closing stdin makes the backend sign out and exit. */
    fun stop() {
        quitting = true
        val p: Process?
        synchronized(lock) {
            p = proc
            try {
                stdin?.close()
            } catch (_: IOException) {
            }
            stdin = null
        }
        if (p != null) main.postDelayed({ p.destroy() }, 1500)
    }
}
