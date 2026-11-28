package com.matchat.app.data.session

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl

/**
 * Session store: the cookie jar for the MatChat API plus the small amount of
 * local identity the UI needs between launches.
 *
 * On API 23+ cookies live in EncryptedSharedPreferences (Android Keystore
 * AES). On API 21–22 the keystore-backed master key does not exist, and the
 * store falls back to ordinary private SharedPreferences — a deliberate,
 * documented tradeoff to keep Android 5 devices working: the cookie is a
 * revocable server-side session token that only ever travels over HTTPS, and
 * the app marks this state so the UI can prefer shorter sessions there.
 */
class SessionStore(context: Context) : CookieJar {

    private val prefs: SharedPreferences = run {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val masterKey = MasterKey.Builder(context)
                    .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                    .build()
                EncryptedSharedPreferences.create(
                    context,
                    "matchat_secure",
                    masterKey,
                    EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                    EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
                )
            } else {
                context.getSharedPreferences("matchat_session", Context.MODE_PRIVATE)
            }
        } catch (e: Exception) {
            Log.w(TAG, "secure store unavailable, falling back to private prefs", e)
            context.getSharedPreferences("matchat_session", Context.MODE_PRIVATE)
        }
    }

    val storageEncrypted: Boolean
        get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M &&
            prefs.javaClass.name.contains("EncryptedSharedPreferences")

    /** One-shot flag: the notification permission has been requested. */
    var notifAsked: Boolean
        get() = prefs.getBoolean("notif_asked", false)
        set(value) {
            prefs.edit().putBoolean("notif_asked", value).apply()
        }

    // ── CookieJar ──────────────────────────────────────────────────────────

    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        val editor = prefs.edit()
        for (cookie in cookies) {
            if (cookie.name.isBlank()) continue
            if (cookie.expiresAt < System.currentTimeMillis()) {
                editor.remove(key(cookie.name))
            } else {
                editor.putString(key(cookie.name), serialize(cookie))
            }
        }
        editor.apply()
    }

    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        val out = ArrayList<Cookie>()
        for ((k, v) in prefs.all) {
            if (!k.startsWith(KEY_PREFIX)) continue
            val cookie = deserialize(v as? String ?: continue) ?: continue
            if (cookie.matches(url) && cookie.expiresAt > System.currentTimeMillis()) out.add(cookie)
        }
        return out
    }

    fun clearCookies() {
        val editor = prefs.edit()
        for (k in prefs.all.keys) if (k.startsWith(KEY_PREFIX)) editor.remove(k)
        editor.apply()
    }

    fun hasSession(): Boolean = prefs.all.keys.any { it.startsWith(KEY_PREFIX) }

    // ── identity cache (for optimistic headers + expected-user guard) ───────

    var currentUserId: String?
        get() = prefs.getString(KEY_USER_ID, null)
        set(v) = prefs.edit().putString(KEY_USER_ID, v).apply()

    var currentUsername: String?
        get() = prefs.getString(KEY_USERNAME, null)
        set(v) = prefs.edit().putString(KEY_USERNAME, v).apply()

    fun clearIdentity() {
        prefs.edit().remove(KEY_USER_ID).remove(KEY_USERNAME).apply()
    }

    // ── Cookie string codec (name|value|expiresAt|domain|path|secure|httpOnly) ─

    private fun key(name: String) = KEY_PREFIX + name

    private fun serialize(c: Cookie): String = listOf(
        c.name, c.value, c.expiresAt.toString(), c.domain, c.path,
        c.secure.toString(), c.httpOnly.toString(), c.persistent.toString()
    ).joinToString("|")

    private fun deserialize(raw: String): Cookie? {
        val p = raw.split("|")
        if (p.size < 8) return null
        return try {
            Cookie.Builder()
                .name(p[0]).value(p[1])
                .expiresAt(p[2].toLong())
                .domain(p[3])
                .path(p[4])
                .apply {
                    if (p[5] == "true") secure()
                    if (p[6] == "true") httpOnly()
                }
                .build()
        } catch (e: Exception) {
            null
        }
    }

    companion object {
        private const val TAG = "MatchatSession"
        private const val KEY_PREFIX = "cookie:"
        private const val KEY_USER_ID = "userId"
        private const val KEY_USERNAME = "username"
    }
}
