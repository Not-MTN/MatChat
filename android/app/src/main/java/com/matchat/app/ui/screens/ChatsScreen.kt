package com.matchat.app.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Badge
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.matchat.app.AppState
import com.matchat.app.data.model.ChatSummary
import com.matchat.app.ui.components.Avatar
import com.matchat.app.ui.components.EmptyState
import com.matchat.app.ui.components.ErrorState
import com.matchat.app.ui.components.formatClock
import com.matchat.app.ui.components.parseIso

/**
 * The chat list — the app's home. Telegram-style rows: avatar, name, last
 * line, time and unread pill; pinned rows float to the top. The list refreshes
 * on every realtime frame (the SSE stream says "something changed", the list
 * refetches through the authorized endpoint).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatsScreen(
    state: AppState,
    onOpenChat: (String) -> Unit,
    onOpenSearch: () -> Unit,
    selectedChatId: String? = null,
    modifier: Modifier = Modifier,
) {
    val chats by state.chats.collectAsStateWithLifecycle()
    val error by state.chatsError.collectAsStateWithLifecycle()

    LaunchedEffect(Unit) { state.loadChats() }

    Scaffold(
        modifier = modifier,
        topBar = {
            TopAppBar(
                title = { Text("MatChat", fontWeight = FontWeight.Bold) },
                actions = {
                    IconButton(onClick = onOpenSearch) {
                        Icon(Icons.Filled.Search, contentDescription = "Search")
                    }
                },
            )
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding)) {
            when {
                chats.isEmpty() && error != null -> ErrorState(error!!, onRetry = { state.loadChats() })
                chats.isEmpty() -> EmptyState(
                    title = "No conversations yet",
                    subtitle = "Add people from Contacts and say hello — your chats will appear here.",
                )
                else -> LazyColumn(
                    contentPadding = PaddingValues(vertical = 4.dp),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    val sorted = chats.sortedWith(
                        compareByDescending<ChatSummary> { it.isPinned == true }
                            .thenByDescending { it.lastMessageAt ?: it.createdAt }
                    )
                    items(sorted, key = { it.id }) { chat ->
                        ChatRow(
                            chat = chat,
                            selected = chat.id == selectedChatId,
                            onClick = {
                                state.setActiveChat(chat.id)
                                if (chat.unreadCount > 0) state.markRead(chat.id)
                                onOpenChat(chat.id)
                            },
                        )
                        HorizontalDivider(
                            Modifier.padding(start = 76.dp),
                            thickness = 0.5.dp,
                            color = MaterialTheme.colorScheme.outline.copy(alpha = 0.35f),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ChatRow(chat: ChatSummary, selected: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Avatar(url = chat.image ?: chat.peer?.image, name = chat.displayName(), size = 52)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    chat.displayName(),
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (chat.isMuted == true) {
                    Text("🔇", style = MaterialTheme.typography.labelSmall)
                }
                Spacer(Modifier.width(6.dp))
                Text(
                    parseIso(chat.lastMessageAt)?.let { formatClock(it) } ?: "",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    preview(chat),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (chat.unreadCount > 0) {
                    Spacer(Modifier.width(6.dp))
                    Badge { Text(if (chat.unreadCount > 99) "99+" else chat.unreadCount.toString()) }
                }
            }
        }
    }
}

private fun preview(chat: ChatSummary): String {
    val last = chat.lastMessage ?: return "No messages yet"
    val body = when (last.type) {
        "photo" -> "📷 Photo"
        "video" -> "🎬 Video"
        "voice" -> "🎤 Voice message"
        "audio" -> "🎵 Audio"
        "document" -> "📎 File"
        "video_message" -> "🎬 Video message"
        else -> last.content ?: ""
    }
    val sender = if (chat.type == "direct") "" else "${last.senderName ?: "Someone"}: "
    return sender + body
}
