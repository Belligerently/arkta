// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The Arkta contributors

package chat.arkta.android

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import java.security.SecureRandom

/**
 * Message notifications (only while the activity isn't in front, like the
 * desktop host). A tap opens the activity; the intent carries only a random
 * token, looked up here, so other apps can't forge a "notification click".
 */
class Notifier(private val context: Context) {
    companion object {
        const val CHANNEL = "messages"
        const val EXTRA_TOKEN = "chat.arkta.android.NOTIFICATION_TOKEN"
        /** Someone calls. Silent: the ringtone is ours (Ringer), so it stops when they do. */
        const val CALLS_IN = "incoming_calls"
        const val CALL_ID = 0x0ca12
        const val UPDATES = "updates"
        const val UPDATED_ID = 0x0ca13
        /** In place of a platform: the "Answer" button. */
        const val ANSWER = "answer"
        const val ACTION_OPEN = "chat.arkta.android.OPEN_NOTIFICATION"
        private const val MAX_PENDING = 50
    }

    private val random = SecureRandom()
    private val targets = object : LinkedHashMap<String, Pair<String, String>>() {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Pair<String, String>>?) = size > MAX_PENDING
    }

    fun ensureChannel() {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        if (nm.getNotificationChannel(CHANNEL) != null) return
        val ch = NotificationChannel(CHANNEL, context.getString(R.string.channel_messages), NotificationManager.IMPORTANCE_DEFAULT)
        ch.description = context.getString(R.string.channel_messages_desc)
        nm.createNotificationChannel(ch)
    }

    fun permitted(): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    /** Opens Arkta at a conversation; only our own notifications know the token. */
    private fun opens(platform: String, target: String): PendingIntent {
        val bytes = ByteArray(12)
        random.nextBytes(bytes)
        val token = bytes.joinToString("") { "%02x".format(it) }
        synchronized(targets) { targets[token] = platform to target }
        val intent = Intent(context, MainActivity::class.java)
            .setAction(ACTION_OPEN)
            .putExtra(EXTRA_TOKEN, token)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(
            context,
            token.hashCode(),
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    /** Someone calls while another app is in front. */
    fun showCall(platform: String, name: String, target: String) {
        if (!permitted()) return
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        val ch = NotificationChannel(CALLS_IN, context.getString(R.string.channel_calls_in), NotificationManager.IMPORTANCE_HIGH)
        ch.setSound(null, null)
        nm.createNotificationChannel(ch)
        val n = NotificationCompat.Builder(context, CALLS_IN)
            .setSmallIcon(R.drawable.ic_stat_arkta)
            .setContentTitle(name)
            .setContentText(context.getString(R.string.call_in))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOngoing(true)
            // In case we are gone before it is.
            .setTimeoutAfter(90_000)
            .setContentIntent(opens(platform, target))
            .addAction(0, context.getString(R.string.call_decline), CallService.declines(context))
            .addAction(0, context.getString(R.string.call_answer), opens(ANSWER, target))
            .build()
        try {
            NotificationManagerCompat.from(context).notify(CALL_ID, n)
        } catch (_: SecurityException) {
        }
    }

    /** After an update from Settings, which closed Arkta. */
    fun showUpdated(version: String) {
        if (!permitted()) return
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(NotificationChannel(UPDATES, context.getString(R.string.channel_updates), NotificationManager.IMPORTANCE_DEFAULT))
        val open = Intent(context, MainActivity::class.java).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val n = NotificationCompat.Builder(context, UPDATES)
            .setSmallIcon(R.drawable.ic_stat_arkta)
            .setContentTitle(context.getString(R.string.updated_title))
            .setContentText(context.getString(R.string.updated_text, version))
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(context, UPDATED_ID, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .build()
        try {
            NotificationManagerCompat.from(context).notify(UPDATED_ID, n)
        } catch (_: SecurityException) {
        }
    }

    fun hideCall() = NotificationManagerCompat.from(context).cancel(CALL_ID)

    fun show(platform: String, title: String, body: String, target: String): Boolean {
        if (!permitted()) return false
        val pi = opens(platform, target)
        val b = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_arkta)
            .setContentTitle(title)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            // Hide the text on a secure lock screen.
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        if (body.isNotEmpty()) {
            b.setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body))
        }
        return try {
            // One notification per conversation: a newer message replaces it.
            NotificationManagerCompat.from(context).notify((platform + "\u0000" + target).hashCode(), b.build())
            true
        } catch (_: SecurityException) {
            false
        }
    }

    fun take(token: String): Pair<String, String>? = synchronized(targets) { targets.remove(token) }
}
