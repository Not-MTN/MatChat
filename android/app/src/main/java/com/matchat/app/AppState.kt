package com.matchat.app

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.matchat.app.data.api.Api
import com.matchat.app.data.api.ApiClient
import com.matchat.app.data.api.ApiResult
import com.matchat.app.data.model.ChatSummary
import com.matchat.app.data.model.ContactSummary
import com.matchat.app.data.model.MessageRow
import com.matchat.app.data.model.ProfileSummary
import com.matchat.app.data.model.UpdateManifest
import com.matchat.app.data.session.SessionStore
import com.matchat.app.data.sse.SseClient
import com.matchat.app.data.updater.Updater
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Single app-scoped state holder. Deliberately one ViewModel: the surface is a
 * messenger, the data set is small and shared (chats list, active thread,
 * session), and a forest of feature ViewModels would only add plumbing. Screen
 * composables read these flows and call the suspend intents.
 */
sealed class SessionState {
    data object Checking : SessionState()
    data object SignedOut : SessionState()
    data object NeedsTwoStep : SessionState()
    data class SignedIn(val me: ProfileSummary) : SessionState()
}

class AppState(app: Application) : AndroidViewModel(app) {

    private val store = (app as MatchatApp).session
    val api = Api(store)
    val sse = SseClient(store, viewModelScope)
    val updater = Updater(app)

    private val _session = MutableStateFlow<SessionState>(SessionState.Checking)
    val session: StateFlow<SessionState> = _session.asStateFlow()

    private val _chats = MutableStateFlow<List<ChatSummary>>(emptyList())
    val chats: StateFlow<List<ChatSummary>> = _chats.asStateFlow()

    private val _chatsError = MutableStateFlow<String?>(null)
    val chatsError: StateFlow<String?> = _chatsError.asStateFlow()

    private val _messages = MutableStateFlow<Map<String, List<MessageRow>>>(emptyMap())
    val messages: StateFlow<Map<String, List<MessageRow>>> = _messages.asStateFlow()

    private val _messagesError = MutableStateFlow<Map<String, String>>(emptyMap())
    val messagesError: StateFlow<Map<String, String>> = _messagesError.asStateFlow()

    private val _contacts = MutableStateFlow<List<ContactSummary>>(emptyList())
    val contacts: StateFlow<List<ContactSummary>> = _contacts.asStateFlow()

    private val _activeChatId = MutableStateFlow<String?>(null)

    var versionCode: Int = com.matchat.app.BuildConfig.VERSION_CODE

    init {
        refreshSession()
        viewModelScope.launch {
            sse.frames.collect { frame ->
                // The stream is notifications only: refetch through REST.
                when (frame.type) {
                    "message", "message-update", "chat" -> {
                        if (frame.chatId == null || frame.chatId == _activeChatId.value) {
                            frame.chatId?.let { loadMessages(it, silent = true) }
                        }
                        loadChats(silent = true)
                        // A message in a chat that is not open gets a local
                        // notification (permission-gated by the system).
                        if (frame.type == "message" && frame.chatId != null &&
                            frame.chatId != _activeChatId.value
                        ) {
                            val chat = _chats.value.firstOrNull { it.id == frame.chatId }
                            MatchatApp.instance.notifyNewMessage(
                                chatId = frame.chatId,
                                title = chat?.name ?: "MatChat",
                                sender = frame.senderName,
                                preview = frame.preview,
                            )
                        }
                    }
                    else -> Unit
                }
            }
        }
    }

    // ── session ─────────────────────────────────────────────────────────────

