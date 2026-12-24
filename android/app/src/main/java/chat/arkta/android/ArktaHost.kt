// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Handler
import android.os.Looper
import com.lynx.react.bridge.JavaOnlyArray
import com.lynx.react.bridge.JavaOnlyMap
import com.lynx.tasm.LynxView
import org.json.JSONObject
import java.io.File
import java.lang.ref.WeakReference
import java.net.URI
import java.util.concurrent.Executors
import kotlin.concurrent.thread

/**
 * The Android host: a Kotlin port of app/src/main/desktop/main.ts. It relays
 * newline-delimited JSON between the Lynx UI and the `xmpp-core` process and
 * answers the UI's `NativeModules.bridge.call(name, params, cb)` requests.
 * It contains no XMPP logic and never logs command or event payloads.
 *
 * Lives in [ArktaApp], so the backend survives Activity recreation.
 */
class ArktaHost(private val app: Context) {
    companion object {
        const val UI_EVENT = "xmpp:event"

        // Commands the UI may send: the desktop list, verbatim. `set_avatar`,
        // `sb_send_files`, `sb_set_picture`, `sb_file_preview` and `send_file` are absent
        // (only the host sends them, with files the user picked), and so is `host_secrets`.
        val ALLOWED: Set<String> = setOf(
            "connect",
            "forget_password",
            "disconnect",
            "send_message",
            "get_contacts",
            "ping",
            "get_licenses",
            "get_plugins",
            "plugin_remove",
            "get_license_text",
            "join_room",
            "leave_room",
            "send_room_message",
            "get_avatar",
            "resolve_address",
            "discover_rooms",
            "answer_subscription",
            "set_presence",
            "add_contact",
            "rename_contact",
            "remove_contact",
            "chat_state",
            "load_history",
            // Spacebar: a second, independent session in the same backend.
            "sb_connect",
            "sb_mfa",
            "sb_disconnect",
            "sb_forget_token",
            "sb_send",
            "sb_history",
            "sb_ack",
            "sb_pins",
            "sb_pin",
            "sb_kick",
            "sb_ban",
            "sb_search",
            "sb_delete_guild",
            "sb_archive_thread",
            "sb_set_overwrite",
            "sb_delete_overwrite",
            "get_media",
            "send_reaction",
            "retract",
            "invite_to_room",
            "moderate",
            "set_subject",
            "history_settings",
            "clear_history",
            "sb_members",
            "sb_profile",
            "sb_create_invite",
            "sb_leave_guild",
            "sb_update_guild",
            "sb_open_dm",
            "sb_edit",
            "sb_delete",
            "sb_react",
            "sb_typing",
            "sb_media",
            "sb_discover",
            "sb_join_guild",
            "sb_friend_request",
            "sb_set_relationship",
            "sb_remove_relationship",
            "sb_join_invite",
            "sb_create_guild",
            "sb_create_channel",
            "sb_update_channel",
            "sb_delete_channel",
            "sb_create_role",
            "sb_update_role",
            "sb_role_counts",
            "sb_delete_role",
            "sb_member_role",
            "sb_create_thread",
            "sb_vote",
            "sb_set_status",
            "sb_voice_join",
            "sb_voice_leave",
            "sb_voice_mute",
            "sb_voice_devices",
            "sb_voice_use",
            "sb_voice_volume",
            "x_call_start",
            "x_call_answer",
            "x_call_end",
            "x_call_mute",
            "x_call_use",
            "call_ring",
            "call_settings",
            "sb_group_dm",
            "sb_notify_guild",
            "sb_notify_channel",
            "sb_edit_profile",
            "sb_set_nick",
            "sb_get_note",
            "sb_set_note",
            "sb_gifs",
            "sb_send_poll",
            "sb_reactors",
            "sb_timeout",
            "sb_bans",
            "sb_unban",
            "sb_invites",
            "sb_delete_invite",
            "sb_rename_emoji",
            "sb_delete_emoji",
            "sb_sessions",
            "sb_end_session",
            "media_settings",
            "cache_settings",
            "omemo_chat",
            "omemo_set",
            "omemo_trust",
            "sb_ack_bulk",
            "sb_mentions",
            "sb_set_custom_status",
            "sb_set_folders",
            "sb_account",
            "sb_edit_account",
            "sb_mfa_setup",
            "sb_mfa_enable",
            "sb_mfa_disable",
            "sb_backup_codes",
            "sb_remove_key",
            "sb_close_account",
            "sb_cache",
        )

        private const val SB = "spacebar"
        private const val XMPP = "xmpp"
        private const val DISCONNECTED = """{"type":"connection_state","state":"disconnected"}"""
        private const val SB_DISCONNECTED = """{"type":"sb_state","state":"disconnected"}"""
        /** Calls need the phone's microphone, sound and screen: these come through here first. */
        private val CALL_COMMANDS = setOf("sb_voice_join", "sb_voice_mute", "sb_voice_devices", "sb_voice_use", "x_call_start", "x_call_answer", "x_call_mute", "x_call_use", "call_ring")
        private const val WAKE = """{"type":"wake"}"""
        private val DIGITS_20 = Regex("^[0-9]{1,20}$")
        private val BAD_TO = Regex("[${Prefs.JS_SPACE}<>\"']")
        private val COLOR = Regex("^#[0-9a-fA-F]{6}$")
        private val CONTROL = Regex("[\\u0000-\\u001f]")
        private val PICTURES = setOf("png", "jpg", "jpeg", "gif", "webp")
        private const val SB_FILE_LIMIT = 25L * 1024 * 1024
        // plugins.rs MAX_FILE.
        private const val PLUGIN_LIMIT = 64L * 1024
        private const val XMPP_FILE_LIMIT = 100L * 1024 * 1024
        // The backend's own avatar limit (avatar.rs MAX_FILE_BYTES).
        private const val AVATAR_LIMIT = 10L * 1024 * 1024
    }

    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "arkta-files") }
    private val secrets = SecretStore(File(app.filesDir, "secrets.json"))
    val prefs = Prefs(app.filesDir) { preview.isNotEmpty() }
    val notifier = Notifier(app)
    private val files = OutgoingFiles(app)
    private val updater = Updater(app)
    private val updates = Executors.newSingleThreadExecutor { r -> Thread(r, "arkta-updates") }
    @Volatile
    private var offered: Updater.Info? = null

    /** Dev-only design preview (debug builds; set by MainActivity from an intent extra). */
    @Volatile
    var preview: String = ""

    @Volatile
    private var lastState: String = DISCONNECTED

    @Volatile
    private var lastSbState: String = SB_DISCONNECTED

    @Volatile
    var appearance: String = appearanceOf(app.resources.configuration)

    /** Set on the main thread by MainActivity. */
    var view: LynxView? = null
    private var activityRef: WeakReference<MainActivity>? = null
    val activity: MainActivity? get() = activityRef?.get()

    @Volatile
    var foreground = false

    @Volatile
    var canGoBack = false

    /** Last `app:systemBars` request (dark, colour), re-applied to a new activity. */
    @Volatile
    var systemBars: Pair<Boolean, Int>? = null

    private var pendingPick: Pick? = null
    /** Picked Spacebar files waiting to be sent, by the id the UI knows them by (it never sees a path). */
    private val picked = java.util.concurrent.ConcurrentHashMap<String, File>()
    private var pendingClick: Pair<String, String>? = null

    val audio = CallAudio(app, { prefs.loadSettings().optString("noise") == "off" }) { toUI(it) }
    private val ringer = Ringer(app)
    /** Who calls (platform, name, target), while it rings. */
    private var ringing: Triple<String, String, String>? = null
    private val backend = Backend(
        app,
        secrets,
        audio.name,
        onLine = ::onBackendLine,
        onExit = { code ->
            lastState = DISCONNECTED
            lastSbState = SB_DISCONNECTED
            main.post {
                endCall()
                ring(null, false)
            }
            toUI(JSONObject().put("type", "error").put("code", "backend").put("message", "Backend stopped unexpectedly ($code). Restarting…").toString())
            toUI(lastState)
            toUI(lastSbState)
        },
        onMissing = {
            toUI(JSONObject().put("type", "error").put("code", "backend").put("message", "Backend binary not found. Rebuild the app with scripts/build-android.sh.").toString())
        },
    )

    fun start() {
        notifier.ensureChannel()
        io.execute { files.cleanOld() }
        audio.start()
        backend.start()
        watchNetwork()
    }

    // ---- waking the backend ----------------------------------------------------
    // In the background Android freezes the app, backend included, and sockets can die
    // without a word; a new network kills them too. Either way the backend would only
    // notice at its next heartbeat (up to a minute or more), so tell it to check now.

    @Volatile
    private var wasAway = false

    private fun wake() {
        thread(name = "arkta-wake") { backend.send(WAKE) }
    }

    /** MainActivity.onResume. */
    fun onForeground() {
        foreground = true
        notifier.hideCall()
        if (wasAway) wake()
        wasAway = false
    }

    /** MainActivity.onPause. */
    fun onBackground() {
        foreground = false
        wasAway = true
        ringing?.let { notifier.showCall(it.first, it.second, it.third) }
    }

    private fun watchNetwork() {
        val cm = app.getSystemService(ConnectivityManager::class.java) ?: return
        try {
            cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                private var current: Network? = null

                override fun onAvailable(network: Network) {
                    // The first call is the network we started on; later ones are a switch.
                    val switched = current != null && current != network
                    current = network
                    if (switched) wake()
                }
            })
        } catch (_: Exception) {
            // Not fatal: the heartbeat still notices, only later.
        }
    }

    fun stop() = backend.stop()

    fun appearanceOf(c: Configuration): String =
        if ((c.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES) "dark" else "light"

    // ---- backend -> UI -------------------------------------------------------

    /** The event's `type`, read without parsing the whole line (it can be megabytes of media). */
    private fun typeOf(line: String): String? {
        val prefix = "{\"type\":\""
        if (line.startsWith(prefix)) {
            val end = line.indexOf('"', prefix.length)
            if (end > prefix.length) {
                val t = line.substring(prefix.length, end)
                if (t.all { it == '_' || it in 'a'..'z' || it in '0'..'9' }) return t
            }
        }
        // serde writes the tag first; anything else gets a full parse.
        return try {
            JSONObject(line).opt("type") as? String
        } catch (_: Exception) {
            null
        }
    }

    private fun onBackendLine(line: String) {
        if (line.isEmpty() || line[0] != '{') return
        val type = typeOf(line) ?: return
        when (type) {
            // Secrets for the Keystore-backed store: never forwarded, never logged.
            "host_secret" -> {
                handleHostSecret(line)
                return
            }
            "connection_state" -> {
                lastState = line
                if (line.contains("\"state\":\"disconnected\"")) main.post { endCall(XMPP) }
                if (line.contains("\"state\":\"online\"")) main.post { activity?.maybeAskForNotifications() }
            }
            "sb_voice" -> if (JSONObject(line).optString("state") == "idle") main.post { endCall(SB) }
            "x_call" -> if (JSONObject(line).optString("state") == "idle") main.post { endCall(XMPP) }
            "sb_state" -> {
                lastSbState = line
                if (line.contains("\"state\":\"online\"")) main.post { activity?.maybeAskForNotifications() }
                if (line.contains("\"state\":\"disconnected\"")) main.post { endCall(SB) }
            }
            "ready" -> backend.resetRestarts()
        }
        toUI(line)
    }

    private fun handleHostSecret(line: String) {
        try {
            val o = JSONObject(line)
            val service = o.opt("service") as? String
            val account = o.opt("account") as? String
            if (!SecretStore.valid(service, account)) return
            when (o.opt("op")) {
                "set" -> {
                    val secret = o.opt("secret") as? String ?: return
                    secrets.set(service!!, account!!, secret)
                }
                "delete" -> secrets.delete(service!!, account!!)
            }
        } catch (_: Exception) {
            // Never log: the line holds a secret.
        }
    }

    /** One `xmpp:event` (a JSON object string; the UI JSON.parses strings). Dropped if there is no UI yet. */
    fun toUI(json: String) {
        main.post { view?.sendGlobalEvent(UI_EVENT, JavaOnlyArray.of(json)) }
    }

    /** System bar and keyboard insets in dp (top, bottom, left, right), for the UI's padding. */
    private var insets = doubleArrayOf(0.0, 0.0, 0.0, 0.0)

    private fun insetsMap(): JavaOnlyMap = JavaOnlyMap().apply {
        putDouble("top", insets[0])
        putDouble("bottom", insets[1])
        putDouble("left", insets[2])
        putDouble("right", insets[3])
    }

    fun onInsets(top: Float, bottom: Float, left: Float, right: Float) {
        val next = doubleArrayOf(top.toDouble(), bottom.toDouble(), left.toDouble(), right.toDouble())
        if (next.contentEquals(insets)) return
        insets = next
        emitGlobal("app:insets", insetsMap())
    }

    fun emitGlobal(name: String, data: JavaOnlyMap) {
        main.post { view?.sendGlobalEvent(name, JavaOnlyArray.of(data)) }
    }

    // ---- activity hooks ------------------------------------------------------

    fun attach(a: MainActivity, v: LynxView) {
        activityRef = WeakReference(a)
        view = v
    }

    fun detach(a: MainActivity) {
        if (activity === a) {
            activityRef = null
            view = null
            foreground = false
        }
        // The activity died with a picker open: answer the UI now.
        pendingPick?.let {
            pendingPick = null
            it.callback(Json.reply(false))
        }
    }

    fun onAppearance(next: String) {
        if (next == appearance) return
        appearance = next
        val m = JavaOnlyMap()
        m["appearance"] = next
        emitGlobal("app:appearance", m)
    }

    /** A tap on one of our notifications (the intent carries only a random token). */
    fun onNotificationTap(token: String?) {
        val hit = notifier.take(token ?: return) ?: return
        pendingClick = hit
        flushClick()
    }

    private var uiReady = false

    private fun flushClick() {
        val c = pendingClick ?: return
        if (!uiReady || view == null) return
        pendingClick = null
        if (c.first == Notifier.ANSWER) return toUI("{\"type\":\"call_action\",\"action\":\"answer\"}")
        toUI(JSONObject().put("type", "notification_click").put("platform", c.first).put("target", c.second).toString())
    }

    /** A fresh LynxView: wait for its xmpp:snapshot before sending a pending click. */
    fun onNewView() {
        uiReady = false
    }

    // ---- UI -> host (NativeModules.bridge.call) -------------------------------

    /** Dispatches one bridge call. [reply] may be called on any thread, exactly once. */
    fun call(name: String, args: JSONObject, reply: (JavaOnlyMap) -> Unit) {
        when (name) {
            // UI -> backend. Returns {ok} at once; results arrive as events.
            "xmpp:command" -> {
                val type = args.opt("type")
                if (type !is String || type !in ALLOWED) {
                    reply(Json.reply(false, "error" to "unknown command"))
                } else if (type in CALL_COMMANDS) {
                    main.post { voiceCommand(type, args) }
                    reply(Json.reply(true))
                } else {
                    reply(Json.reply(backend.send(args.toString())))
                }
            }
            // Lets a freshly loaded UI catch up with the current state.
            "xmpp:snapshot" -> thread(name = "arkta-snapshot") {
                // A cold start can load the UI before the backend process is up: wait for
                // it (briefly), or the UI would skip signing in with the saved token.
                backend.awaitFirstStart(4000)
                val m = JavaOnlyMap()
                m["backend"] = backend.running
                m["state"] = parseOr(lastState, DISCONNECTED)
                m["appearance"] = appearance
                m["preview"] = preview
                m["settings"] = Json.toBridgeMap(prefs.loadSettings())
                m["account"] = prefs.loadAccount()?.let { Json.toBridgeMap(it) }
                m["sbState"] = parseOr(lastSbState, SB_DISCONNECTED)
                m["sbAccount"] = prefs.loadSbAccount()?.let { Json.toBridgeMap(it) }
                m["collapsed"] = Json.toBridge(prefs.loadCollapsed())
                reply(m)
                main.postDelayed({
                    uiReady = true
                    flushClick()
                }, 300)
            }
            "app:updateInfo" -> reply(Json.reply(true, "current" to updater.currentName()))
            "app:checkUpdate" -> updates.execute {
                val r = try {
                    val i = updater.check()
                    offered = i
                    Json.reply(true, "available" to (i != null), "version" to i?.versionName, "size" to i?.size?.toDouble(), "current" to updater.currentName())
                } catch (e: Exception) {
                    Json.reply(false, "message" to "Couldn't check for updates: ${e.message ?: "no connection"}")
                }
                main.post { reply(r) }
            }
            "app:installUpdate" -> {
                val info = offered
                if (info == null) {
                    reply(Json.reply(false, "message" to "Check for updates first."))
                } else if (!updater.mayInstall()) {
                    reply(Json.reply(false, "permission" to true, "message" to "Allow Arkta to install apps in the screen that opened, then tap Update again."))
                } else {
                    Updater.onResult = { ok, message ->
                        val m = Json.reply(ok, "message" to message)
                        emitGlobal("app:updateResult", m)
                    }
                    updates.execute {
                        val r = try {
                            val f = updater.download(info) { got, total ->
                                emitGlobal("app:updateProgress", Json.reply(true, "got" to got.toDouble(), "total" to total.toDouble()))
                            }
                            updater.install(f, info)
                            Json.reply(true)
                        } catch (e: Exception) {
                            Json.reply(false, "message" to (e.message ?: "The update couldn't be downloaded."))
                        }
                        main.post { reply(r) }
                    }
                }
            }
            "app:saveSettings" -> {
                reply(Json.reply(prefs.saveSettings(args)))
                main.post { activity?.applySplashTheme() }
            }
            "app:saveCollapsed" -> reply(Json.reply(prefs.saveCollapsed(args)))
            "app:saveAccount" -> reply(Json.reply(prefs.saveAccount(args)))
            "app:saveSbAccount" -> reply(Json.reply(prefs.saveSbAccount(args)))
            "app:notify" -> reply(Json.reply(notify(args)))
            "app:badge" -> reply(Json.reply(true))
            "app:copyText" -> reply(Json.reply(copyText(args)))
            "app:openUrl" -> reply(Json.reply(openUrl(args)))
            "app:pickAvatar" -> pick(Pick(Pick.Kind.AVATAR, args, reply))
            "app:pickSbFiles" -> pick(Pick(Pick.Kind.SB_FILES, args, reply))
            "app:dropSbFiles" -> {
                val ids = args.opt("ids") as? org.json.JSONArray
                if (ids != null) for (i in 0 until ids.length()) picked.remove(ids.optString(i))?.parentFile?.deleteRecursively()
                reply(Json.reply(true))
            }
            "app:sendSbFiles" -> reply(Json.reply(sendSbFiles(args)))
            "app:pickSbPicture" -> {
                val what = args.opt("what") as? String
                val guild = args.opt("guild_id") as? String
                val own = what == "avatar" || what == "banner"
                val server = what in setOf("guild_icon", "guild_banner", "emoji") && guild != null && DIGITS_20.matches(guild)
                if (own || server) pick(Pick(Pick.Kind.SB_PICTURE, args, reply)) else reply(Json.reply(false))
            }
            "app:pickXmppFile" -> {
                val to = args.opt("to") as? String
                if (to.isNullOrEmpty() || to.length > 3071 || BAD_TO.containsMatchIn(to) || (!to.contains('@') && !to.contains('.'))) {
                    reply(Json.reply(false))
                } else {
                    pick(Pick(Pick.Kind.XMPP_FILE, args, reply))
                }
            }
            // Add a plugin: the user picks its file; the backend reads and checks it.
            "app:pickPlugin" -> pick(Pick(Pick.Kind.PLUGIN, args, reply))
            // Mobile only.
            "app:backState" -> {
                canGoBack = args.opt("canGoBack") == true
                reply(Json.reply(true))
            }
            "app:insets" -> {
                val r = insetsMap()
                r.putBoolean("ok", true)
                reply(r)
            }
            "app:systemBars" -> {
                val color = args.opt("color") as? String
                val dark = args.opt("dark")
                if (color == null || !COLOR.matches(color) || dark !is Boolean) {
                    reply(Json.reply(false))
                } else {
                    val c = 0xFF000000.toInt() or color.substring(1).toInt(16)
                    systemBars = dark to c
                    main.post { activity?.applySystemBars() }
                    reply(Json.reply(true))
                }
            }
            else -> reply(Json.reply(false))
        }
    }

    // ---- calls: the microphone, where the sound goes, and staying alive (main thread) ----

    /** Which platform's call is on (a late "it ended" about the other one changes nothing). */
    @Volatile
    private var callOn: String? = null
    val inCall: Boolean get() = callOn != null

    private fun voiceCommand(type: String, args: JSONObject) {
        when (type) {
            "sb_voice_devices" -> audio.tell()
            "sb_voice_use", "x_call_use" -> audio.use(args.opt("output") as? String)
            "call_ring" -> {
                val tone = args.opt("tone")
                val who = clip(args.opt("name"), 120)
                val target = clip(args.opt("target"), 400)
                val platform = args.opt("platform") as? String
                ring(if (tone == "in" && who.isNotEmpty() && target.isNotEmpty() && (platform == SB || platform == XMPP)) Triple(platform!!, who, target) else null, tone == "in" && args.opt("quiet") != true)
                // The tone you hear while it rings there is made with the rest of the call's sound.
                backend.send(JSONObject().put("type", "call_ring").apply { if (tone == "out") put("tone", "out") }.toString())
            }
            "sb_voice_join", "x_call_start", "x_call_answer" -> {
                val on = if (type == "sb_voice_join") SB else XMPP
                audio.use(args.opt("output") as? String)
                // The phone's devices are chosen here, not in the backend.
                args.remove("input")
                args.remove("output")
                callOn = on
                withMicrophone(args) {
                    // Left again while Android was asking.
                    if (callOn != on) return@withMicrophone
                    audio.begin()
                    CallService.start(app)
                    if (!backend.send(args.toString())) endCall()
                }
            }
            "sb_voice_mute", "x_call_mute" -> withMicrophone(args) {
                if (!inCall) return@withMicrophone
                // Allowed just now: the notification's service has to say so.
                CallService.start(app)
                backend.send(args.toString())
            }
        }
    }

    /** Asks for the microphone if [args] want it on; without it, they go on muted and the UI says why. */
    private fun withMicrophone(args: JSONObject, go: () -> Unit) {
        if (args.opt("muted") == true || args.opt("deafened") == true || audio.mayRecord()) return go()
        val done = { ok: Boolean ->
            if (!ok) args.put("muted", true)
            go()
            if (!ok) toUI("{\"type\":\"${if (callOn == XMPP) "x_call_trouble" else "sb_voice_trouble"}\",\"what\":\"denied\"}")
        }
        activity?.askForMicrophone(done) ?: done(false)
    }

    fun leaveCall() {
        when (callOn) {
            SB -> backend.send("{\"type\":\"sb_voice_leave\"}")
            XMPP -> backend.send("{\"type\":\"x_call_end\"}")
        }
        main.post { endCall() }
    }

    fun declineCall() {
        main.post { ring(null, false) }
        toUI("{\"type\":\"call_action\",\"action\":\"decline\"}")
    }

    private fun ring(who: Triple<String, String, String>?, aloud: Boolean) {
        ringing = who
        if (aloud) ringer.start() else ringer.stop()
        if (who != null && !foreground) notifier.showCall(who.first, who.second, who.third) else notifier.hideCall()
    }

    /** [which]: only if it is that platform's call. */
    private fun endCall(which: String? = null) {
        if (which != null && callOn != which) return
        callOn = null
        audio.end()
        CallService.stop(app)
    }

    private fun parseOr(json: String, fallback: String): JavaOnlyMap = try {
        Json.toBridgeMap(JSONObject(json))
    } catch (_: Exception) {
        Json.toBridgeMap(JSONObject(fallback))
    }

    private fun clip(v: Any?, n: Int): String =
        if (v is String) CONTROL.replace(v, " ").take(n) else ""

    private fun notify(a: JSONObject): Boolean {
        val platform = when (a.opt("platform")) {
            "spacebar" -> "spacebar"
            "xmpp" -> "xmpp"
            else -> null
        }
        val title = clip(a.opt("title"), 120)
        val target = clip(a.opt("target"), 400)
        if (preview.isNotEmpty() || platform == null || title.isEmpty() || target.isEmpty() || foreground) return false
        return notifier.show(platform, title, clip(a.opt("body"), 300), target)
    }

    private fun copyText(a: JSONObject): Boolean {
        val text = a.opt("text") as? String ?: ""
        if (text.isEmpty() || text.length > 2000) return false
        return try {
            val cm = app.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("Arkta", text))
            true
        } catch (_: Exception) {
            false
        }
    }

    /** Open an attachment link in the browser: https only. */
    private fun openUrl(a: JSONObject): Boolean {
        val url = a.opt("url") as? String ?: ""
        if (url.isEmpty() || url.length > 2000) return false
        val ok = try {
            val u = URI(url)
            u.scheme.equals("https", ignoreCase = true) && !u.host.isNullOrEmpty()
        } catch (_: Exception) {
            false
        }
        if (!ok) return false
        return try {
            val i = Intent(Intent.ACTION_VIEW, Uri.parse(url))
                .addCategory(Intent.CATEGORY_BROWSABLE)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            app.startActivity(i)
            true
        } catch (_: Exception) {
            false
        }
    }

    // ---- file pickers -----------------------------------------------------------

    class Pick(val kind: Kind, val args: JSONObject, val callback: (JavaOnlyMap) -> Unit) {
        enum class Kind { AVATAR, SB_FILES, SB_PICTURE, XMPP_FILE, PLUGIN }

        val mimeTypes: Array<String>
            get() = if (kind == Kind.AVATAR || kind == Kind.SB_PICTURE) arrayOf("image/png", "image/jpeg", "image/gif", "image/webp") else arrayOf("*/*")
    }

    private fun pick(p: Pick) {
        main.post {
            val a = activity
            if (a == null || pendingPick != null) {
                p.callback(Json.reply(false))
                return@post
            }
            pendingPick = p
            if (!a.launchPicker(p.mimeTypes, p.kind == Pick.Kind.SB_FILES)) {
                pendingPick = null
                p.callback(Json.reply(false))
            }
        }
    }

    /** The picker's result (main thread). */
    fun onPicked(uri: Uri?) {
        val p = pendingPick ?: return
        pendingPick = null
        if (uri == null) {
            p.callback(Json.reply(false, "canceled" to true))
            return
        }
        io.execute { finishPick(p, uri) }
    }

    /** Several files (main thread). */
    fun onPickedMany(uris: List<Uri>) {
        val p = pendingPick ?: return
        pendingPick = null
        if (uris.isEmpty()) {
            p.callback(Json.reply(false, "canceled" to true))
            return
        }
        io.execute {
            val max = (p.args.optInt("max", 1)).coerceIn(1, 10)
            val list = com.lynx.react.bridge.JavaOnlyArray()
            var tooBig = 0
            for (uri in uris.take(max)) {
                when (val r = files.copyIn(uri, SB_FILE_LIMIT)) {
                    is OutgoingFiles.Result.TooBig -> tooBig++
                    is OutgoingFiles.Result.Failed -> {}
                    is OutgoingFiles.Result.Ok -> {
                        val id = java.util.UUID.randomUUID().toString()
                        picked[id] = r.file
                        val image = r.file.extension.lowercase() in PICTURES
                        val m = JavaOnlyMap()
                        m.putString("id", id)
                        m.putString("filename", r.file.name)
                        m.putDouble("size", r.size.toDouble())
                        m.putBoolean("image", image)
                        list.pushMap(m)
                        if (image) backend.send(JSONObject().put("type", "sb_file_preview").put("key", "f:$id").put("path", r.file.absolutePath).toString())
                    }
                }
            }
            val out = Json.reply(list.size > 0, "tooBig" to tooBig.toDouble(), "extra" to (uris.size - max).coerceAtLeast(0).toDouble())
            out.putArray("files", list)
            p.callback(out)
        }
    }

    /** Send picked files as one message (the UI names them by id). */
    private fun sendSbFiles(a: JSONObject): Boolean {
        val channel = a.opt("channel_id") as? String ?: return false
        val list = a.opt("files") as? org.json.JSONArray ?: return false
        if (!DIGITS_20.matches(channel) || list.length() !in 1..10) return false
        val out = org.json.JSONArray()
        val ids = ArrayList<String>()
        for (i in 0 until list.length()) {
            val f = list.optJSONObject(i) ?: return false
            val id = f.optString("id")
            val file = picked[id] ?: return false
            ids.add(id)
            out.put(JSONObject().put("path", file.absolutePath).put("spoiler", f.opt("spoiler") == true))
        }
        val cmd = JSONObject().put("type", "sb_send_files").put("channel_id", channel).put("files", out).put("body", ((a.opt("body") as? String) ?: "").take(4000))
        (a.opt("client_id") as? String)?.let { cmd.put("client_id", it) }
        (a.opt("reply_to") as? String)?.let { if (DIGITS_20.matches(it)) cmd.put("reply_to", it) }
        val ok = backend.send(cmd.toString())
        // The copies stay on disk while the backend uploads them; cleanOld removes them later.
        if (ok) ids.forEach { picked.remove(it) }
        return ok
    }

    private fun finishPick(p: Pick, uri: Uri) {
        val limit = when (p.kind) {
            Pick.Kind.AVATAR -> AVATAR_LIMIT
            Pick.Kind.SB_FILES, Pick.Kind.SB_PICTURE -> SB_FILE_LIMIT
            Pick.Kind.XMPP_FILE -> XMPP_FILE_LIMIT
            Pick.Kind.PLUGIN -> PLUGIN_LIMIT
        }
        // This copy too, once it is old, even if Arkta stays open for days.
        main.postDelayed({ io.execute { files.cleanOld() } }, OutgoingFiles.KEEP_MS + 60_000)
        val copied = when (val r = files.copyIn(uri, limit)) {
            is OutgoingFiles.Result.TooBig -> {
                p.callback(Json.reply(false, "tooBig" to true))
                return
            }
            is OutgoingFiles.Result.Failed -> {
                p.callback(Json.reply(false))
                return
            }
            is OutgoingFiles.Result.Ok -> r
        }
        val a = p.args
        fun str(k: String): String? = a.opt(k) as? String
        val cmd = JSONObject()
        when (p.kind) {
            Pick.Kind.AVATAR -> {
                cmd.put("type", "set_avatar").put("path", copied.file.absolutePath)
                p.callback(Json.reply(backend.send(cmd.toString())))
                return
            }
            // Answered by onPickedMany.
            Pick.Kind.SB_FILES -> return
            Pick.Kind.SB_PICTURE -> {
                val what = str("what")
                cmd.put("type", "sb_set_picture").put("what", what).put("path", copied.file.absolutePath)
                if (what != "avatar" && what != "banner") cmd.put("guild_id", str("guild_id"))
                if (what == "emoji") {
                    val name = copied.file.nameWithoutExtension.replace(Regex("[^A-Za-z0-9_]+"), "_").trim('_').take(32)
                    cmd.put("name", if (name.length >= 2) name else "emoji")
                }
            }
            Pick.Kind.PLUGIN -> cmd.put("type", "plugin_add").put("path", copied.file.absolutePath)
            Pick.Kind.XMPP_FILE -> {
                cmd.put("type", "send_file")
                    .put("to", str("to"))
                    .put("room", a.opt("room") == true)
                    .put("path", copied.file.absolutePath)
                    .put("body", (str("body") ?: "").take(4000))
                str("client_id")?.let { cmd.put("client_id", it) }
            }
        }
        val ok = backend.send(cmd.toString())
        p.callback(Json.reply(ok, "filename" to copied.file.name, "size" to copied.size.toDouble()))
    }
}
