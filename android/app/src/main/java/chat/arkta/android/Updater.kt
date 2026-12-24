// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection

/**
 * Updates from this project's GitHub releases (pre-releases included, so the dev line works too).
 *
 * A release that offers an update carries `update.json`:
 * `{"versionCode": 11, "versionName": "0.2.0-alpha", "apk": "<asset name>", "sha256": "<hex>"}`.
 * The newest release that has one wins. An update is offered only if its versionCode is higher
 * than the installed one. Installing downloads the APK into the app's cache, then checks it
 * before Android sees it: its SHA-256 must match `update.json`, it must be this app, carry the
 * promised versionCode, and be signed with the same certificate as the installed app (Android
 * also refuses a different signer). They tapped Update in Arkta, so Android 12 and later is asked not
 * to ask again. It may anyway, and Play Protect may want to scan a version it hasn't seen: both are
 * left to the person. Android closes Arkta to replace it; a notification then says it is ready.
 * Everything is HTTPS with the system's certificate checks; nothing about the person is sent.
 */
class Updater(private val app: Context) {
    data class Info(val versionCode: Long, val versionName: String, val apkUrl: String, val sha256: String, val size: Long)

    companion object {
        const val REPO = "Belligerently/arkta"
        private const val API = "https://api.github.com/repos/$REPO/releases?per_page=15"
        private const val DOWNLOADS = "https://github.com/$REPO/releases/download/"
        private const val MAX_APK = 200L * 1024 * 1024
        private val HEX64 = Regex("^[0-9a-f]{64}$")

        /** Holds the version being installed, so the one that starts after it knows to say so. */
        fun started(c: Context) = File(c.cacheDir, "update-started")

        /** The install's outcome goes to the UI (set while the host runs). */
        @Volatile
        var onResult: ((ok: Boolean, message: String) -> Unit)? = null
    }

    fun currentCode(): Long = codeOf(app.packageManager.getPackageInfo(app.packageName, 0))

    fun currentName(): String = BuildConfig.VERSION_NAME

    /** The newest offered update, or null when this is up to date. Blocking; throws on network trouble. */
    fun check(): Info? {
        val releases = JSONArray(String(get(API, 4L * 1024 * 1024), Charsets.UTF_8))
        for (i in 0 until releases.length()) {
            val r = releases.optJSONObject(i) ?: continue
            if (r.optBoolean("draft")) continue
            val assets = r.optJSONArray("assets") ?: continue
            val byName = HashMap<String, Pair<String, Long>>()
            for (j in 0 until assets.length()) {
                val a = assets.optJSONObject(j) ?: continue
                val url = a.optString("browser_download_url")
                if (url.startsWith(DOWNLOADS)) byName[a.optString("name")] = url to a.optLong("size")
            }
            val manifest = byName["update.json"] ?: continue
            val u = JSONObject(String(get(manifest.first, 64 * 1024), Charsets.UTF_8))
            val code = u.optLong("versionCode", -1)
            val sha = u.optString("sha256").lowercase()
            val apk = byName[u.optString("apk")] ?: continue
            if (code <= 0 || !HEX64.matches(sha) || apk.second <= 0 || apk.second > MAX_APK) continue
            val name = u.optString("versionName").take(40).ifEmpty { "build $code" }
            return if (code > currentCode()) Info(code, name, apk.first, sha, apk.second) else null
        }
        return null
    }

