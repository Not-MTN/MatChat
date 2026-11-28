import type { PlatformRole } from "@/lib/platform-roles";
import type {
  AvatarDecorationId,
  GroupMemberProfileOverride,
  PresenceMode,
  ProfileActivity,
  ProfileBadgeId,
  ProfileGameStats,
  ProfileGuestbookEntry,
  ProfilePinnedPlaylist,
  ProfileStyleConfig,
  ResolvedPresence,
} from "@/lib/discord-profile";
import type { MusicTrack } from "@/lib/music/track-schema";
import type { ProfileAchievement } from "@/lib/profile-achievements";
/**
 * Chat presentation types and pure formatting helpers.
 *
 * This module must stay free of database and server-only imports: both the API
 * layer (lib/queries.ts) and client components import it, so anything here ends
 * up in the browser bundle. `@/lib/message-entities` qualifies — it is pure
 * tokenization with no server imports.
 */
import { plainTextOf } from "@/lib/message-entities";
import { SECRET_MESSAGE_PREVIEW } from "@/lib/constants";

export interface ChatPeer {
  id: string;
  username: string;
  name: string | null;
  displayName: string | null;
  image: string | null;
  bio: string | null;
  isOnline: boolean;
  lastSeen: string | null;
  presence?: ResolvedPresence;
  avatarDecoration?: AvatarDecorationId | string | null;
  status?: string | null;
  statusEmoji?: string | null;
  emojiStatus?: string | null;
  themePrimary?: string | null;
  themeAccent?: string | null;
  profileStyle?: ProfileStyleConfig | null;
}

/**
 * One entry in your saved contacts list (your address book on MatChat). This is
 * separate from the privacy "my contacts" rule (which is who you've messaged) —
 * it's your own quick-access list. Presence still honours the contact's privacy
 * settings. `chatId` is your direct chat with them when one exists, so the UI
 * can jump straight to it.
 */
export interface ContactSummary {
  userId: string;
  username: string;
  name: string | null;
  displayName: string | null;
  image: string | null;
  bio: string | null;
  isOnline: boolean;
  lastSeen: string | null;
  presence?: ResolvedPresence;
  avatarDecoration?: AvatarDecorationId | string | null;
  status?: string | null;
  statusEmoji?: string | null;
  addedAt: string;
  /** Your direct chat id with this contact, or null. */
  chatId: string | null;
  /** A private display label you set (shown instead of their real name). */
  nickname?: string | null;
  /** A private note you keep about them. */
  note?: string | null;
}

/**
 * A person's profile (self or a contact) for the profile drawer and the
 * "me" endpoint. Dates are ISO-8601 strings over the wire.
 */
export interface ProfileSummary {
  id: string;
  username: string;
  name: string | null;
  displayName: string | null;
  image: string | null;
  bio: string | null;
  /** A short current-status line shown under the name / in the thought bubble. */
  status?: string | null;
  /** Optional emoji paired with the custom status thought bubble. */
  statusEmoji?: string | null;
  /** ISO expiry timestamp for custom status, or null when persistent. */
  statusExpiresAt?: string | null;
  /** Self-selected Discord presence mode (present on own profile). */
  presenceStatus?: PresenceMode;
  /** Viewer-visible resolved presence ("online" | "idle" | "dnd" | "offline"). */
  presence?: ResolvedPresence;
  /** Uploaded or remote banner image URL. */
  bannerImage?: string | null;
  /** Custom hex banner color (#RRGGBB). */
  bannerColor?: string | null;
  /** Primary hex color (#RRGGBB) for two-tone Discord card theming. */
  themePrimary?: string | null;
  /** Accent hex color (#RRGGBB) for two-tone Discord card theming. */
  themeAccent?: string | null;
  /** Selected Discord-style avatar decoration/ring identifier. */
  avatarDecoration?: AvatarDecorationId | string | null;
  emojiStatus?: string | null;
  profileStyle?: ProfileStyleConfig | null;
  quietHoursActive?: boolean;
  isContactOfTarget?: boolean;
  guestbookEntries?: ProfileGuestbookEntry[];
  groupProfile?: GroupMemberProfileOverride | null;
  /** Public Discord-style profile badges earned or enabled on this account. */
  badges?: ProfileBadgeId[];
  /** What the account has earned by use; others only receive earned tiers. */
  achievements?: ProfileAchievement[];
  /** Live Music / Game activities visible to the viewer. */
  activities?: ProfileActivity[];
  /** Private note written by the signed-in viewer about this user (never public). */
  viewerNote?: string | null;
  /** Count of shared groups & channels (viewer vs target). */
  mutualGroupsCount?: number;
  /** Count of mutual saved contacts (viewer vs target). */
  mutualContactsCount?: number;
  /** Pinned song showcase ("Profile Anthem"). */
  anthemTrack?: MusicTrack | null;
  /** Optional pinned playlist ID on own profile. */
  pinnedPlaylistId?: string | null;
  /** Resolved pinned playlist summary when visible to the viewer. */
  pinnedPlaylist?: ProfilePinnedPlaylist | null;
  /** Lifetime multiplayer W-L-D, ELO rating, and per-game Trophy Case. */
  gameStats?: ProfileGameStats;
  /** Free-text pronouns, shown as a badge next to the name. */
  pronouns?: string | null;
  /** A free-text location. */
  location?: string | null;
  /** A public website/link. */
  website?: string | null;
  phone?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  birthday?: string | null;
  personalChannelId?: string | null;
  personalChannel?: { id: string; name: string; image: string | null } | null;
  email?: string | null;
  /** Appearance + chat prefs — present on own profile. */
  prefs?: Record<string, unknown> | null;
  isOnline: boolean;
  lastSeen: string | null;
  createdAt: string;
  /** Is this the signed-in user themselves? */
  isSelf?: boolean;
  /** How many chats the viewer and this person are both in (mutual). Only on others. */
  sharedChatCount?: number;
  /** The viewer has blocked this person. Only present on other people's profiles. */
  blocked?: boolean;
  /**
   * This person has blocked the viewer. Presence and gated profile fields are
   * already withheld server-side when true; the flag lets the UI explain why
   * messaging is unavailable instead of failing silently.
   */
  blockedBy?: boolean;
  /** Privacy + notification preferences — present only on the *own* profile. */
  privacy?: UserPrivacy;
  notificationsEnabled?: boolean;
  twoStepEnabled?: boolean;
  /** Stored quiet-hours window, validated on read by lib/quiet-hours.ts. */
  quietHours?: unknown;
  /**
   * "member" | "curator" | "admin" | "owner". Presentation only — it exists so the
   * menu can decide whether to offer Staff & permissions, and every privileged
   * route re-reads the column from the database instead of trusting this.
   * Self only: the profile read that strangers use never selects it, because
   * publishing the operator list is publishing a target list (docs/MODERATION.md).
   * A rename from `string` to the real union, so a client cannot compare against a
   * role the ladder does not have and get a silently-false answer.
   */
  role?: PlatformRole;
}


