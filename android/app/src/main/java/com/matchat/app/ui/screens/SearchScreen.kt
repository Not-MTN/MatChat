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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.matchat.app.AppState
import com.matchat.app.data.api.ApiResult
import com.matchat.app.data.model.ContactSummary
import com.matchat.app.ui.components.Avatar
import com.matchat.app.ui.components.EmptyState

/**
 * People search: matches MatChat users by name/username through the same
 * endpoint the web app uses. Results open a profile; a tap on Message opens
 * (or creates) the direct chat.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SearchScreen(
    state: AppState,
    onBack: () -> Unit,
    onOpenChat: (String) -> Unit,
    onOpenUser: (String) -> Unit,
) {
    var query by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<List<ContactSummary>>(emptyList()) }
    var searched by remember { mutableStateOf(false) }

    LaunchedEffect(query) {
        if (query.trim().length < 2) {
            results = emptyList()
            searched = false
            return@LaunchedEffect
        }
        kotlinx.coroutines.delay(300)
        when (val r = state.api.usersSearch(query.trim())) {
            is ApiResult.Ok -> {
                results = r.value
                searched = true
            }
            is ApiResult.Fail -> {
                results = emptyList()
                searched = true
            }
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
                title = { Text("Search") },
            )
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                placeholder = { Text("Search people by name or @username") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().padding(12.dp),
            )
            when {
                query.trim().length < 2 -> EmptyState(
                    title = "Find people",
                    subtitle = "Type at least two letters to search MatChat.",
                )
                results.isEmpty() && searched -> EmptyState(
                    title = "No matches",
                    subtitle = "Nobody matched “$query”. Check the spelling or try an @username.",
                )
                else -> LazyColumn(contentPadding = PaddingValues(vertical = 4.dp)) {
                    items(results, key = { it.userId }) { u ->
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .clickable { onOpenUser(u.userId) }
                                .padding(horizontal = 16.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Avatar(url = u.image, name = u.displayName ?: u.name ?: u.username ?: "?", size = 44)
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(
                                    u.displayName ?: u.name ?: u.username ?: "Unknown",
                                    style = MaterialTheme.typography.titleMedium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                u.username?.let {
                                    Text("@$it", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                            }
                            Text(
                                "Message",
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.primary,
                                modifier = Modifier
                                    .clickable {
                                        val chatId = u.chatId
                                        if (chatId != null) onOpenChat(chatId)
                                        else state.openDm(u.userId) { id -> onOpenChat(id) }
                                    }
                                    .padding(8.dp),
                            )
                        }
                    }
                }
            }
        }
    }
}
