package com.matchat.app.data.updater

import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import androidx.core.content.FileProvider
import com.matchat.app.data.api.ApiClient
import com.matchat.app.data.api.json
import com.matchat.app.data.model.UpdateManifest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.decodeFromString
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.File
import java.security.MessageDigest

/**
 * In-app updater.
 *
 * Source of truth: `update-manifest.json` attached to the latest GitHub Release
 * (published by the Android workflow when a v* tag builds). The manifest is
 * fetched over HTTPS from the same account that signs the APK, the download is
 * verified against its SHA-256 before the system installer ever sees it, and
 * Android's own package installer performs the upgrade (which re-verifies the
 * signature — same key, same applicationId). Nothing ever installs silently:
 * the platform installer requires the person's confirmation, by design.
 */
class Updater(private val context: Context) {

    sealed class State {
        data object Idle : State()
        data class Available(val manifest: UpdateManifest) : State()
        data class Downloading(val manifest: UpdateManifest, val progress: Int) : State()
        data class ReadyToInstall(val manifest: UpdateManifest, val file: File) : State()
        data class Failed(val reason: String) : State()
    }

    private val _state = MutableStateFlow<State>(State.Idle)
    val state: StateFlow<State> = _state

    /**
     * Check the manifest against the running version. Emits [State.Available]
     * only when the remote versionCode is genuinely newer — version codes only
     * ever move forward, so an equal code can never loop into "update me".
     */
    suspend fun check(currentVersionCode: Int) = withContext(Dispatchers.IO) {
        try {
            val req = okhttp3.Request.Builder()
                .url(MANIFEST_URL)
                .header("Cache-Control", "no-cache")
                .get()
                .build()
            ApiClient.client(FakeJar).newCall(req).execute().use { res ->
                if (!res.isSuccessful) {
                    _state.value = State.Failed("manifest HTTP ${res.code}")
                    return@use
                }
                val text = res.body?.string().orEmpty()
                val manifest = json.decodeFromString<UpdateManifest>(text)
                when {
                    manifest.versionCode > currentVersionCode ->
                        _state.value = State.Available(manifest)
                    manifest.minSupportedVersion > currentVersionCode ->
                        _state.value = State.Available(manifest.copy(mandatory = true))
                    else -> _state.value = State.Idle
                }
            }
        } catch (e: Exception) {
            _state.value = State.Failed(e.message ?: "update check failed")
        }
    }

    /** Download via the system DownloadManager with progress polling. */
    suspend fun download(manifest: UpdateManifest) = withContext(Dispatchers.IO) {
        try {
            if (!allowedApkUrl(manifest.apkUrl)) {
                _state.value = State.Failed("update URL not trusted — refusing to download")
                return@withContext
            }
            // The DownloadManager provider is a separate process: it cannot
            // write into the app's INTERNAL cache. App-specific external
            // files are the sanctioned target (no permission needed).
            val base = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                ?: context.cacheDir
            val dir = File(base, "updates").apply { mkdirs() }
            val target = File(dir, "matchat-${manifest.versionName}.apk")
            if (target.exists() && sha256(target) == manifest.sha256.lowercase()) {
                _state.value = State.ReadyToInstall(manifest, target)
                return@withContext
            }
            target.delete()

            val dm = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            val request = DownloadManager.Request(Uri.parse(manifest.apkUrl))
                .setTitle("MatChat ${manifest.versionName}")
                .setDestinationUri(Uri.fromFile(target))
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
            val id = dm.enqueue(request)

            val query = DownloadManager.Query().setFilterById(id)
            while (true) {
                kotlinx.coroutines.delay(750)
                dm.query(query).use { c ->
                    if (!c.moveToFirst()) {
                        _state.value = State.Failed("download disappeared")
                        return@withContext
                    }
                    val status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))
                    val soFar = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR))
                    val total = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES))
                    when (status) {
                        DownloadManager.STATUS_SUCCESSFUL -> {
                            val digest = sha256(target)
                            if (digest != manifest.sha256.lowercase()) {
                                target.delete()
                                _state.value = State.Failed("integrity check failed — file discarded")
                            } else {
                                _state.value = State.ReadyToInstall(manifest, target)
                            }
                            return@withContext
                        }
                        DownloadManager.STATUS_FAILED -> {
                            _state.value = State.Failed("download failed")
                            return@withContext
                        }
                        else -> {
                            val pct = if (total > 0) ((soFar * 100) / total).toInt() else -1
                            _state.value = State.Downloading(manifest, pct)
                        }
                    }
                }
            }
        } catch (e: Exception) {
            _state.value = State.Failed(e.message ?: "download failed")
        }
    }

    /** Hand the verified APK to the system installer. */
    fun install(file: File) {
        // Authority is ${applicationId}.fileprovider — the packageName here
        // matches the manifest placeholder for every build variant.
        val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", file)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    companion object {
        /**
         * Stable manifest URL. `latest` is the release alias the workflow keeps
         * pointed at the newest build, so the app never needs a new URL.
         */
        const val MANIFEST_URL =
            "https://github.com/Not-MTN/MatChat/releases/latest/download/update-manifest.json"

        /**
         * The manifest is the trust anchor, but defense in depth: only the
         * GitHub release hosts may ever supply the APK bytes. A malformed or
         * hostile manifest cannot redirect the download anywhere else.
         */
        fun allowedApkUrl(url: String): Boolean {
            val u = url.toHttpUrlOrNull() ?: return false
            return u.scheme == "https" &&
                (u.host == "github.com" || u.host == "objects.githubusercontent.com")
        }

        fun sha256(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buf = ByteArray(8192)
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    digest.update(buf, 0, n)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        }
    }
}

/** The manifest fetch runs without cookies — it is public release metadata. */
private object FakeJar : okhttp3.CookieJar {
    override fun saveFromResponse(url: okhttp3.HttpUrl, cookies: List<okhttp3.Cookie>) {}
    override fun loadForRequest(url: okhttp3.HttpUrl): List<okhttp3.Cookie> = emptyList()
}