    fun refreshSession(onDone: (() -> Unit)? = null) {
        viewModelScope.launch {
            _session.value = SessionState.Checking
            // The network probe gets a cold-start budget: the door must never
            // be held hostage by a slow or dead connection. Cookies know
            // which door the user belongs at; the probe only refines it.
            val r = withTimeoutOrNull(5_000) { api.me() }
            when (r) {
                is ApiResult.Ok -> {
                    store.currentUserId = r.value.id
                    store.currentUsername = r.value.username
                    _session.value = SessionState.SignedIn(r.value)
                    sse.start()
                    loadChats()
                    loadContacts()
                }
                is ApiResult.Fail -> when (r.kind) {
                    ApiResult.Fail.Kind.Locked -> _session.value = SessionState.NeedsTwoStep
                    ApiResult.Fail.Kind.Unauthorized, ApiResult.Fail.Kind.Other ->
                        _session.value = if (store.hasSession()) SessionState.NeedsTwoStep else SessionState.SignedOut
                    else -> _session.value =
                        if (store.hasSession()) SessionState.Checking else SessionState.SignedOut
                }
                null -> {
                    // Timed out. No cookies → sign-in screen right now. With
                    // cookies, the user is known locally — keep them moving
                    // and refine the profile whenever the network answers.
                    if (!store.hasSession()) {
                        _session.value = SessionState.SignedOut
                    } else {
                        store.currentUserId?.let { id ->
                            _session.value = SessionState.SignedIn(
                                com.matchat.app.data.model.ProfileSummary(
                                    id = id,
                                    username = store.currentUsername ?: "",
                                    name = store.currentUsername ?: "",
                                )
                            )
                        }
                        viewModelScope.launch {
                            when (val r2 = api.me()) {
                                is ApiResult.Ok -> {
                                    store.currentUserId = r2.value.id
                                    store.currentUsername = r2.value.username
                                    _session.value = SessionState.SignedIn(r2.value)
                                    sse.start()
                                    loadChats()
                                    loadContacts()
                                }
                                is ApiResult.Fail -> when (r2.kind) {
                                    ApiResult.Fail.Kind.Locked -> _session.value = SessionState.NeedsTwoStep
                                    ApiResult.Fail.Kind.Unauthorized -> _session.value =
                                        if (store.hasSession()) SessionState.NeedsTwoStep else SessionState.SignedOut
                                    else -> Unit // offline: stay on the local view
                                }
                            }
                        }
                    }
                }
            }
            onDone?.invoke()
        }
    }

    fun signIn(email: String, password: String, onResult: (String?) -> Unit) {
        viewModelScope.launch {
            when (val r = api.signIn(email.trim(), password)) {
                is ApiResult.Ok -> {
                    // Cookies are in the jar now; pull the profile and move in.
                    refreshSession()
                    onResult(null)
                }
                is ApiResult.Fail -> onResult(
                    when (r.kind) {
                        ApiResult.Fail.Kind.Offline -> "No connection — check your network and try again."
                        ApiResult.Fail.Kind.RateLimited -> "Too many attempts. Wait a moment and try again."
                        else -> "Sign-in failed. Check your email and password."
                    }
                )
            }
        }
    }

    fun signUp(name: String, email: String, password: String, onResult: (String?) -> Unit) {
        viewModelScope.launch {
            when (val r = api.signUp(name.trim(), email.trim(), password)) {
                is ApiResult.Ok -> {
                    refreshSession()
                    onResult(null)
                }
                is ApiResult.Fail -> onResult(
                    if (r.kind == ApiResult.Fail.Kind.Offline) "No connection — try again."
                    else "Could not create the account. ${r.message.take(120)}"
                )
            }
        }
    }

    fun verifyTwoStep(code: String, onResult: (String?) -> Unit) {
        viewModelScope.launch {
            when (val r = api.twoStepVerify(code.trim())) {
                is ApiResult.Ok -> {
                    refreshSession()
                    onResult(null)
                }
                is ApiResult.Fail -> onResult(
                    if (r.kind == ApiResult.Fail.Kind.Offline) "No connection — try again."
                    else "That code didn't work. Check it and try again."
                )
            }
        }
    }

    fun signOut(onDone: () -> Unit) {
        viewModelScope.launch {
            api.signOut()
            sse.stop()
            store.clearCookies()
            store.clearIdentity()
            ApiClient.reset()
            _chats.value = emptyList()
            _messages.value = emptyMap()
            _contacts.value = emptyList()
            _session.value = SessionState.SignedOut
            onDone()
        }
    }

    // ── chats & messages ────────────────────────────────────────────────────

    fun loadChats(silent: Boolean = false) {
        viewModelScope.launch {
            when (val r = api.chats()) {
                is ApiResult.Ok -> {
                    _chats.value = r.value
                    _chatsError.value = null
                }
                is ApiResult.Fail -> if (!silent) {
                    _chatsError.value = when (r.kind) {
                        ApiResult.Fail.Kind.Offline -> "You're offline. We'll refresh when you reconnect."
                        else -> r.message
                    }
                }
            }
        }
    }

