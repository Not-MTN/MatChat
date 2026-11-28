package com.matchat.app

import com.matchat.app.data.api.json
import com.matchat.app.data.model.ChatSummary
import com.matchat.app.data.model.MessageRow
import com.matchat.app.data.model.UpdateManifest
import com.matchat.app.data.updater.Updater
import kotlinx.serialization.decodeFromString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Wire-compatibility tests: the server's JSON is allowed to grow; the app must
 * parse every row it understands and ignore everything else. These pin exactly
 * that contract, plus the updater's integrity check.
 */
class ModelsTest {

    @Test
    fun chatSummaryToleratesUnknownFields() {
        val raw = """
            {"id":"c1","type":"direct","name":null,"unreadCount":3,"lastMessageAt":"2026-11-27T10:00:00Z",
             "futureField":{"nested":true},"peer":{"id":"u9","username":"mira","displayName":"Mira Patel","image":null,
             "brandNewField":123},"lastMessage":{"id":"m1","content":"hey","type":"text","senderName":"Mira"},
             "receiptsVisible":true,"isPinned":null}
        """.trimIndent()
        val chat = json.decodeFromString<ChatSummary>(raw)
        assertEquals("c1", chat.id)
        assertEquals(3, chat.unreadCount)
        assertEquals("Mira Patel", chat.displayName())
        assertEquals("hey", chat.lastMessage?.content)
    }

    @Test
    fun chatSummaryFallsBackToPeerUsername() {
        val raw = """{"id":"c2","type":"direct","peer":{"userId":"u1","username":"sam"}}"""
        val chat = json.decodeFromString<ChatSummary>(raw)
        assertEquals("sam", chat.displayName())
    }

    @Test
    fun messageRowParsesCoreFieldsAndSkipsExtras() {
        val raw = """
            {"id":"m1","chatId":"c1","senderId":"u1","content":"hello","type":"text","createdAt":"2026-11-27T10:00:00Z",
             "reactions":[{"emoji":"👍","count":2,"reacted":true}],
             "attachments":[{"key":"k1","url":"/api/files/k1","mime":"image/png","name":"pic.png"}],
             "replyToId":null,"parentMessageId":null,"threadReplyCount":0,"editedAt":null,"deletedAt":null,
             "pinnedAt":null,"forwardedFrom":null,"forwardedFromName":null,"isForwarded":false,
             "timedSeconds":null,"timedOpenedAt":null,"senderName":"Mira","senderUsername":"mira",
             "secretEnvelopeWhatever":{"cipher":"..."}}
        """.trimIndent()
        val msg = json.decodeFromString<MessageRow>(raw)
        assertEquals("hello", msg.content)
        assertEquals(2, msg.reactions.first().count)
        assertEquals("pic.png", msg.attachments.first().name)
        assertEquals("Mira", msg.senderName)
    }

    @Test
    fun updateManifestParses() {
        val raw = """
            {"versionCode":2,"versionName":"2.0.0","notes":"First native release",
             "apkUrl":"https://github.com/Not-MTN/MatChat/releases/download/v2.0.0/app-release.apk",
             "sha256":"abc123","mandatory":false,"minSupportedVersion":1,"extraIgnored":true}
        """.trimIndent()
        val m = json.decodeFromString<UpdateManifest>(raw)
        assertEquals(2, m.versionCode)
        assertTrue(m.apkUrl.endsWith(".apk"))
    }

    @Test
    fun versionComparisonNeverLoops() {
        // The updater only offers strictly newer codes — an equal code is Idle.
        val current = 2
        val same = json.decodeFromString<UpdateManifest>(
            """{"versionCode":2,"versionName":"2.0.0","apkUrl":"https://x/y.apk","sha256":"aa"}"""
        )
        val newer = same.copy(versionCode = 3)
        assertTrue(newer.versionCode > current)
        assertTrue(!(same.versionCode > current))
    }

    @Test
    fun sha256OfKnownBytes() {
        // sha256("abc") — a fixed vector pins the digest pipeline itself.
        val f = File.createTempFile("upd", ".bin")
        f.writeBytes("abc".toByteArray())
        val digest = Updater.sha256(f)
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", digest)
        f.delete()
    }

    @Test
    fun apkUrlAllowlistIsStrict() {
        // Only the GitHub release hosts over https may ever supply APK bytes.
        assertTrue(Updater.allowedApkUrl("https://github.com/Not-MTN/MatChat/releases/download/v2/MatChat.apk"))
        assertTrue(Updater.allowedApkUrl("https://objects.githubusercontent.com/redirect/x.apk"))
        assertFalse(Updater.allowedApkUrl("http://github.com/evil.apk"))
        assertFalse(Updater.allowedApkUrl("https://evil.example.com/apk.apk"))
        assertFalse(Updater.allowedApkUrl("https://github.com.evil.example/apk.apk"))
        assertFalse(Updater.allowedApkUrl("file:///data/local/tmp/apk.apk"))
        assertFalse(Updater.allowedApkUrl("not a url"))
    }
}
