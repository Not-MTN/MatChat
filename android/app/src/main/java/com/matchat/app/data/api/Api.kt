package com.matchat.app.data.api

import com.matchat.app.data.api.ApiResult.Fail
import com.matchat.app.data.api.ApiResult.Ok
import com.matchat.app.data.model.*
import com.matchat.app.data.session.SessionStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * The MatChat REST surface this app speaks — the same contract as the web
 * client (lib/chat-queries.ts). Every call is a suspend function returning
 * [ApiResult]; nothing throws for expected failures.
 */
class Api(private val store: SessionStore) {

    private val http get() = ApiClient.client(store)

    private suspend inline fun <reified T> get(path: String): ApiResult<T> =
        withContext(Dispatchers.IO) {
            request(Request.Builder().url(ApiClient.BASE_URL + path).get().build())
        }

    private suspend inline fun <reified B, reified T> send(
        method: String,
        path: String,
        body: B,
        expectedUser: String? = null,
    ): ApiResult<T> = withContext(Dispatchers.IO) {
        val builder = Request.Builder().url(ApiClient.BASE_URL + path)
        val payload = json.encodeToString(body).toRequestBody(jsonMediaType)
        if (expectedUser != null) builder.header("x-matchat-expected-user", expectedUser)
        request(builder.method(method, payload).build())
    }

    private suspend inline fun <reified T> sendNoBody(method: String, path: String): ApiResult<T> =
        withContext(Dispatchers.IO) {
            request(
                Request.Builder()
                    .url(ApiClient.BASE_URL + path)
                    .method(method, "{}".toRequestBody(jsonMediaType))
                    .build()
            )
        }

    private inline fun <reified T> request(req: Request): ApiResult<T> {
        return try {
            http.newCall(req).execute().use { res ->
                val text = res.body?.string().orEmpty()
                if (!res.isSuccessful) {
                    return Fail(res.code, text.ifBlank { "HTTP ${res.code}" })
                }
                if (T::class == Unit::class) return Ok(Unit as T)
                if (text.isBlank()) return Fail(res.code, "empty body")
                Ok(json.decodeFromString<T>(text))
            }
        } catch (e: Exception) {
            Fail(0, e.message ?: "network error")
        }
    }

    // ── auth (Better Auth endpoints) ────────────────────────────────────────

    suspend fun signIn(email: String, password: String): ApiResult<Unit> =
        send("POST", "/api/auth/sign-in/email", mapOf("email" to email, "password" to password))

    suspend fun signUp(name: String, email: String, password: String): ApiResult<Unit> =
        send("POST", "/api/auth/sign-up/email", mapOf("name" to name, "email" to email, "password" to password))

    suspend fun signOut(): ApiResult<Unit> = sendNoBody("POST", "/api/auth/sign-out")

    /** Two-step (2FA) state of this session. 423 from other calls means locked. */
    suspend fun twoStepState(): ApiResult<TwoStepState> = get("/api/security/two-step")

    suspend fun twoStepVerify(code: String): ApiResult<Unit> =
        send<Map<String, String>, Unit>("POST", "/api/security/two-step/verify", mapOf("code" to code))

    suspend fun requestPasswordReset(email: String): ApiResult<Unit> =
        send<Map<String, String>, Unit>("POST", "/api/auth/request-password-reset", mapOf("email" to email, "redirectTo" to "$BASE_URL_WEB/reset"))

    // ── profile & settings ──────────────────────────────────────────────────

    suspend fun me(): ApiResult<ProfileSummary> = get("/api/me")

    suspend fun updateProfile(fields: Map<String, String?>): ApiResult<ProfileSummary> =
        send<Map<String, String?>, ProfileSummary>("PATCH", "/api/me", fields)

    suspend fun settings(): ApiResult<SettingsView> = get("/api/settings")

    suspend fun updateSettings(fields: Map<String, kotlinx.serialization.json.JsonElement>): ApiResult<SettingsView> =
        send<Map<String, kotlinx.serialization.json.JsonElement>, SettingsView>("PATCH", "/api/settings", fields)