/** Who can see your last-seen / online activity. */
export type PrivacyScope = "everyone" | "contacts" | "nobody";

export interface UserPrivacy {
  /** Controls both "last seen" and online status visibility. */
  lastSeen: PrivacyScope;
  /** Whether you send read receipts to others. */
  readReceipts: boolean;
}

export const DEFAULT_PRIVACY: UserPrivacy = {
  lastSeen: "everyone",
  readReceipts: true,
};

/**
 * One signed-in device/session belonging to the current user (for the Security
 * "active sessions" list). Dates are ISO-8601 strings over the wire.
 */
export interface ActiveSession {
  id: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  ipAddress: string | null;
  /** Raw User-Agent header. Parsed client-side for a friendly label. */
  userAgent: string | null;
  /** Whether this is the session the request is currently using. */
  isCurrent: boolean;
}

/** Active-session management result body. */
export type RevokeSessionResult = { ok: boolean; revokedCount?: number };

/** Human labels for the privacy scopes (used by the settings UI). */
export const PRIVACY_LABELS: Record<PrivacyScope, string> = {
  everyone: "Everyone",
  contacts: "My contacts",
  nobody: "Nobody",
};

/**
 * Snooze presets, in the order the row menu shows them (7.11).
 *
 * Two choices, not five: "an hour" and "tomorrow". Any more and the menu
 * becomes a time picker, which is a different feature with a different UI.
 */
export type SnoozePreset = "1h" | "tomorrow";

/**
 * The instant a preset ends, given now.
 *
 * "Tomorrow" is 09:00 local the next day, not now+24h: a snooze is about being
 * left alone until you are back at your desk, and 24 hours from 16:00 lands in
 * the middle of tomorrow afternoon. If it is already before 09:00 today, the
 * "next" 09:00 is today's — waking a chat in an hour would be worse than the
 * snooze doing nothing.
 */
