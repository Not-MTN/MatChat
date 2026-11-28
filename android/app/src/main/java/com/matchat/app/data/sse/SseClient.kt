package com.matchat.app.data.sse

import com.matchat.app.data.api.ApiClient
import com.matchat.app.data.session.SessionStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.Request
import java.io.BufferedReader
import java.util.concurrent.atomic.AtomicLong

/**
 * One resumable Server-Sent Events stream for the whole app — the native
 * counterpart of lib/realtime-client.ts.
 *
 * The stream carries notifications only ("chat X changed"), never data: the
 * repository refetches through the authorized REST endpoints, so a dropped or
 * duplicated frame can cost a redundant request, never a wrong message.
 *
 * Resume: the server tags every frame with an `id:`; we remember the last one
 * and send `Last-Event-ID` on reconnect so the server replays the gap — the
 * same contract the browser's EventSource uses. Backoff between attempts is
 * capped so a sleeping device does not hammer the server.
 */
class SseClient(
    private val store: SessionStore,
    private val scope: CoroutineScope,
) {
    data class Frame(
        val type: String,
        val chatId: String?,
        val at: Long,
        val id: Long?,
        val senderName: String? = null,
        val preview: String? = null,
    )

    private val _frames = MutableSharedFlow<Frame>(extraBufferCapacity = 64)
    val frames: SharedFlow<Frame> = _frames

    private val lastEventId = AtomicLong(0)
    private var job: Job? = null

    @Volatile
    var connected: Boolean = false
        private set

    fun start() {
        if (job?.isActive == true) return
        job = scope.launch(Dispatchers.IO) {
            var backoffMs = 1_000L
            while (isActive) {
                connected = false
                try {
                    val builder = Request.Builder()
                        .url(ApiClient.BASE_URL + "/api/events")
                        .header("Accept", "text/event-stream")
                    val cursor = lastEventId.get()
                    if (cursor > 0) builder.header("Last-Event-ID", cursor.toString())
                    ApiClient.client(store).newCall(builder.build()).execute().use { res ->
                        if (!res.isSuccessful) {
                            // 401/423: the repository owns the UX (sign-in / unlock).
                            delay(backoffMs)
                            backoffMs = (backoffMs * 2).coerceAtMost(60_000)
                            return@use
                        }
                        connected = true
                        backoffMs = 1_000
                        val reader = res.body?.byteStream()?.bufferedReader() ?: return@use
                        readLoop(reader)
                    }
                } catch (_: Exception) {
                    // Network vanished — fall through to the backoff wait.
                }
                connected = false
                delay(backoffMs)
                backoffMs = (backoffMs * 2).coerceAtMost(60_000)
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
        connected = false
    }

    private fun readLoop(reader: BufferedReader) {
        var id: Long? = null
        var event = "message"
        val data = StringBuilder()
        while (true) {
            val line = reader.readLine() ?: break
            when {
                line.isEmpty() -> {
                    if (data.isNotEmpty()) {
                        dispatch(event, data.toString(), id)
                        data.clear()
                    }
                    event = "message"
                    id = null
                }
                line.startsWith("id:") -> id = line.substringAfter(":").trim().toLongOrNull()
                line.startsWith("event:") -> event = line.substringAfter(":").trim()
                line.startsWith("data:") -> {
                    if (data.isNotEmpty()) data.append('\n')
                    data.append(line.substringAfter(":").trim())
                }
                line.startsWith(":") -> Unit // heartbeat comment
            }
        }
    }

    private fun dispatch(event: String, data: String, id: Long?) {
        id?.let { lastEventId.set(it) }
        // Frame payload: {"type": "...", "chatId": "..."/null, "at": number,
        // "message": {…}?} — parsed as real JSON so nested fields (a message
        // preview for notifications) survive escaping.
        val obj = try {
            com.matchat.app.data.api.json.parseToJsonElement(data) as? kotlinx.serialization.json.JsonObject
        } catch (_: Exception) { null }
        fun str(vararg keys: String): String? {
            for (k in keys) {
                val v = obj?.get(k) as? kotlinx.serialization.json.JsonPrimitive
                if (v != null && v.isString) return v.content
            }
            return null
        }
        val msg = obj?.get("message") as? kotlinx.serialization.json.JsonObject
        fun msgStr(key: String): String? {
            val v = msg?.get(key) as? kotlinx.serialization.json.JsonPrimitive
            return if (v != null && v.isString) v.content else null
        }
        val type = str("type") ?: event
        val chatId = str("chatId")
        val at = (obj?.get("at") as? kotlinx.serialization.json.JsonPrimitive)?.content?.toLongOrNull()
            ?: System.currentTimeMillis()
        _frames.tryEmit(
            Frame(
                type = type,
                chatId = chatId,
                at = at,
                id = id,
                senderName = msgStr("senderName"),
                preview = msgStr("content"),
            )
        )
    }
}