    // ── chats & messages ────────────────────────────────────────────────────

    suspend fun chats(): ApiResult<List<ChatSummary>> = get("/api/chats")

    suspend fun messages(
        chatId: String,
        after: String? = null,
        afterId: String? = null,
    ): ApiResult<List<MessageRow>> {
        var path = "/api/messages?chatId=" + java.net.URLEncoder.encode(chatId, "utf-8") + "&rootOnly=1"
        if (after != null && afterId != null) {
            path += "&after=" + java.net.URLEncoder.encode(after, "utf-8") +
                "&afterId=" + java.net.URLEncoder.encode(afterId, "utf-8")
        }
        return get(path)
    }

    suspend fun thread(rootId: String): ApiResult<ThreadPage> =
        get("/api/messages/thread?rootId=" + java.net.URLEncoder.encode(rootId, "utf-8"))

    suspend fun sendMessage(
        chatId: String,
        content: String? = null,
        type: String = "text",
        replyToId: String? = null,
        attachments: List<AttachmentMeta>? = null,
    ): ApiResult<MessageRow> =
        send("POST", "/api/messages",
            SendMessageBody(chatId = chatId, content = content, type = type, replyToId = replyToId, attachments = attachments),
            expectedUser = store.currentUserId)

    suspend fun markRead(chatId: String): ApiResult<Unit> =
        sendNoBody("POST", "/api/chats/" + java.net.URLEncoder.encode(chatId, "utf-8") + "/read")

    suspend fun react(messageId: String, emoji: String): ApiResult<Unit> =
        send<Map<String, String>, Unit>("POST", "/api/messages/" + java.net.URLEncoder.encode(messageId, "utf-8") + "/reactions",
            mapOf("emoji" to emoji))

    suspend fun typing(chatId: String, active: Boolean): ApiResult<Unit> =
        send<Map<String, Boolean>, Unit>("POST", "/api/chats/" + java.net.URLEncoder.encode(chatId, "utf-8") + "/typing",
            mapOf("active" to active))

    // ── contacts & people ───────────────────────────────────────────────────

    suspend fun contacts(): ApiResult<List<ContactSummary>> = get("/api/contacts")

    suspend fun usersSearch(q: String): ApiResult<List<ContactSummary>> =
        when (val r: ApiResult<List<UserSummary>> = get("/api/users/search?q=" + java.net.URLEncoder.encode(q, "utf-8"))) {
            is ApiResult.Ok -> ApiResult.Ok(
                r.value.map {
                    ContactSummary(
                        userId = it.id,
                        username = it.username,
                        name = it.name,
                        displayName = it.displayName,
                        image = it.image,
                    )
                }
            )
            is ApiResult.Fail -> r
        }

    suspend fun userById(id: String): ApiResult<ProfileSummary> =
        get("/api/users/" + java.net.URLEncoder.encode(id, "utf-8"))

    suspend fun addContact(userId: String): ApiResult<Unit> =
        send<Map<String, String>, Unit>("POST", "/api/contacts", mapOf("userId" to userId))

    /** Find-or-create a direct chat. Returns the chat id + whether it existed. */
    suspend fun createDm(userId: String): ApiResult<Map<String, String>> =
        send("POST", "/api/chats", mapOf("userId" to userId))

    // ── media upload (multipart; then ride the descriptor on a message) ─────

    suspend fun uploadFile(
        filename: String,
        mime: String,
        bytes: ByteArray,
        kind: String? = null,
    ): ApiResult<UploadResult> = withContext(Dispatchers.IO) {
        val body = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .addFormDataPart("file", filename, bytes.toRequestBody(mime.toMediaType()))
            .apply { if (kind != null) addFormDataPart("kind", kind) }
            .build()
        request(
            Request.Builder()
                .url(ApiClient.BASE_URL + "/api/uploads")
                .post(body)
                .build()
        )
    }

    companion object {
        private const val BASE_URL_WEB = "https://mat-chat-tau.vercel.app"
    }
}
