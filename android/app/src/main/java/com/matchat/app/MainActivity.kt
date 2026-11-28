package com.matchat.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.lifecycle.viewmodel.compose.viewModel
import com.matchat.app.ui.AppNav
import com.matchat.app.ui.theme.MatchatTheme

class MainActivity : ComponentActivity() {

    /** Deep link target handed to AppNav once the session is ready. */
    private var pendingChatId by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        pendingChatId = extractChatId(intent?.data)
        setContent {
            MatchatTheme {
                val state: AppState = viewModel()
                NotificationPermissionEffect()
                AppNav(state = state, pendingChatId = pendingChatId, onPendingConsumed = { pendingChatId = null })
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        pendingChatId = extractChatId(intent.data)
    }

    /**
     * Android 13+ notification permission, asked once, only while the app is
     * in use — never on a cold splash. Declined stays declined (the flag
     * records that we asked); the app works fully without notifications.
     */
    @Composable
    private fun NotificationPermissionEffect() {
        if (Build.VERSION.SDK_INT < 33) return
        val ctx = this
        val launcher = rememberLauncherForActivityResult(
            ActivityResultContracts.RequestPermission()
        ) { MatchatApp.instance.session.notifAsked = true }
        LaunchedEffect(Unit) {
            val store = MatchatApp.instance.session
            val granted = ContextCompat.checkSelfPermission(
                ctx, Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted && !store.notifAsked) {
                store.notifAsked = true
                launcher.launch(Manifest.permission.POST_NOTIFICATIONS)
            } else if (granted) {
                store.notifAsked = true
            }
        }
    }

    /**
     * matchat://chat/<id> and https://mat-chat-tau.vercel.app/… links land
     * here. Anything unrecognised opens the app normally — a bad link must
     * never strand a person on a blank screen.
     */
    private fun extractChatId(uri: Uri?): String? {
        if (uri == null) return null
        if (uri.scheme == "matchat") {
            return if (uri.host == "chat") uri.lastPathSegment else null
        }
        // https app links: /c/<id> or ?chat=<id>
        return uri.getQueryParameter("chat")
            ?: if (uri.pathSegments.firstOrNull() == "c") uri.pathSegments.getOrNull(1) else null
    }
}
