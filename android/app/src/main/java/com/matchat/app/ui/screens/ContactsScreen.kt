package com.matchat.app.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.matchat.app.AppState
import com.matchat.app.ui.components.Avatar
import com.matchat.app.ui.components.EmptyState

/** Saved people: tap opens their profile, the action opens (or creates) the DM. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ContactsScreen(
    state: AppState,
    onOpenUser: (String) -> Unit,
    onOpenChat: (String) -> Unit,
) {
    val contacts by state.contacts.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { state.loadContacts() }

    Scaffold(
        topBar = { TopAppBar(title = { Text("Contacts") }) },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            if (contacts.isEmpty()) {
                EmptyState(
                    title = "No contacts yet",
                    subtitle = "Find people with Search and add them — they'll appear here for quick access.",
                )
            } else {
                LazyColumn(contentPadding = PaddingValues(vertical = 4.dp)) {
                    items(contacts, key = { it.userId }) { c ->
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .clickable { onOpenUser(c.userId) }
                                .padding(horizontal = 16.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Avatar(url = c.image, name = c.displayName ?: c.name ?: c.username ?: "?", size = 44)
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(
                                    c.displayName ?: c.name ?: c.username ?: "Unknown",
                                    style = MaterialTheme.typography.titleMedium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                c.username?.let {
                                    Text("@$it", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                            }
                            TextButton(onClick = {
                                val chatId = c.chatId
                                if (chatId != null) onOpenChat(chatId)
                                else state.openDm(c.userId) { id -> onOpenChat(id) }
                            }) { Text("Message") }
                        }
                        HorizontalDivider(
                            Modifier.padding(start = 72.dp),
                            thickness = 0.5.dp,
                            color = MaterialTheme.colorScheme.outline.copy(alpha = 0.35f),
                        )
                    }
                }
            }
        }
    }
}
