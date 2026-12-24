// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.Ringtone
import android.media.RingtoneManager
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator

/** Rings with the phone's own ringtone while someone calls; the phone's ringer mode decides. Main thread. */
class Ringer(private val app: Context) {
    private var tone: Ringtone? = null
    private var buzzing = false
    private val how = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()

    fun start() {
        if (tone != null || buzzing) return
        val mode = app.getSystemService(AudioManager::class.java).ringerMode
        if (mode == AudioManager.RINGER_MODE_NORMAL) {
            tone = try {
                RingtoneManager.getRingtone(app, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE))?.apply {
                    audioAttributes = how
                    if (Build.VERSION.SDK_INT >= 28) isLooping = true
                    play()
                }
            } catch (_: Exception) {
                null
            }
        }
        if (mode != AudioManager.RINGER_MODE_SILENT) {
            @Suppress("DEPRECATION")
            val v = app.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            if (v?.hasVibrator() == true) {
                @Suppress("DEPRECATION")
                v.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 900, 1100), 0), how)
                buzzing = true
            }
        }
    }

    fun stop() {
        tone?.stop()
        tone = null
        if (buzzing) {
            @Suppress("DEPRECATION")
            (app.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator)?.cancel()
            buzzing = false
        }
    }
}
