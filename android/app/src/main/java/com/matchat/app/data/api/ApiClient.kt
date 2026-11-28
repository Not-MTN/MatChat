package com.matchat.app.data.api

import com.matchat.app.data.session.SessionStore
import kotlinx.serialization.json.Json
import okhttp3.CookieJar
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

/**
 * HTTP plumbing shared by every call: one OkHttp client, one cookie jar
 * (SessionStore), one tolerant JSON codec.
 *
 * Result is a sealed class rather than exceptions for expected failures —
 * the UI distinguishes offline, unauthorized (401), locked-behind-two-step
 * (423), rate-limited (429) and server errors, and each has its own recovery.
 */
sealed class ApiResult<out T> {
    data class Ok<T>(val value: T) : ApiResult<T>()
    data class Fail(
        val status: Int,
        val message: String,
        val kind: Kind = Kind.from(status),
    ) : ApiResult<Nothing>() {
        enum class Kind { Offline, Unauthorized, Locked, RateLimited, Server, Other;
            companion object {
                fun from(status: Int): Kind = when {
                    status <= 0 -> Offline
                    status == 401 -> Unauthorized
                    status == 423 -> Locked
                    status == 429 -> RateLimited
                    status >= 500 -> Server
                    else -> Other
                }
            }
        }
    }
}

val json = Json {
    ignoreUnknownKeys = true
    isLenient = true
    coerceInputValues = true
    encodeDefaults = true
}

val jsonMediaType = "application/json; charset=utf-8".toMediaType()

object ApiClient {
    const val BASE_URL = "https://mat-chat-tau.vercel.app"

    @Volatile
    private var clientInstance: OkHttpClient? = null

    fun client(store: CookieJar): OkHttpClient =
        clientInstance ?: synchronized(this) {
            clientInstance ?: OkHttpClient.Builder()
                .cookieJar(store)
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(60, TimeUnit.SECONDS)
                .writeTimeout(60, TimeUnit.SECONDS)
                .pingInterval(30, TimeUnit.SECONDS)
                .build()
                .also { clientInstance = it }
        }

    /**
     * Rebuild after sign-out so no connection reuse carries the old session
     * into the next account.
     */
    fun reset() {
        clientInstance?.connectionPool?.evictAll()
        clientInstance = null
    }
}
