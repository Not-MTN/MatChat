package com.matchat.app

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.matchat.app.data.session.SessionStore

class MatchatApp : Application() {
    lateinit var session: SessionStore
        private set

    override fun onCreate() {
        super.onCreate()
        instance = this
        session = SessionStore(this)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val mgr = getSystemService(NotificationManager::class.java)
            mgr.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_UPDATES,
                    getString(R.string.update_channel),
                    NotificationManager.IMPORTANCE_DEFAULT
                )
            )
            mgr.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_MESSAGES,
                    getString(R.string.messages_channel),
                    NotificationManager.IMPORTANCE_DEFAULT
                )
            )
        }
    }

    /**
     * Local notification for a message in a chat the person is not looking
     * at. Driven by the event stream (see AppState) — no Play services, no
     * background service: when the app is running, frames arrive over SSE.
     * The tap opens the conversation through the same deep-link routing as
     * an external link.
     */
    fun notifyNewMessage(chatId: String, title: String, sender: String?, preview: String?) {
        if (Build.VERSION.SDK_INT >= 33 &&
            androidx.core.content.ContextCompat.checkSelfPermission(
                this, android.Manifest.permission.POST_NOTIFICATIONS
            ) != android.content.pm.PackageManager.PERMISSION_GRANTED
        ) return
        if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) return
        val intent = Intent(this, MainActivity::class.java).apply {
            data = Uri.parse("matchat://chat/$chatId")
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val immut = if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0
        val pi = PendingIntent.getActivity(
            this, chatId.hashCode(), intent,
            PendingIntent.FLAG_UPDATE_CURRENT or immut
        )
        val body = listOfNotNull(sender, preview?.trim()?.take(120)?.ifBlank { null })
            .joinToString(": ").ifBlank { "New message" }
        val notification = NotificationCompat.Builder(this, CHANNEL_MESSAGES)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
        try {
            NotificationManagerCompat.from(this).notify(chatId.hashCode(), notification)
        } catch (_: SecurityException) {
            // POST_NOTIFICATIONS revoked mid-session — silently skip.
        }
    }

    companion object {
        const val CHANNEL_UPDATES = "updates"
        const val CHANNEL_MESSAGES = "messages"
        lateinit var instance: MatchatApp
            private set
    }
}
