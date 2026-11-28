package com.matchat.app.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.matchat.app.AppState
import com.matchat.app.SessionState
import com.matchat.app.data.updater.Updater
import com.matchat.app.ui.components.Avatar

/**
 * Settings: profile summary, the in-app updater, session controls. The update
 * panel is the release-management surface — check, download with progress,
 * install handoff — and it states exactly what the platform will do next.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(state: AppState, onOpenProfile: (String) -> Unit) {
    val session by state.session.collectAsStateWithLifecycle()
    val me = (session as? SessionState.SignedIn)?.me
    val updateState by state.updater.state.collectAsState()

    LaunchedEffect(Unit) { state.updater.check(state.versionCode) }

    Scaffold(
        topBar = { TopAppBar(title = { Text("Settings") }) },
    ) { padding ->
        Column(
            Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState()),
        ) {
            // Profile card
            me?.let {
                Row(
                    Modifier.fillMaxWidth().padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Avatar(url = it.image, name = it.displayName ?: it.name ?: it.username, size = 56)
                    Spacer(Modifier.width(14.dp))
                    Column {
                        Text(it.displayName ?: it.name ?: it.username, style = MaterialTheme.typography.titleLarge)
                        Text("@${it.username}", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                TextButton(onClick = { onOpenProfile(it.id) }, Modifier.padding(horizontal = 12.dp)) {
                    Text("View my profile")
                }
                HorizontalDivider()
            }

            Section("Updates")
            when (val u = updateState) {
                is Updater.State.Available -> {
                    Text(
                        "MatChat ${u.manifest.versionName} is available.",
                        style = MaterialTheme.typography.bodyLarge,
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                    if (u.manifest.notes.isNotBlank()) {
                        Text(
                            u.manifest.notes,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                        )
                    }
                    Row(Modifier.padding(16.dp)) {
                        Button(onClick = { state.downloadUpdate(u.manifest) }) { Text("Update now") }
                        if (!u.manifest.mandatory) {
                            Spacer(Modifier.width(12.dp))
                            OutlinedButton(onClick = { /* stays checked on next launch */ }) { Text("Later") }
                        }
                    }
                    if (u.manifest.mandatory) {
                        Text(
                            "This update is required to keep using MatChat.",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.error,
                            modifier = Modifier.padding(horizontal = 16.dp),
                        )
                    }
                }
                is Updater.State.Downloading -> {
                    Text(
                        "Downloading… ${if (u.progress >= 0) "${u.progress}%" else ""}",
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                    LinearProgressIndicator(
                        progress = { if (u.progress >= 0) u.progress / 100f else 0f },
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                    )
                }
                is Updater.State.ReadyToInstall -> {
                    Text(
                        "Downloaded and verified. Android will ask you to confirm the install.",
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                    Button(
                        onClick = { state.updater.install(u.file) },
                        modifier = Modifier.padding(16.dp),
                    ) { Text("Install update") }
                }
                is Updater.State.Failed -> {
                    Text(
                        "Update check failed: ${u.reason}",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                    OutlinedButton(
                        onClick = { state.checkForUpdates { } },
                        modifier = Modifier.padding(horizontal = 16.dp),
                    ) { Text("Try again") }
                }
                Updater.State.Idle -> {
                    Text(
                        "You're on the latest version.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                    OutlinedButton(
                        onClick = { state.checkForUpdates { } },
                        modifier = Modifier.padding(horizontal = 16.dp),
                    ) { Text("Check for updates") }
                }
            }

            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            Section("Session")
            Text(
                if (state.storageUnsafe()) "Cookies are stored with device encryption on this Android version."
                else "This Android version stores session cookies in app-private storage (encrypted where the platform allows).",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )
            OutlinedButton(
                onClick = { state.signOut { } },
                modifier = Modifier.padding(16.dp),
            ) { Text("Sign out") }

            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            Section("About")
            Text(
                "MatChat for Android ${appVersionName()} (${state.versionCode})",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )
            Spacer(Modifier.height(32.dp))
        }
    }
}

@Composable
private fun Section(title: String) {
    Text(
        title,
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
    )
}

private fun appVersionName(): String = com.matchat.app.BuildConfig.VERSION_NAME