    fun loadMessages(chatId: String, silent: Boolean = false) {
        viewModelScope.launch {
            when (val r = api.messages(chatId)) {
                is ApiResult.Ok -> {
                    _messages.value = _messages.value + (chatId to r.value.sortedBy { it.createdAt })
                    _messagesError.value = _messagesError.value - chatId
                }
                is ApiResult.Fail -> if (!silent) {
                    _messagesError.value = _messagesError.value + (chatId to r.message)
                }
            }
        }
    }

    fun setActiveChat(chatId: String?) {
        _activeChatId.value = chatId
    }

    fun sendMessage(chatId: String, text: String, replyToId: String?, onDone: (Boolean) -> Unit) {
        viewModelScope.launch {
            val me = (_session.value as? SessionState.SignedIn)?.me
            val optimistic = MessageRow(
                id = "local-" + System.nanoTime(),
                chatId = chatId,
                senderId = me?.id ?: "me",
                content = text,
                type = "text",
                replyToId = replyToId,
                createdAt = java.time.Instant.now().toString(),
                senderName = me?.displayName ?: me?.name,
                senderImage = me?.image,
            )
            val current = _messages.value[chatId].orEmpty()
            _messages.value = _messages.value + (chatId to current + optimistic)

            when (val r = api.sendMessage(chatId, text, replyToId = replyToId)) {
                is ApiResult.Ok -> {
                    val merged = _messages.value[chatId].orEmpty()
                        .map { if (it.id == optimistic.id) r.value else it }
                    _messages.value = _messages.value + (chatId to merged)
                    loadChats(silent = true)
                    onDone(true)
                }
                is ApiResult.Fail -> {
                    // Never leave a phantom "sent" bubble behind: the message
                    // did not go through, so it comes off the list and the
                    // caller reports the failure to the person.
                    _messages.value = _messages.value + (chatId to _messages.value[chatId].orEmpty()
                        .filterNot { it.id == optimistic.id })
                    onDone(false)
                }
            }
        }
    }

    fun markRead(chatId: String) {
        viewModelScope.launch {
            api.markRead(chatId)
            loadChats(silent = true)
        }
    }

    fun react(messageId: String, emoji: String) {
        viewModelScope.launch {
            api.react(messageId, emoji)
            _activeChatId.value?.let { loadMessages(it, silent = true) }
        }
    }

    fun openDm(userId: String, onReady: (String) -> Unit) {
        viewModelScope.launch {
            when (val r = api.createDm(userId)) {
                is ApiResult.Ok -> onReady(r.value["id"] ?: return@launch)
                is ApiResult.Fail -> Unit
            }
        }
    }

    // ── contacts & search ───────────────────────────────────────────────────

    fun loadContacts() {
        viewModelScope.launch {
            when (val r = api.contacts()) {
                is ApiResult.Ok -> _contacts.value = r.value
                is ApiResult.Fail -> Unit
            }
        }
    }

    fun addContact(userId: String, onDone: (Boolean) -> Unit) {
        viewModelScope.launch {
            val r = api.addContact(userId)
            loadContacts()
            onDone(r is ApiResult.Ok)
        }
    }

    // ── settings ────────────────────────────────────────────────────────────

    fun updateProfile(name: String?, status: String?, onDone: (Boolean) -> Unit) {
        viewModelScope.launch {
            val fields = mutableMapOf<String, String?>()
            if (name != null) fields["name"] = name
            if (status != null) fields["status"] = status
            when (val r = api.updateProfile(fields)) {
                is ApiResult.Ok -> {
                    _session.value = SessionState.SignedIn(r.value)
                    onDone(true)
                }
                is ApiResult.Fail -> onDone(false)
            }
        }
    }

    fun checkForUpdates(onDone: (String?) -> Unit) {
        viewModelScope.launch {
            updater.check(versionCode)
            onDone(null)
        }
    }

    /** True when the platform fell back to unencrypted session storage (<23). */
    fun storageUnsafe(): Boolean = !store.storageEncrypted

    fun downloadUpdate(manifest: UpdateManifest) {
        viewModelScope.launch { updater.download(manifest) }
    }
}
