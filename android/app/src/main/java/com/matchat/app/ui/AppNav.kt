package com.matchat.app.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Forum
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.matchat.app.AppState
import com.matchat.app.SessionState
import com.matchat.app.ui.screens.ChatScreen
import com.matchat.app.ui.screens.ContactsScreen
import com.matchat.app.ui.screens.ChatsScreen
import com.matchat.app.ui.screens.LoginScreen
import com.matchat.app.ui.screens.ProfileScreen
import com.matchat.app.ui.screens.SearchScreen
import com.matchat.app.ui.screens.SettingsScreen
import com.matchat.app.ui.screens.TwoStepScreen

private enum class Tab(val label: String, val icon: ImageVector, val iconOutline: ImageVector) {
    Chats("Chats", Icons.Filled.Forum, Icons.Outlined.Forum),
    Contacts("Contacts", Icons.Filled.Person, Icons.Outlined.Person),
    Settings("Settings", Icons.Filled.Settings, Icons.Outlined.Settings),
}

/**
 * The app shell.
 *
 * Signed out → login. Locked → two-step. Signed in → a three-tab root
 * (Chats / Contacts / Settings) with conversations and profiles pushed on
 * top. On screens ≥ 840dp (tablets, landscape, foldables unfolded) the Chats
 * tab becomes a list+thread two-pane instead of pushing a new screen.
 */
@Composable
fun AppNav(state: AppState, pendingChatId: String?, onPendingConsumed: () -> Unit) {
    val session by state.session.collectAsStateWithLifecycle()
    var tab by rememberSaveable { mutableStateOf(Tab.Chats) }
    var openChatId by rememberSaveable { mutableStateOf<String?>(null) }
    var openUserId by rememberSaveable { mutableStateOf<String?>(null) }
    var searchOpen by rememberSaveable { mutableStateOf(false) }

    // Deep links wait for a live session, then open the thread.
    LaunchedEffect(pendingChatId, session) {
        if (pendingChatId != null && session is SessionState.SignedIn) {
            openChatId = pendingChatId
            onPendingConsumed()
        }
    }

    when (session) {
        is SessionState.Checking -> Box(Modifier.fillMaxSize()) { /* brand splash */ }
        is SessionState.SignedOut -> LoginScreen(state)
        is SessionState.NeedsTwoStep -> TwoStepScreen(state)
        is SessionState.SignedIn -> {
            val wide = LocalConfiguration.current.screenWidthDp >= 840
            val chatId = openChatId
            val userId = openUserId

            when {
                searchOpen -> SearchScreen(
                    state = state,
                    onBack = { searchOpen = false },
                    onOpenChat = { id -> searchOpen = false; openChatId = id },
                    onOpenUser = { id -> searchOpen = false; openUserId = id },
                )
                userId != null -> ProfileScreen(
                    state = state,
                    userId = userId,
                    onBack = { openUserId = null },
                    onOpenChat = { id -> openUserId = null; openChatId = id },
                )
                chatId != null && !wide -> ChatScreen(
                    state = state,
                    chatId = chatId,
                    onBack = { openChatId = null },
                )
                else -> Scaffold(
                    bottomBar = {
                        NavigationBar {
                            Tab.entries.forEach { t ->
                                val selected = tab == t
                                NavigationBarItem(
                                    selected = selected,
                                    onClick = {
                                        tab = t
                                        if (t != Tab.Chats) openChatId = null
                                    },
                                    icon = {
                                        Icon(if (selected) t.icon else t.iconOutline, contentDescription = t.label)
                                    },
                                    label = { Text(t.label) },
                                )
                            }
                        }
                    },
                ) { padding ->
                    Row(Modifier.fillMaxSize().padding(padding)) {
                        when (tab) {
                            Tab.Contacts -> ContactsScreen(
                                state = state,
                                onOpenUser = { openUserId = it },
                                onOpenChat = { openChatId = it },
                            )
                            Tab.Settings -> SettingsScreen(
                                state = state,
                                onOpenProfile = { openUserId = it },
                            )
                            Tab.Chats -> {
                                val listModifier = if (wide && chatId != null) Modifier.weight(0.38f) else Modifier.fillMaxSize()
                                ChatsScreen(
                                    state = state,
                                    modifier = listModifier,
                                    onOpenChat = { openChatId = it },
                                    onOpenSearch = { searchOpen = true },
                                    selectedChatId = chatId,
                                )
                                if (wide && chatId != null) {
                                    ChatScreen(
                                        state = state,
                                        chatId = chatId,
                                        onBack = null,
                                        modifier = Modifier.weight(0.62f),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
