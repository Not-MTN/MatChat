package com.matchat.app.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.matchat.app.AppState
import com.matchat.app.data.api.ApiResult
import com.matchat.app.data.model.ProfileSummary
import com.matchat.app.ui.components.Avatar
import com.matchat.app.ui.components.ErrorState
import com.matchat.app.ui.components.LoadingState

/**
 * A person's profile: avatar, names, bio, and the two things you can do with
 * a person — message them or add them to contacts. Every state is real:
 * loading, loaded, failed-with-retry.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProfileScreen(
    state: AppState,
    userId: String,
    onBack: () -> Unit,
    onOpenChat: (String) -> Unit,
) {
    var profile by remember { mutableStateOf<ProfileSummary?>(null) }
    var failed by remember { mutableStateOf(false) }
    var added by remember { mutableStateOf(false) }

    LaunchedEffect(userId) {
        profile = null
        failed = false
        when (val r = state.api.userById(userId)) {
            is ApiResult.Ok -> profile = r.value
            is ApiResult.Fail -> failed = true
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                title = { Text("Profile") },
            )
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding)) {
            val p = profile
            when {
                failed -> ErrorState("Couldn't load this profile.", onRetry = {
                    failed = false
                    profile = null
                })
                p == null -> LoadingState()
                else -> Column(
                    Modifier.fillMaxSize().verticalScroll(rememberScrollState()),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Spacer(Modifier.height(24.dp))
                    Avatar(url = p.image, name = p.displayName ?: p.name ?: p.username, size = 96)
                    Spacer(Modifier.height(14.dp))
                    Text(p.displayName ?: p.name ?: p.username, style = MaterialTheme.typography.titleLarge)
                    Text("@${p.username}", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    p.status?.let {
                        Spacer(Modifier.height(6.dp))
                        Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary)
                    }
                    p.bio?.let {
                        Spacer(Modifier.height(14.dp))
                        Text(
                            it,
                            style = MaterialTheme.typography.bodyLarge,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 32.dp),
                        )
                    }
                    Spacer(Modifier.height(24.dp))
                    Button(
                        onClick = { state.openDm(p.id) { id -> onOpenChat(id) } },
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 32.dp),
                    ) { Text("Message") }
                    Spacer(Modifier.height(10.dp))
                    androidx.compose.material3.OutlinedButton(
                        onClick = {
                            state.addContact(p.id) { added = true }
                        },
                        enabled = !added,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 32.dp),
                    ) { Text(if (added) "Added to contacts" else "Add to contacts") }
                    Spacer(Modifier.height(32.dp))
                }
            }
        }
    }
}
