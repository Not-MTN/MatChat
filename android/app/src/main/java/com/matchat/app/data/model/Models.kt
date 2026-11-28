package com.matchat.app.data.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/*
 * Wire models mirroring the MatChat API (lib/chat-format.ts on the server).
 * Every class is tolerant of unknown keys — the web client sees many more
 * fields (secret-chat envelopes, profile decorations…); this app must never
 * break because the server grew one.
 */

@Serializable
data class ChatPeer(
    val id: String? = null,
    val userId: String? = null,
    val username: String? = null,
    val name: String? = null,
    val displayName: String? = null,
    val image: String? = null,
)

@Serializable
data class ChatLastMessage(
    val id: String? = null,
    val content: String? = null,
    val type: String? = null,
    val senderName: String? = null,
    val senderId: String? = null,
    val createdAt: String? = null,
)

@Serializable
data class ChatSummary(
    val id: String,
    val type: String = "direct",
    val name: String? = null,
    val image: String? = null,
    val lastMessageAt: String? = null,
    val createdAt: String? = null,
    val isPinned: Boolean? = null,
    val pinnedOrder: Int? = null,
    val isMuted: Boolean? = null,
    val isArchived: Boolean? = null,
    val folder: String? = null,
    val memberCount: Int? = null,
    val createdBy: String? = null,
    val peer: ChatPeer? = null,
    val unreadCount: Int = 0,
    val lastReadAt: String? = null,
    val lastMessage: ChatLastMessage? = null,
    val othersReadAt: String? = null,
    val receiptsVisible: Boolean = true,
) {
    /** Display name for the row: explicit chat name, else the peer. */
    fun displayName(): String =
        name?.takeIf { it.isNotBlank() }
            ?: listOfNotNull(peer?.displayName, peer?.name).firstOrNull { !it.isNullOrBlank() }
            ?: peer?.username ?: "Chat"
}

@Serializable
data class MessageReactionSummary(
    val emoji: String,
    val count: Int = 0,
    val reacted: Boolean = false,
    val users: List<String>? = null,
)

@Serializable
data class MessageAttachment(
    val id: String? = null,
    val key: String? = null,
    val name: String? = null,
    val mime: String? = null,
    val size: Long? = null,
    val width: Int? = null,
    val height: Int? = null,
    val duration: Int? = null,
    val url: String? = null,
    val thumbnailUrl: String? = null,
)

@Serializable
data class MessageReplyPreview(
    val id: String? = null,
    val content: String? = null,
    val senderName: String? = null,
    val senderId: String? = null,
    val type: String? = null,
)

@Serializable
data class MessageRow(
    val id: String,
    val chatId: String,
    val senderId: String,
    val content: String? = null,
    /** text | photo | video | audio | voice | video_message | document */
    val type: String = "text",
    val replyToId: String? = null,
    val parentMessageId: String? = null,
    val threadReplyCount: Int = 0,
    val replyTo: MessageReplyPreview? = null,
    val reactions: List<MessageReactionSummary> = emptyList(),
    val attachments: List<MessageAttachment> = emptyList(),
    val editedAt: String? = null,
    val deletedAt: String? = null,
    val pinnedAt: String? = null,
    val forwardedFrom: String? = null,
    val forwardedFromName: String? = null,
    val isForwarded: Boolean = false,
    val createdAt: String,
    val timedSeconds: Int? = null,
    val timedOpenedAt: String? = null,
    val metadata: JsonElement? = null,
    val senderUsername: String? = null,
    val senderName: String? = null,
    val senderImage: String? = null,
)

@Serializable
data class ThreadPage(
    val root: MessageRow,
    val replies: List<MessageRow> = emptyList(),
    val total: Int = 0,
)

@Serializable
data class ProfileSummary(
    val id: String,
    val username: String = "",
    val name: String? = null,
    val displayName: String? = null,
    val image: String? = null,
    val bio: String? = null,
    val status: String? = null,
    val statusEmoji: String? = null,
    val bannerImage: String? = null,
    val bannerColor: String? = null,
)

@Serializable
data class ContactSummary(
    val userId: String,
    val username: String? = null,
    val name: String? = null,
    val displayName: String? = null,
    val image: String? = null,
    val chatId: String? = null,
)

/** GET /api/users/search + /api/users/{id} rows (tolerant). */
@Serializable
data class UserSummary(
    val id: String,
    val username: String? = null,
    val name: String? = null,
    val displayName: String? = null,
    val image: String? = null,
    val bio: String? = null,
)

@Serializable
data class SettingsView(
    val prefs: Map<String, JsonElement> = emptyMap(),
)

@Serializable
data class TwoStepState(
    val enabled: Boolean = false,
    val unlocked: Boolean = true,
)

@Serializable
data class UpdateManifest(
    val versionCode: Int,
    val versionName: String,
    val notes: String = "",
    val apkUrl: String,
    val sha256: String,
    val mandatory: Boolean = false,
    val minSupportedVersion: Int = 1,
)

/** POST /api/messages body (attachment SEND shape — see attachmentMetaSchema). */
@Serializable
data class AttachmentMeta(
    val type: String,
    val key: String? = null,
    val url: String,
    val filename: String? = null,
    val mimeType: String? = null,
    val thumbUrl: String? = null,
    val dominantColor: String? = null,
    val width: Int? = null,
    val height: Int? = null,
    val duration: Int? = null,
)

@Serializable
data class SendMessageBody(
    val chatId: String,
    val content: String? = null,
    val type: String = "text",
    val replyToId: String? = null,
    val attachments: List<AttachmentMeta>? = null,
    val timedSeconds: Int? = null,
)

/** POST /api/uploads response (tolerant — the server may add fields). */
@Serializable
data class UploadResult(
    val key: String? = null,
    val url: String? = null,
    val filename: String? = null,
    val mimeType: String? = null,
    val thumbUrl: String? = null,
    val dominantColor: String? = null,
    val width: Int? = null,
    val height: Int? = null,
    val duration: Int? = null,
)
