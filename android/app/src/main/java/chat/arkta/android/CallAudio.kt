// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.net.LocalServerSocket
import android.net.LocalSocket
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.DataInputStream
import java.util.UUID
import kotlin.concurrent.thread

/**
 * The microphone and speakers for calls. Only an app may use them on Android, so the
 * backend (which does everything else in a call) borrows them over a local socket: it
 * connects once for each, says `m` or `s`, and gets or gives 10 ms blocks of sound.
 * Closing the connection closes the device. Nothing is recorded or kept here.
 */
class CallAudio(private val app: Context, private val noiseOff: () -> Boolean, private val onDevices: (String) -> Unit) {
    companion object {
        private const val RATE = 48_000
        /** 10 ms of 16 bit mono. */
        private const val BLOCK = 960
        private const val SPEAKER = "speaker"
        private const val EARPIECE = "earpiece"
        private const val WIRED = "wired"
        private const val BLUETOOTH = "bluetooth"
        private val NAMES = linkedMapOf(SPEAKER to "Loudspeaker", EARPIECE to "Earpiece", WIRED to "Headphones", BLUETOOTH to "Bluetooth")
    }

    /** Where the backend finds us; new each time the app starts. */
    val name = "arkta-audio-" + UUID.randomUUID()

    private val am = app.getSystemService(AudioManager::class.java)
    private val main = Handler(Looper.getMainLooper())

    fun start() {
        val server = try {
            LocalServerSocket(name)
        } catch (_: Exception) {
            return
        }
        thread(name = "call-audio", isDaemon = true) {
            while (true) {
                val s = try {
                    server.accept()
                } catch (_: Exception) {
                    break
                }
                thread(name = "call-audio-io", isDaemon = true) { serve(s) }
            }
        }
    }

    fun mayRecord(): Boolean =
        ContextCompat.checkSelfPermission(app, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun serve(s: LocalSocket) {
        try {
            // Any app can reach a socket by name; only our own process may listen or speak.
            if (s.peerCredentials.uid != Process.myUid()) return
            s.soTimeout = 2000
            val what = s.inputStream.read()
            s.soTimeout = 0
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            when (what) {
                'm'.code -> record(s)
                's'.code -> play(s)
            }
        } catch (_: Exception) {
            // The call ended, or the device went away: the backend opens it again if it wants to.
        } finally {
            try {
                s.close()
            } catch (_: Exception) {
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun record(s: LocalSocket) {
        if (!mayRecord()) return
        val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val rec = AudioRecord(
            MediaRecorder.AudioSource.VOICE_COMMUNICATION,
            RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(min * 2, BLOCK * 8),
        )
        var echo: AcousticEchoCanceler? = null
        var noise: NoiseSuppressor? = null
        try {
            if (rec.state != AudioRecord.STATE_INITIALIZED) return
            if (AcousticEchoCanceler.isAvailable()) echo = AcousticEchoCanceler.create(rec.audioSessionId)?.apply { enabled = true }
            if (NoiseSuppressor.isAvailable()) noise = NoiseSuppressor.create(rec.audioSessionId)?.apply { enabled = !noiseOff() }
            rec.startRecording()
            if (rec.recordingState != AudioRecord.RECORDSTATE_RECORDING) return
            val out = s.outputStream
            // 1: the phone removes the echo itself, so the backend needn't.
            out.write(if (echo?.enabled == true) 1 else 0)
            val b = ByteArray(BLOCK)
            while (true) {
                var got = 0
                while (got < BLOCK) {
                    val n = rec.read(b, got, BLOCK - got)
                    if (n <= 0) return
                    got += n
                }
                out.write(b)
            }
        } finally {
            echo?.release()
            noise?.release()
            rec.release()
        }
    }

    private fun play(s: LocalSocket) {
        val min = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val track = AudioTrack.Builder()
            .setAudioAttributes(attributes())
            .setAudioFormat(AudioFormat.Builder().setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
            .setBufferSizeInBytes(maxOf(min, BLOCK * 4))
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
            .build()
        try {
            if (track.state != AudioTrack.STATE_INITIALIZED) return
            track.play()
            val out = s.outputStream
            val from = DataInputStream(s.inputStream)
            out.write(0)
            val b = ByteArray(BLOCK)
            while (true) {
                out.write(0)
                from.readFully(b)
                if (track.write(b, 0, BLOCK) != BLOCK) return
            }
        } finally {
            track.release()
        }
    }

    private fun attributes() = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    // ---- where the sound goes (main thread) ------------------------------------

    private var active = false
    private var wanted: String? = null
    private var focus: AudioFocusRequest? = null

    private val devices = object : AudioDeviceCallback() {
        // Headphones came or went.
        override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) = changed()
        override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) = changed()
        private fun changed() {
            route()
            tell()
        }
    }

    /** A call starts: other sound pauses, and the volume keys are the call's. */
    fun begin() {
        if (active) return
        active = true
        am.mode = AudioManager.MODE_IN_COMMUNICATION
        focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(attributes()).setOnAudioFocusChangeListener { }.build().also { am.requestAudioFocus(it) }
        // Calls back at once with what is there now.
        am.registerAudioDeviceCallback(devices, main)
    }

    fun end() {
        if (!active) return
        active = false
        am.unregisterAudioDeviceCallback(devices)
        if (Build.VERSION.SDK_INT >= 31) {
            am.clearCommunicationDevice()
        } else {
            @Suppress("DEPRECATION")
            am.stopBluetoothSco()
            @Suppress("DEPRECATION")
            am.isSpeakerphoneOn = false
        }
        focus?.let { am.abandonAudioFocusRequest(it) }
        focus = null
        am.mode = AudioManager.MODE_NORMAL
    }

    fun use(output: String?) {
        wanted = output?.takeIf { it in NAMES }
        if (active) route()
    }

    private fun kind(type: Int): String? = when (type) {
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> SPEAKER
        AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> EARPIECE
        AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET -> WIRED
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> BLUETOOTH
        // TYPE_BLE_HEADSET and TYPE_HEARING_AID
        26, 23 -> BLUETOOTH
        else -> null
    }

    private fun there(): List<AudioDeviceInfo> =
        if (Build.VERSION.SDK_INT >= 31) am.availableCommunicationDevices else am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).toList()

    private fun route() {
        val all = there()
        val kinds = all.mapNotNull { kind(it.type) }
        // Left to itself, a call would play in the earpiece; people hold a chat app in front of them.
        val to = wanted?.takeIf { it in kinds } ?: listOf(BLUETOOTH, WIRED, SPEAKER, EARPIECE).firstOrNull { it in kinds } ?: return
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                all.firstOrNull { kind(it.type) == to }?.let { am.setCommunicationDevice(it) }
            } else {
                @Suppress("DEPRECATION")
                if (to == BLUETOOTH) am.startBluetoothSco() else am.stopBluetoothSco()
                @Suppress("DEPRECATION")
                am.isSpeakerphoneOn = to == SPEAKER
            }
        } catch (_: Exception) {
            // It went away meanwhile; the next change routes again.
        }
    }

    /** Tells the UI where sound can go. */
    fun tell() {
        val kinds = there().mapNotNull { kind(it.type) }.toSet()
        val out = JSONArray()
        for ((id, label) in NAMES) if (id in kinds) out.put(JSONObject().put("id", id).put("name", label))
        onDevices(JSONObject().put("type", "sb_voice_devices").put("inputs", JSONArray()).put("outputs", out).toString())
    }
}