    /** Whether Android lets Arkta install apps; if not, opens the setting for it. */
    fun mayInstall(): Boolean {
        if (app.packageManager.canRequestPackageInstalls()) return true
        try {
            app.startActivity(
                Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${app.packageName}"))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
        } catch (_: Exception) {
        }
        return false
    }

    /** Download and check the APK (blocking). Returns the checked file. */
    fun download(info: Info, progress: (Long, Long) -> Unit): File {
        val dir = File(app.cacheDir, "updates").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val file = File(dir, "arkta-${info.versionCode}.apk")
        val md = MessageDigest.getInstance("SHA-256")
        val c = open(info.apkUrl)
        try {
            var got = 0L
            c.inputStream.use { input ->
                file.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    var last = 0L
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        got += n
                        if (got > info.size || got > MAX_APK) throw IOException("The download is larger than the release says.")
                        md.update(buf, 0, n)
                        out.write(buf, 0, n)
                        if (got - last >= 256 * 1024) {
                            last = got
                            progress(got, info.size)
                        }
                    }
                }
            }
            if (got != info.size) throw IOException("The download was cut short.")
        } finally {
            c.disconnect()
        }
        val hex = md.digest().joinToString("") { "%02x".format(it) }
        if (hex != info.sha256) fail(file, "The download doesn't match the release's checksum.")
        verify(file, info)
        return file
    }

    private fun fail(file: File, message: String): Nothing {
        file.delete()
        throw IOException(message)
    }

    /** The APK is this app, the promised version, and signed with the installed app's certificate. */
    private fun verify(file: File, info: Info) {
        val pm = app.packageManager
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else @Suppress("DEPRECATION") PackageManager.GET_SIGNATURES
        val apk = pm.getPackageArchiveInfo(file.path, flags) ?: fail(file, "The download isn't a valid app.")
        if (apk.packageName != app.packageName) fail(file, "The download is a different app.")
        if (codeOf(apk) != info.versionCode) fail(file, "The download isn't the version the release names.")
        val mine = signers(pm.getPackageInfo(app.packageName, flags))
        val theirs = signers(apk)
        if (mine.isEmpty() || mine != theirs) fail(file, "The download isn't signed by Arkta's release key.")
    }

    private fun signers(p: PackageInfo): Set<String> {
        val sigs = if (Build.VERSION.SDK_INT >= 28) {
            val s = p.signingInfo ?: return emptySet()
            if (s.hasMultipleSigners()) s.apkContentsSigners else s.signingCertificateHistory
        } else {
            @Suppress("DEPRECATION") p.signatures
        } ?: return emptySet()
        val md = MessageDigest.getInstance("SHA-256")
        return sigs.map { s -> md.digest(s.toByteArray()).joinToString("") { "%02x".format(it) } }.toSet()
    }

    /** Hand the checked APK to Android's installer. */
    fun install(file: File, info: Info) {
        val installer = app.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(app.packageName)
        params.setSize(file.length())
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            session.openWrite("arkta.apk", 0, file.length()).use { out ->
                file.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val pending = PendingIntent.getBroadcast(app, id, Intent(app, UpdateReceiver::class.java).setPackage(app.packageName), flags)
            started(app).writeText(info.versionCode.toString())
            session.commit(pending.intentSender)
        }
    }

    private fun codeOf(p: PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= 28) p.longVersionCode else @Suppress("DEPRECATION") p.versionCode.toLong()

    private fun open(url: String): HttpsURLConnection {
        val u = URL(url)
        if (u.protocol != "https") throw IOException("Not HTTPS.")
        val c = u.openConnection() as HttpsURLConnection
        c.connectTimeout = 15_000
        c.readTimeout = 30_000
        c.instanceFollowRedirects = true
        c.setRequestProperty("User-Agent", "Arkta-Android")
        c.setRequestProperty("Accept", "application/vnd.github+json, application/octet-stream")
        if (c.responseCode != HttpURLConnection.HTTP_OK) {
            val code = c.responseCode
            c.disconnect()
            throw IOException(if (code == 403 || code == 429) "GitHub is limiting requests. Try again later." else "GitHub answered $code.")
        }
        return c
    }

    private fun get(url: String, max: Long): ByteArray {
        val c = open(url)
        try {
            val out = ByteArrayOutputStream()
            c.inputStream.use { input ->
                val buf = ByteArray(16 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    if (out.size() > max) throw IOException("The answer from GitHub was too large.")
                }
            }
            return out.toByteArray()
        } finally {
            c.disconnect()
        }
    }
}

/** Android replaced Arkta: if that was started here, say it can be opened again. */
class UpdatedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val f = Updater.started(context)
        val code = try {
            if (f.exists()) f.readText().trim().toLongOrNull() else null
        } catch (_: IOException) {
            null
        }
        f.delete()
        if (code == BuildConfig.VERSION_CODE.toLong()) Notifier(context).showUpdated(BuildConfig.VERSION_NAME)
    }
}

/** The installer's answer: show its confirmation, or report how it ended. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirm = if (Build.VERSION.SDK_INT >= 33) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                if (confirm != null) {
                    try {
                        context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    } catch (_: Exception) {
                        Updater.onResult?.invoke(false, "Android couldn't show the install screen.")
                    }
                }
            }
            PackageInstaller.STATUS_SUCCESS -> Updater.onResult?.invoke(true, "Updated.")
            PackageInstaller.STATUS_FAILURE_ABORTED -> Updater.onResult?.invoke(false, "The update was cancelled.")
            else -> Updater.onResult?.invoke(false, "Android didn't install the update (code $status).")
        }
    }
}