export function snoozeUntil(preset: SnoozePreset, now: Date = new Date()): Date {
  if (preset === "1h") return new Date(now.getTime() + 60 * 60 * 1000);
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  next.setHours(9, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next;
}

/**
 * Is this chat quiet right now — muted outright, or snoozed and not yet awake?
 *
 * This is the one predicate the list row, the notification path and the tests
 * share, so "muted" cannot mean one thing in the UI and another in the code
 * that actually decides whether a phone buzzes.
 */
export function isChatQuiet(chat: Pick<ChatSummary, "isMuted" | "mutedUntil">, now: number): boolean {
  if (!chat.isMuted) return false;
  if (!chat.mutedUntil) return true;
  return new Date(chat.mutedUntil).getTime() > now;
}

export interface ChatSummary {
  id: string;
  type: string;
  /** Group name; null for direct chats, where `peer` carries the title. */
  name: string | null;
  image: string | null;
  lastMessageAt: string | null;
  createdAt: string;
  isPinned: boolean | null;
  /**
   * The user's 1-based position inside their own pinned section, or null.
   * Pinned chats sort by this (not by recency) once it is set.
   */
  pinnedOrder: number | null;
  isMuted: boolean | null;
  /**
   * When a snooze (7.11) lifts, ISO-8601 — null for an ordinary mute.
   *
   * A snooze is a mute with an end, so it rides on the same flag: `isMuted` is
   * true while the snooze runs, and this is what tells the row to say "until
   * 9:00" instead of "muted", and what the cleanup sweep looks at to lift it.
   */
  mutedUntil: string | null;
  isArchived: boolean | null;
  folder: string | null;
  /** How many people are in a group chat (including you). Null for direct chats. */
  memberCount: number | null;
  /** Who created this chat (owner of a group/channel). Null for DMs. */
  createdBy: string | null;
  /** Counterpart of a direct chat, or null for groups. */
  peer: ChatPeer | null;
  /**
   * Messages in this chat that arrived after the viewer's last read marker and
   * were not sent by them. Server-computed — the client must never derive this,
   * because it only holds the pages it has fetched.
   */
  unreadCount: number;
  /** The viewer's read marker for this chat (ISO-8601), or null if never read. */
  lastReadAt: string | null;
  /** A one-line preview of the most recent message, for the list subtitle. */
  lastMessage: ChatLastMessage | null;
  /**
   * The earliest read marker among the OTHER participants, ISO-8601.
   *
   * This is what powers the "seen" tick on your own messages: any message you
   * sent at or before this instant has been read by everyone else in the chat.
   * Null when nobody else has read anything, or when receipts are unavailable
   * (see `receiptsVisible`).
   *
   * Server-computed. One value per chat rather than a row per message, because
   * read state already lives on chat_participants.last_read_at — a per-message
   * receipts table would be a second copy of the same fact.
   */
  othersReadAt: string | null;
  /**
   * Whether read receipts may be shown in this chat at all.
   *
   * False when the viewer has switched receipts off (receipts are mutual: if you
   * will not report yours, you do not get to see other people's) or when a
   * counterpart has. Groups fall back to the strictest answer among members.
   */
  receiptsVisible: boolean;
}

/**
 * Enough of the newest message to render a chat-list subtitle without loading
 * the thread. Deliberately small: the list renders dozens of these.
 */
export interface ChatLastMessage {
  id: string;
  senderId: string;
  /** Null for media with no caption, or when the message was deleted. */
  content: string | null;
  /** text | photo | video | audio | voice | video_message | document */
  type: string;
  createdAt: string;
  deletedAt: string | null;
  /** Display name of the sender, for the "Name: message" prefix in groups. */
  senderName: string | null;
  /** True when the viewer sent it (renders as "You: …"). */
  isMine: boolean;
  /**
   * True when the newest message is timed media that nobody has opened yet.
   * Its caption/content is withheld until open, so the preview shows a typed
   * "Timed photo / video" label instead of leaking text.
   */
  isTimed?: boolean;
  /**
   * Chat-list / search label for a music share: "Title — Artist". Built once on
   * the server from the verified snapshot so the list never re-parses metadata.
   */
  musicLabel?: string | null;
  /**
   * Chat-list / push label for a game card: the engine's snapshot label
   * ("Tic-Tac-Toe"). Same reason as musicLabel — the card's identity travels
   * with the row instead of being re-read from metadata the list never loads.
   */
  gameLabel?: string | null;
}

/**
 * The subtitle text for a chat row: the last message, prefixed with who sent it
 * where that is useful.
 *
 * Media messages have no text to show, so they get a typed label ("Photo",
 * "Voice message") the way every messenger does. Kept here next to the other
 * formatting helpers so the list and any future search result render identically.
 */
export function lastMessagePreview(
  last: ChatLastMessage | null,
  chatType: string
): string | null {
  if (!last) return null;
  if (last.deletedAt) return "This message was deleted";

  // A secret chat's preview must never render its `content`: on the wire that
  // field is the ciphertext envelope, not the message. The list (and the push
  // preview that shares this helper) shows a fixed lock label instead, on every
  // device — the sender's own list included, because the plaintext lives only
  // in the opened chat.
  if (chatType === "secret") return SECRET_MESSAGE_PREVIEW;

  // A service notice already reads as a full sentence about the room ("Ana
  // added Ben"), so it is shown verbatim — never attributed to a sender, which
  // would produce nonsense like "You: You left the group".
  if (last.type === "system") {
    const notice = last.content?.replace(/\s+/g, " ").trim();
    return notice || null;
  }

  // An unopened timed message hides its caption until someone opens it; the
  // list still has to say SOMETHING, so it is labelled like the media it holds.
  if (last.isTimed && !last.content) {
    const timed = `Timed ${mediaLabel(last.type).toLowerCase()}`;
    return last.isMine ? `You: ${timed}` : timed;
  }

  // Markers are stripped and spoiler content is replaced, so a preview never
  // prints `**bold**` or leaks `||hidden||` onto a lock screen or chat-list row.
  // Music shares prefer the verified "🎵 Title — Artist" label over a bare type.
  const fxMatch = last.content?.trim().match(/^\[fx:(slam|loud|gentle|ink|laser|confetti)\]\s*/i);
  const strippedFxContent = fxMatch && last.content ? last.content.trim().slice(fxMatch[0].length) : last.content;
  const body =
    fxMatch && fxMatch[1].toLowerCase() === "ink"
      ? "✦ Invisible Ink message"
      : strippedFxContent?.trim()
        ? plainTextOf(strippedFxContent).replace(/\s+/g, " ").trim()
        : last.type === "music" && last.musicLabel
      ? `🎵 ${last.musicLabel}`
      : last.type === "music"
        ? "🎵 Music"
        : last.type === "game" && last.gameLabel
          ? `🎮 ${last.gameLabel}`
          : last.type === "game"
            ? "🎮 Game"
            : mediaLabel(last.type);
  if (!body) return null;

  // A DM has only one other person, so naming them adds nothing. Groups and
  // channels need the attribution.
  if (last.isMine) return `You: ${body}`;
  if (chatType === "direct") return body;
  const who = last.senderName?.trim();
  return who ? `${who}: ${body}` : body;
}

/** Human label for a message that carries no text of its own. */
export function mediaLabel(type: string): string {
  switch (type) {
    case "photo":
      return "Photo";
    case "video":
      return "Video";
    case "voice":
      return "Voice message";
    case "video_message":
      return "Video message";
    case "audio":
      return "Audio";
    case "document":
      return "Document";
    case "sticker":
      return "Sticker";
    case "gif":
      return "GIF";
    case "music":
      return "Music";
    // A poll's own text is the question, so the bubble shows it; these labels are
    // for the rows that quote it (a reply preview, a chat-list line, a push).
    case "poll":
      return "Poll";
    // A game card draws its own bubble; the label is for quotes, replies and
    // notifications, where only the row type is known.
    case "game":
      return "Game";
    case "location":
      return "Location";
    default:
      return "";
  }
}

/**
 * Badge text for an unread count. Counts stop being useful once they are large,
 * and an unbounded number breaks the row layout.
 */
export function unreadBadge(count: number): string {
  if (count <= 0) return "";
  return count > 99 ? "99+" : String(count);
}

/** A participant's permission level in a group or channel. */
export type GroupRole = "owner" | "admin" | "member";

/** One member of a group, with the user info needed to render them. */
export interface GroupMember {
  userId: string;
  username: string;
  name: string | null;
  displayName: string | null;
  image: string | null;
  bio?: string | null;
  avatarDecoration?: string | null;
  emojiStatus?: string | null;
  themePrimary?: string | null;
  themeAccent?: string | null;
  profileStyle?: ProfileStyleConfig | null;
  groupNickname?: string | null;
  groupAvatar?: string | null;
  /** owner | member */
  role: GroupRole;
  joinedAt: string;
}

/**
 * Group chat detail for the info screen. `members` is ordered with the owner
 * first, then by when they joined.
 */
/** A revocable invite link, as shown to a moderator managing the group. */
export interface ChatInvite {
  id: string;
  code: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  maxUses: number | null;
  uses: number;
  revokedAt: string | null;
}

/** What someone sees about a group before accepting its invite. */
export interface InvitePreview {
  chatId: string;
  name: string;
  image: string | null;
  description: string | null;
  memberCount: number;
  alreadyMember: boolean;
}

export interface GroupDetail {
  id: string;
  name: string;
  image: string | null;
  description: string | null;
  createdBy: string;
  createdAt: string;
  myRole: GroupRole;
  members: GroupMember[];
  /** Only owner/admins may post (groups only; false for channels). */
  onlyAdminsPost?: boolean;
  /** Ordinary members may also change name, photo, description and membership. */
  allowMembersEdit?: boolean;
  /** Channels only: listed in the discovery directory and open to anyone. */
  isPublic?: boolean;
}

/** A full group chat title used by the empty-state / header before detail loads. */
export const GROUP_TYPE = "group";
export const DIRECT_TYPE = "direct";
export const CHANNEL_TYPE = "channel";

/** The chat "kind" a person can create (channels broadcast; groups converse). */
export type ChatKind = "group" | "channel";

/** A public channel shown in the discovery directory (channels you can join). */
export interface ChannelDirectoryEntry {
  id: string;
  name: string;
  image: string | null;
  description: string | null;
  memberCount: number;
  createdAt: string;
  ownerUsername: string | null;
  ownerDisplayName: string | null;
}

/** Broadcast channel: how many people follow it (including the owner). */
export type ChannelKind = "channel";

/**
 * Who can post in a chat. In groups any member can message; in broadcast
 * channels only the owner can.
 */
export function canPostInChat(
  type: string | null | undefined,
  isOwner: boolean
): boolean {
  if (type === CHANNEL_TYPE) return isOwner;
  return true;
}

export interface MessageReactionSummary {
  emoji: string;
  count: number;
  reactedByMe: boolean;
  isSuper?: boolean;
}

export interface MessageReplyPreview {
  id: string;
  senderId: string;
  senderName: string | null;
  senderUsername: string | null;
  content: string | null;
  deletedAt: string | null;
  /** Message type so a reply quote can label media (music, photo, …) without content. */
  type?: string | null;
  /** Verified "Title — Artist" when the quoted message is a music share. */
  musicLabel?: string | null;
  /** The quoted message is a secret envelope this device could not open. */
  secretLocked?: boolean;
  /** First attachment's URL and mime type, for the quote's thumbnail. */
  thumbUrl?: string | null;
  thumbMime?: string | null;
}

/**
 * One media/file object attached to a message. Only metadata — the bytes live in
 * object storage (cloud, or the local backend in dev), never in the database.
 */
export interface MessageAttachment {
  id: string;
  /** photo | video | audio | voice | video_message | document */
  type: string;
  url: string;
  key: string | null;
  filename: string | null;
  size: number | null;
  mimeType: string | null;
  width: number | null;
  height: number | null;
  /** Playback length in milliseconds (audio/video). */
  duration: number | null;
  /**
   * Generated thumbnail URL and dominant colour (DESIGN_BACKLOG 6.5) — rows
   * render the thumb over the colour instead of downloading the original.
   * Null on legacy rows and non-images: render falls back to `url`.
   */
  thumbUrl: string | null;
  dominantColor: string | null;
  /**
   * End-to-end encryption marker: present (and required) on a secret chat's
   * attachment, null everywhere else. It carries the nonce and the ciphertext
   * length a recipient needs in order to download and decrypt the bytes — see
   * lib/secret-attachment.ts. It is public by design: the server cannot read the
   * file, and this is how it knows the file WAS encrypted.
   */
  enc?: { v: number; iv: string; len: number; e?: string; n?: number } | null;
}

/** Short label used when an attachment is quoted or previewed without a caption. */
export function attachmentLabel(a: Pick<MessageAttachment, "type" | "filename" | "mimeType">): string {
  switch (a.type) {
    case "photo": return "Photo";
    case "video": return "Video";
    case "video_message": return "Video message";
    case "voice": return "Voice message";
    case "sticker": return "Sticker";
    case "gif": return "GIF";
    case "audio": return a.filename || "Audio";
    default: return a.filename || "File";
  }
}

/** One page of a thread: the root, its newest replies first-in-order, and the total. */
export interface ThreadPage {
  root: MessageRow;
  /** Oldest-first, so the panel can render it like any other run of messages. */
  replies: MessageRow[];
  /** Every reply, deleted ones aside — larger than `replies.length` when there is an older page. */
  total: number;
}

export interface MessageRow {
  id: string;
  chatId: string;
  senderId: string;
  /** Caption text (text messages store the body here; media stores optional caption). */
  content: string | null;
  /**
   * Set client-side when a decrypted row turned out to be a secret group's key
   * rather than something a person wrote. The key is absorbed on the way through
   * and the row is dropped from the list: nobody sent a message, so nothing should
   * appear, and the payload is key material that has no business sitting in a
   * render cache beside real messages.
   *
   * Never set by the server — the server cannot tell, because it cannot read it.
   */
  secretKeyMessage?: boolean;
  /**
   * Set client-side when this row is a secret-chat envelope this device could
   * not open — sealed for another device, or for a key pair this device no longer
   * holds. `content` is null whenever this is set, so nothing prints the envelope;
   * the bubble shows a locked line instead (see MessageList).
   */
  secretLocked?: boolean;
  /** text | photo | video | audio | voice | video_message | document */
  type: string;
  replyToId: string | null;
  /**
   * The thread's root when this row is a reply inside a thread, else null. Threads
   * are flat: this never points at another reply, only at the message that opened
   * the thread (and see `promoteThreadReplies` for what happens if that row dies).
   */
  parentMessageId: string | null;
  /**
   * Replies to this message, as the chat line sees it. Computed from the votes of
   * the moment, never stored — a denormalised counter would need a trigger and would
   * drift the first time a reply was deleted.
   */
  threadReplyCount: number;
  replyTo: MessageReplyPreview | null;
  reactions: MessageReactionSummary[];
  attachments: MessageAttachment[];
  editedAt: string | null;
  deletedAt: string | null;
  /** Set when this message is pinned to the top of its chat (ISO-8601). */
  pinnedAt: string | null;
  /** Original author id when this message is a forwarded copy, else null. */
  forwardedFrom: string | null;
  /** Original author's display name, snapshotted when it was forwarded. */
  forwardedFromName: string | null;
  /**
   * Whether this is a forwarded copy at all. Distinct from `forwardedFrom`,
   * which the original author's privacy scope can withhold: an unattributed
   * forward still has to be labelled as a forward rather than passed off as the
   * sender's own words.
   */
  isForwarded: boolean;
  createdAt: string;
  /**
   * Timed / self-destructing media: how long the content stays viewable after
   * it is opened. Null on ordinary messages.
   */
  timedSeconds: number | null;
  /**
   * Structured extras the bubble renders: `{ poll: { id, options, allowMultiple } }`,
   * `{ location: { latitude, longitude, label } }`. Deliberately opaque to the
   * server's query layer — a client that invents a shape gets a bubble it cannot
   * render, not a privileged row.
   */
  metadata?: Record<string, unknown> | null;
  /**
   * When the first RECIPIENT opened a timed message (server-stamped). Until
   * this is set, media servers withhold the attachment bytes from every reader
   * except the sender; after `timedSeconds` from it, the message is removed
   * entirely. The sender's own reads never set it — the countdown belongs to
   * the person it was sent to.
   */
  timedOpenedAt: string | null;
  senderUsername: string | null;
  senderName: string | null;
  senderImage: string | null;
  senderEmojiStatus?: string | null;
  senderProfileStyle?: ProfileStyleConfig | null;
  senderDecoration?: string | null;
  /**
   * Client-only flags for optimistic rows. A message you just sent is spliced
   * into the thread immediately (so it appears the instant you hit send) and
   * replaced by the server's row when it lands. Neither flag is ever sent by
   * the API — they only ever exist in the React Query cache.
   */
  pending?: boolean;
  /** Sending failed; the row stays visible and can be retried or discarded. */
  failed?: boolean;
  /**
   * The idempotency key of the send attempt that produced this row
   * (db/schema.ts → messages.client_key).
   *
   * Unlike `pending`/`failed` this DOES come back from the API — but only to the
   * sender, and only for rows they wrote. It is what makes retrying a failed send
   * safe (the same key returns the row the first attempt created) and what lets a
   * poll reconcile an optimistic row into a delivered one instead of showing both.
   */
  clientKey?: string | null;
  /**
   * How many people have seen this post. Channels only — null everywhere else,
   * where per-message view tracking would be surveillance rather than a feature.
   */
  viewCount?: number | null;
}

/** Id prefix for optimistic rows that have no server id yet. */
export const TEMP_ID_PREFIX = "temp-";

/** Is this a client-side optimistic row (no server id yet)? */
export function isTempId(id: string): boolean {
  return typeof id === "string" && id.startsWith(TEMP_ID_PREFIX);
}

/** A human-friendly one-line description of a message (for reply quotes etc). */
export function messageKindLabel(m: {
  type: string;
  content: string | null;
  attachments?: MessageAttachment[];
}): string {
  const first = m.attachments?.[0];
  if (m.type === "text") return m.content || "Message";
  if (first) {
    const label = attachmentLabel(first);
    return m.content ? `${label}: ${m.content}` : label;
  }
  return m.content || "Message";
}

export interface UserSummary {
  id: string;
  username: string;
  name: string | null;
  displayName: string | null;
  image: string | null;
  bio?: string | null;
}

/** Best available title for a chat. */
export function chatTitle(chat: Pick<ChatSummary, "name" | "peer">): string {
  if (chat.name) return chat.name;
  if (chat.peer) {
    return chat.peer.displayName || chat.peer.name || `@${chat.peer.username}`;
  }
  return "Conversation";
}

/** Best available display name for a user. */
export function userLabel(user: Pick<UserSummary, "name" | "displayName" | "username">): string {
  return user.displayName || user.name || `@${user.username}`;
}

/**
 * One member of a group, as seen from the "who has read this" panel.
 *
 * Lives here rather than beside the query so the client can type the API
 * response without importing the server module that produces it.
 */
export type ReadByPerson = {
  id: string;
  /** Display label, already resolved through the same precedence as everywhere else. */
  name: string;
  username: string | null;
  image: string | null;
  /** Their read marker as ISO, or null when it is unknown or has not happened. */
  readAt: string | null;
};

export type ReadByResult = {
  /** False when the viewer has receipts off — mutuality, as with the tick. */
  visible: boolean;
  /** Only the people who have actually seen it, most recent first. */
  read: ReadByPerson[];
  /** Every other member, so the header can say "3 of 12" without a roster. */
  totalOthers: number;
};

/** Initials for an avatar fallback, from a display name or @username. */
export function initials(label: string): string {
  const cleaned = label.replace(/^@/, "").trim();
  if (!cleaned) return "?";
  const parts = cleaned.split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Append messages, skipping ids already present.
 *
 * The dedupe is load-bearing, not just tidy: rows written before createMessage
 * started setting an explicit millisecond timestamp carry microsecond precision
 * in Postgres, which the Node driver truncates when it hands back a JS Date. A
 * cursor built from that truncated value compares *before* the stored row, so the
 * keyset query can return a message the client already has. Dropping known ids
 * makes that harmless.
 *
 * Returns the original array reference when nothing was added, so React Query's
 * structural sharing sees no change and skips a re-render.
 */
export function mergeMessages(existing: MessageRow[], incoming: MessageRow[]): MessageRow[] {
  if (incoming.length === 0) return existing;

  // A server row whose clientKey matches an optimistic row IS that row: the send
  // succeeded and the response died on the way back. Without this the user would
  // keep their failed bubble *and* gain the delivered one — the same message shown
  // twice until something else evicts the temp row.
  // Matched by sender AND key, not by key alone: the key is only meaningful inside
  // one person's own attempt stream, so somebody else's row can never evict an
  // optimistic one of mine (a uuid collision is not the reason — the semantics are).
  const landed = new Set<string>();
  for (const m of incoming) if (m.clientKey) landed.add(`${m.senderId}\u0000${m.clientKey}`);
  const kept = landed.size
    ? existing.filter((m) => !(isTempId(m.id) && m.clientKey && landed.has(`${m.senderId}\u0000${m.clientKey}`)))
    : existing;

  const byId = new Map(kept.map((m) => [m.id, m]));
  let changed = kept.length !== existing.length;
  for (const message of incoming) {
    const current = byId.get(message.id);
    if (!current) {
      byId.set(message.id, message);
      changed = true;
      continue;
    }

    // Polling and mutations can return existing rows with changed metadata
    // (edits, deletes, reactions). Replace only when the row actually changed
    // so React Query can still skip no-op renders.
    if (JSON.stringify(current) !== JSON.stringify(message)) {
      byId.set(message.id, message);
      changed = true;
    }
  }
  return changed ? Array.from(byId.values()) : existing;
}

/**
 * Human "last seen" phrasing, Telegram-style ("last seen recently",
 * "last seen 5 minutes ago", "last seen yesterday at 14:03"…).
 */
export function lastSeenText(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return null;
  const diffSec = Math.max(0, Math.round((now - then) / 1000));

  const prefix = "last seen ";
  if (diffSec < 30) return prefix + "now";
  if (diffSec < 3600) {
    const m = Math.max(1, Math.round(diffSec / 60));
    return prefix + `${m} ${m === 1 ? "minute" : "minutes"} ago`;
  }
  const d = new Date(then);
  const nowD = new Date(now);
  const sameDay = d.toDateString() === nowD.toDateString();
  if (sameDay) {
    const h = Math.floor(diffSec / 3600);
    return prefix + `${h} ${h === 1 ? "hour" : "hours"} ago`;
  }
  const yesterday = new Date(now - 86_400_000);
  if (d.toDateString() === yesterday.toDateString()) {
    return prefix + `yesterday at ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
  }
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return prefix + `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} at ${time}`;
}

/** Short relative label for chat headers ("online", "last seen 5m ago"). */
export function presenceLabel(
  peer: { isOnline: boolean; lastSeen?: string | null },
  now = Date.now()
): { text: string; online: boolean } {
  if (peer.isOnline) return { text: "online", online: true };
  if (peer.lastSeen) {
    const diffSec = Math.round((now - new Date(peer.lastSeen).getTime()) / 1000);
    if (diffSec < 60) return { text: "recently", online: false };
    if (diffSec < 3600) return { text: `${Math.max(1, Math.round(diffSec / 60))}m ago`, online: false };
    if (diffSec < 86_400) {
      const h = Math.floor(diffSec / 3600);
      return { text: `${h}h ago`, online: false };
    }
    return { text: new Date(peer.lastSeen).toLocaleDateString(undefined, { month: "short", day: "numeric" }), online: false };
  }
  return { text: "offline", online: false };
}

/** Compact relative timestamp for chat lists and message bubbles. */
export function formatWhen(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";

  const diffSec = Math.round((now - then) / 1000);
  if (diffSec < 60) return "now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;

  const d = new Date(then);
  const today = new Date(now);
  const sameDay = d.toDateString() === today.toDateString();
  if (sameDay) {
    return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }

  const yesterday = new Date(now - 86_400_000);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";

  const sameYear = d.getFullYear() === today.getFullYear();
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/* ── poll + pin: the two shapes stored in messages.metadata ───────────────────
 *
 * WHY PARSED IN A SHARED MODULE — the server writes these objects, the bubble
 * reads them, and a verification harness has to prove both agree. A `metadata.poll`
 * object that only the writer understands is a bug that surfaces as "the poll
 * never renders" in a browser, which is the least pleasant place to debug it.
 *
 * Both readers are defensive by design: they return null for anything malformed,
 * including a row written by a client that invented its own shape. A bubble that
 * disappears is a display bug; a bubble that trusts `metadata` for authorization
 * (who may vote, which chat a pin is in) would be a security bug — which is why
 * neither type carries a chat id, a user id, or a vote count.
 */

/** What the bubble needs in order to ask the server about a poll. */
export interface PollRef {
  pollId: string;
  options: { index: number; label: string }[];
  allowMultiple: boolean;
  /**
   * The question, which lives in `messages.content` rather than in the metadata:
   * one copy of a string, always. It is part of the ref so a bubble can be painted
   * from the row alone, before (or without) its tally query answering.
   */
  question: string | null;
}

/**
 * What the card needs in order to ask the server about a game.
 *
 * The same display-trust rule as PollRef: `label` and `icon` are the SERVER's
 * snapshot (minted from the live registry when the invite was created), so a
 * card reads correctly even for a retired kind — but they authorize nothing.
 * Membership, turn and board all come from the game's own query.
 */
export interface GameRef {
  gameId: string;
  kind: string;
  label: string | null;
  icon: string | null;
}

/** A pin drop. The coordinate pair is the whole payload; nothing else is stored. */
export interface LocationPin {
  latitude: number;
  longitude: number;
  label: string | null;
}

export function pollRefFromMessage(
  message: { type: string; metadata?: unknown; content?: string | null }
): PollRef | null {
  if (message.type !== "poll") return null;
  const raw = (message.metadata as { poll?: unknown } | null | undefined)?.poll;
  if (!raw || typeof raw !== "object") return null;
  const poll = raw as { id?: unknown; options?: unknown; allowMultiple?: unknown };
  if (typeof poll.id !== "string" || !Array.isArray(poll.options)) return null;
  const options = poll.options
    .map((option, position) => {
      const item = option as { index?: unknown; label?: unknown };
      const label = typeof item?.label === "string" ? item.label : null;
      if (!label) return null;
      return { index: typeof item.index === "number" ? item.index : position, label };
    })
    .filter((option): option is { index: number; label: string } => option !== null);
  if (options.length < 2) return null;
  const content = (message as { content?: unknown }).content;
  return {
    pollId: poll.id,
    options,
    allowMultiple: poll.allowMultiple === true,
    question: typeof content === "string" && content.trim() ? content.trim() : null,
  };
}

/**
 * The game a card message anchors, or null when the row cannot name one.
 * Malformed metadata falls through to the ordinary-bubble path (which shows
 * "Game"), exactly like a poll whose options failed to parse.
 */
export function gameRefFromMessage(
  message: { type: string; metadata?: unknown }
): GameRef | null {
  if (message.type !== "game") return null;
  const raw = (message.metadata as { game?: unknown } | null | undefined)?.game;
  if (!raw || typeof raw !== "object") return null;
  const game = raw as { id?: unknown; kind?: unknown; label?: unknown; icon?: unknown };
  if (typeof game.id !== "string" || typeof game.kind !== "string") return null;
  return {
    gameId: game.id,
    kind: game.kind,
    label: typeof game.label === "string" ? game.label : null,
    icon: typeof game.icon === "string" ? game.icon : null,
  };
}

export function locationFromMessage(message: { type: string; metadata?: unknown }): LocationPin | null {
  if (message.type !== "location") return null;
  const raw = (message.metadata as { location?: unknown } | null | undefined)?.location;
  if (!raw || typeof raw !== "object") return null;
  const pin = raw as { latitude?: unknown; longitude?: unknown; label?: unknown };
  const { latitude, longitude } = pin;
  if (typeof latitude !== "number" || typeof longitude !== "number") return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return {
    latitude,
    longitude,
    label: typeof pin.label === "string" && pin.label.trim() ? pin.label.trim().slice(0, 120) : null,
  };
}

/**
 * A map link the reader's own browser opens — no tile server, no API key, and no
 * request from our server in between. OSM needs nothing to render a marker at a
 * coordinate, which is exactly what a shared pin is.
 */
export function mapLinkFor(pin: Pick<LocationPin, "latitude" | "longitude">): string {
  const lat = pin.latitude.toFixed(6);
  const lon = pin.longitude.toFixed(6);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`;
}

/** The bubble's own label, shared with the chat-list preview. */
export function locationLabel(pin: LocationPin): string {
  return pin.label ?? `${pin.latitude.toFixed(3)}, ${pin.longitude.toFixed(3)}`;
}

/** Normalized music share from a message row's metadata.music snapshot. */
export type MusicShare = {
  provider: "itunes" | "archive" | "jamendo" | "matchat";
  trackId: string;
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string;
  previewUrl?: string;
  sourceUrl?: string;
  durationMs?: number;
  license?: string;
  attribution?: string;
  /** Soft invite — play locally; no shared transport. */
  listenInvite?: boolean;
  /** Shareable 15–30s Hook Card window. */
  clipStartMs?: number;
  clipEndMs?: number;
  /** Wrapped Song Dedication card. */
  dedication?: {
    style: "vinyl" | "cassette" | "gift";
    note?: string;
  };
};

export function musicFromMessage(message: {
  type: string;
  metadata?: unknown;
}): MusicShare | null {
  if (message.type !== "music") return null;
  const raw = (message.metadata as { music?: unknown } | null | undefined)?.music;
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  const provider = m.provider;
  if (
    provider !== "itunes" &&
    provider !== "archive" &&
    provider !== "jamendo" &&
    provider !== "matchat"
  ) {
    return null;
  }
  const trackId = typeof m.trackId === "string" ? m.trackId.trim().slice(0, 64) : "";
  const title = typeof m.title === "string" ? m.title.trim().slice(0, 200) : "";
  const artist = typeof m.artist === "string" ? m.artist.trim().slice(0, 200) : "";
  if (!trackId || !title || !artist) return null;
  const num = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 86_400_000 ? Math.round(v) : undefined;
  const str = (v: unknown, max: number) =>
    typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;
  return {
    provider,
    trackId,
    title,
    artist,
    album: str(m.album, 200),
    artworkUrl: str(m.artworkUrl, 2000),
    previewUrl: str(m.previewUrl, 2000),
    sourceUrl: str(m.sourceUrl, 2000),
    durationMs: num(m.durationMs),
    license: str(m.license, 80),
    attribution: str(m.attribution, 120),
    listenInvite: m.listenInvite === true ? true : undefined,
    clipStartMs: num(m.clipStartMs),
    clipEndMs: num(m.clipEndMs),
    dedication: (() => {
      if (!m.dedication || typeof m.dedication !== "object") return undefined;
      const d = m.dedication as Record<string, unknown>;
      if (d.style !== "vinyl" && d.style !== "cassette" && d.style !== "gift") return undefined;
      return {
        style: d.style,
        note: str(d.note, 220),
      };
    })(),
  };
}

/** Chat-list / search caption for a music share. */
export function musicLabel(share: Pick<MusicShare, "title" | "artist">): string {
  return `${share.title} — ${share.artist}`;
}
