package com.matchat.app.ui.screens

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material3.Badge
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.matchat.app.AppState
import com.matchat.app.data.model.MessageRow
import com.matchat.app.ui.components.Avatar
import com.matchat.app.ui.components.EmptyState
import com.matchat.app.ui.components.ErrorState
import com.matchat.app.ui.components.LoadingState
import com.matchat.app.ui.components.formatClock
import com.matchat.app.ui.components.parseIso
import kotlinx.coroutines.launch

/**
 * A conversation: messages newest-at-bottom (rendered inverted), tap-and-hold
 * for reply/react, and a composer that stays above the keyboard. The thread
 * refreshes from realtime frames; read state is marked when the screen opens.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun ChatScreen(
    state: AppState,
    chatId: String,
    onBack: (() -> Unit)?,
    modifier: Modifier = Modifier,
) {
    val allMessages by state.messages.collectAsStateWithLifecycle()
    val errors by state.messagesError.collectAsStateWithLifecycle()
    val chats by state.chats.collectAsStateWithLifecycle()
    val sessionState by state.session.collectAsStateWithLifecycle()
    val meId = (sessionState as? com.matchat.app.SessionState.SignedIn)?.me?.id
    val chat = chats.firstOrNull { it.id == chatId }
    val rows = allMessages[chatId]
    val error = errors[chatId]

    var composer by remember { mutableStateOf("") }
    var replyTo by remember { mutableStateOf<MessageRow?>(null) }
    var actionRow by remember { mutableStateOf<MessageRow?>(null) }
    val haptics = LocalHapticFeedback.current
    val listState = rememberLazyListState()

    LaunchedEffect(chatId) {
        state.setActiveChat(chatId)
        state.loadMessages(chatId)
        state.markRead(chatId)
    }
    val snackbarHost = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()

    Scaffold(
        modifier = modifier,
        snackbarHost = { SnackbarHost(snackbarHost) },
        topBar = {
            TopAppBar(
                navigationIcon = {
                    if (onBack != null) {
                        IconButton(onClick = onBack) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                        }
                    }
                },
                title = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Avatar(
                            url = chat?.image ?: chat?.peer?.image,
                            name = chat?.displayName() ?: "Chat",
                            size = 36,
                        )
                        Spacer(Modifier.width(10.dp))
                        Column {
                            Text(
                                chat?.displayName() ?: "Chat",
                                style = MaterialTheme.typography.titleMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            chat?.memberCount?.let {
                                if (chat.type != "direct") {
                                    Text(
                                        "$it members",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                },
            )
        },
        bottomBar = {
            Column(Modifier.imePadding()) {
                replyTo?.let { r ->
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            "Replying to ${r.senderName ?: "message"}",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.weight(1f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        TextButton(onClick = { replyTo = null }) { Text("Cancel") }
                    }
                }
                Surface(tonalElevation = 2.dp) {
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OutlinedTextField(
                            value = composer,
                            onValueChange = { composer = it },
                            placeholder = { Text("Message") },
                            modifier = Modifier.weight(1f),
                            maxLines = 5,
                            shape = RoundedCornerShape(22.dp),
                        )
                        Spacer(Modifier.width(8.dp))
                        IconButton(
                            onClick = {
                                val text = composer.trim()
                                if (text.isEmpty()) return@IconButton
                                composer = ""
                                val replying = replyTo
                                replyTo = null
                                state.sendMessage(chatId, text, replying?.id) { ok ->
                                    if (!ok) scope.launch {
                                        snackbarHost.showSnackbar("Message failed to send — check your connection.")
                                    }
                                }
                            },
                            enabled = composer.isNotBlank(),
                        ) {
                            Icon(
                                Icons.AutoMirrored.Filled.Send,
                                contentDescription = "Send",
                                tint = MaterialTheme.colorScheme.primary,
                            )
                        }
                    }
                }
            }
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding)) {
            when {
                rows == null && error == null -> LoadingState()
                rows == null -> ErrorState(error ?: "Couldn't load this conversation.", onRetry = { state.loadMessages(chatId) })
                rows.isEmpty() -> EmptyState(
                    title = "No messages yet",
                    subtitle = "Say hello — messages sent here arrive instantly on every device.",
                )
                else -> LazyColumn(
                    state = listState,
                    reverseLayout = true,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(vertical = 8.dp),
                ) {
                    items(rows.asReversed(), key = { it.id }) { msg ->
                        MessageBubble(
                            msg = msg,
                            isMine = msg.senderId == meId,
                            onLongPress = {
                                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                actionRow = msg
                            },
                        )
                    }
                }
            }
        }
    }

    actionRow?.let { row ->
        ModalBottomSheet(onDismissRequest = { actionRow = null }) {
            Column(Modifier.padding(bottom = 24.dp)) {
                Text(
                    row.content?.take(80) ?: "Message",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                SheetAction("Reply") { replyTo = row; actionRow = null }
                SheetAction("React with 👍") { state.react(row.id, "👍"); actionRow = null }
                SheetAction("React with ❤️") { state.react(row.id, "❤️"); actionRow = null }
                SheetAction("React with 😂") { state.react(row.id, "😂"); actionRow = null }
                SheetAction("Close") { actionRow = null }
            }
        }
    }
}

@Composable
private fun SheetAction(label: String, onClick: () -> Unit) {
    TextButton(onClick = onClick, modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
        Text(label, modifier = Modifier.fillMaxWidth(), style = MaterialTheme.typography.bodyLarge)
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun MessageBubble(msg: MessageRow, isMine: Boolean, onLongPress: () -> Unit) {
    val bubbleColor = if (isMine) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant
    val textColor = if (isMine) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface
    val shape = RoundedCornerShape(
        topStart = 18.dp, topEnd = 18.dp,
        bottomStart = if (isMine) 18.dp else 4.dp,
        bottomEnd = if (isMine) 4.dp else 18.dp,
    )
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 3.dp),
        horizontalArrangement = if (isMine) Arrangement.End else Arrangement.Start,
    ) {
        Column(horizontalAlignment = if (isMine) Alignment.End else Alignment.Start) {
            if (!isMine && msg.senderName != null && msg.parentMessageId == null) {
                Text(
                    msg.senderName ?: "",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(start = 10.dp, bottom = 2.dp),
                )
            }
            msg.replyTo?.let { r ->
                Text(
                    "↩ ${r.senderName ?: ""}: ${r.content?.take(60) ?: ""}",
                    style = MaterialTheme.typography.labelSmall,
                    color = textColor.copy(alpha = 0.75f),
                    modifier = Modifier
                        .clip(RoundedCornerShape(10.dp))
                        .background(bubbleColor.copy(alpha = 0.6f))
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(2.dp))
            }
            if (msg.isForwarded) {
                Text(
                    "Forwarded" + (msg.forwardedFromName?.let { " from $it" } ?: ""),
                    style = MaterialTheme.typography.labelSmall,
                    color = textColor.copy(alpha = 0.7f),
                    modifier = Modifier.padding(start = 10.dp, bottom = 2.dp),
                )
            }
            Box(
                Modifier
                    .widthIn(max = 300.dp)
                    .clip(shape)
                    .background(bubbleColor)
                    .combinedClickable(onClick = {}, onLongClick = onLongPress)
                    .padding(horizontal = 12.dp, vertical = 8.dp),
            ) {
                Column {
                    if (msg.deletedAt != null) {
                        Text("Message deleted", color = textColor.copy(alpha = 0.6f), style = MaterialTheme.typography.bodyMedium)
                    } else {
                        Text(msg.content ?: "", color = textColor, style = MaterialTheme.typography.bodyLarge)
                        msg.attachments.forEach { att ->
                            Spacer(Modifier.height(4.dp))
                            Text(
                                when {
                                    att.mime?.startsWith("image/") == true -> "📷 ${att.name ?: "Photo"}"
                                    att.mime?.startsWith("video/") == true -> "🎬 ${att.name ?: "Video"}"
                                    att.mime?.startsWith("audio/") == true -> "🎵 ${att.name ?: "Audio"}"
                                    else -> "📎 ${att.name ?: "File"}"
                                },
                                color = textColor.copy(alpha = 0.9f),
                                style = MaterialTheme.typography.bodyMedium,
                            )
                        }
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Spacer(Modifier.weight(1f))
                        if (msg.editedAt != null) {
                            Text("edited ", color = textColor.copy(alpha = 0.6f), style = MaterialTheme.typography.labelSmall)
                        }
                        Text(
                            parseIso(msg.createdAt)?.let { formatClock(it) } ?: "",
                            color = textColor.copy(alpha = 0.6f),
                            style = MaterialTheme.typography.labelSmall,
                        )
                    }
                }
            }
            if (msg.reactions.isNotEmpty()) {
                Row(Modifier.padding(start = 8.dp, top = 2.dp)) {
                    msg.reactions.take(4).forEach { r ->
                        Badge(
                            containerColor = MaterialTheme.colorScheme.surfaceVariant,
                            contentColor = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.padding(end = 4.dp),
                        ) { Text("${r.emoji}${if (r.count > 1) " ${r.count}" else ""}") }
                    }
                }
            }
        }
    }
}
