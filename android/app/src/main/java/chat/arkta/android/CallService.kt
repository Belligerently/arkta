// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/**
 * Keeps a call going while Arkta isn't in front, with the notification Android requires:
 * without it the microphone goes silent as soon as you leave the app.
 */
class CallService : Service() {
    companion object {
        private const val CHANNEL = "calls"
        private const val ID = 0x0ca11
        private const val LEAVE = "chat.arkta.android.LEAVE_CALL"
        private const val DECLINE = "chat.arkta.android.DECLINE_CALL"

        /** The "Decline" button of a call that rings. */
        fun declines(c: Context): PendingIntent =
            PendingIntent.getService(c, 2, Intent(c, CallService::class.java).setAction(DECLINE), PendingIntent.FLAG_IMMUTABLE)

        /** Only while the app is in front (a tap started or changed the call). */
        fun start(c: Context) {
            try {
                c.startService(Intent(c, CallService::class.java))
            } catch (_: Exception) {
                // The call still works while the app is open.
            }
        }

        fun stop(c: Context) {
            c.stopService(Intent(c, CallService::class.java))
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == DECLINE) {
            ArktaApp.host.declineCall()
            if (!ArktaApp.host.inCall) stopSelf()
            return START_NOT_STICKY
        }
        if (intent?.action == LEAVE || !ArktaApp.host.inCall) {
            ArktaApp.host.leaveCall()
            stopSelf()
            return START_NOT_STICKY
        }
        getSystemService(NotificationManager::class.java)?.createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.channel_calls), NotificationManager.IMPORTANCE_LOW)
        )
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val leave = PendingIntent.getService(this, 1, Intent(this, CallService::class.java).setAction(LEAVE), PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_arkta)
            .setContentTitle(getString(R.string.call_title))
            .setContentText(getString(R.string.call_text))
            .setContentIntent(open)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(0, getString(R.string.call_leave), leave)
            .build()
        // Listening needs no microphone, and Android refuses that type without the permission.
        val type = when {
            Build.VERSION.SDK_INT >= 30 && ArktaApp.host.audio.mayRecord() -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            Build.VERSION.SDK_INT >= 29 -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            else -> 0
        }
        try {
            ServiceCompat.startForeground(this, ID, n, type)
        } catch (_: Exception) {
            stopSelf()
        }
        return START_NOT_STICKY
    }

    /** Swiped away from the recent apps: that ends the call too. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        ArktaApp.host.leaveCall()
        stopSelf()
    }
}
