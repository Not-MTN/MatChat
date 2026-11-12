import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  chatParticipants,
  chats,
  contacts,
  gamePlayers,
  games,
  listeningSessions,
  musicPlaylistSongs,
  musicPlaylists,
  musicSongs,
  userProfileNotes,
  users,
} from "@/db/schema";
import { musicTrackSchema, type MusicTrack } from "@/lib/music/track-schema";
import { premiumAvatarDecoration } from "@/lib/premium-sql";
import {
  isStatusActive,
  isValidHexColor,
  normalizePresenceMode,
  type MutualContactSummary,
  type MutualGroupSummary,
  type ProfileActivity,
  type ProfileBadgeId,
  type ProfileGameBreakdown,
  type ProfileGameStats,
  type ProfilePinnedPlaylist,
  type ResolvedPresence,
} from "@/lib/discord-profile";
import {
  blockedUserIds,
  fieldVisible,
  getBlockRelation,
  isPresenceOnline,
  parsePrivacySettings,
  revealActivity,
} from "@/lib/privacy-queries";

const GAME_TITLES: Record<string, string> = {
  chess: "Chess",
  backgammon: "Backgammon",
  connect4: "Connect Four",
  eightball: "8-Ball Pool",
  estates: "MatChat Estates",
  uno: "UNO Party",
  uno2: "UNO Duel",
  tictactoe: "Tic-Tac-Toe",
  checkers: "Checkers",
  battleship: "Battleship",
  reversi: "Reversi",
};

function formatGameTitle(kind: string): string {
  return GAME_TITLES[kind] ?? kind.charAt(0).toUpperCase() + kind.slice(1);
}

export function resolveEffectivePresence(input: {
  presenceStatus?: string | null;
  lastSeen?: Date | string | null;
  revealed: boolean;
  isSelf?: boolean;
  now?: number;
}): { isOnline: boolean; presence: ResolvedPresence } {
  const mode = normalizePresenceMode(input.presenceStatus);
  const active = isPresenceOnline(input.lastSeen, input.now);

  if (!input.isSelf && (!input.revealed || mode === "invisible")) {
    return { isOnline: false, presence: "offline" };
  }
  if (!active) {
    return { isOnline: false, presence: "offline" };
  }
  if (mode === "invisible") {
    return { isOnline: false, presence: "offline" };
  }
  if (mode === "idle") {
    return { isOnline: true, presence: "idle" };
  }
  if (mode === "dnd") {
    return { isOnline: true, presence: "dnd" };
  }
  return { isOnline: true, presence: "online" };
}

export function resolveActiveCustomStatus(row: {
  status?: string | null;
  statusEmoji?: string | null;
  statusExpiresAt?: Date | string | null;
}) {
  if (!isStatusActive(row.statusExpiresAt)) {
    return { status: null, statusEmoji: null, statusExpiresAt: null };
  }
  const status = row.status?.trim() || null;
  const statusEmoji = row.statusEmoji?.trim() || null;
  if (!status && !statusEmoji) {
    return { status: null, statusEmoji: null, statusExpiresAt: null };
  }
  const expiresIso =
    row.statusExpiresAt instanceof Date
      ? row.statusExpiresAt.toISOString()
      : typeof row.statusExpiresAt === "string"
        ? row.statusExpiresAt
        : null;
  return { status, statusEmoji, statusExpiresAt: expiresIso };
}

function computeEloTier(
  played: number,
  elo: number
): ProfileGameStats["tier"] {
  if (played === 0) return "Unranked";
  if (elo >= 1450) return "Grandmaster";
  if (elo >= 1260) return "Diamond";
  if (elo >= 1120) return "Gold";
  if (elo >= 1020) return "Silver";
  return "Bronze";
}

/**
 * Resolve public Discord-style badges, live activities (Music + Games), game
 * Trophy Case stats, and pinned playlist showcase for a profile.
 */
export async function loadDiscordProfileExtras(
  db: Db,
  targetUserId: string,
  viewerId: string,
  options: {
    isSelf: boolean;
    includeActivities: boolean;
    blockedBy: boolean;
    hasCustomStyle: boolean;
    /** Premium is live for the target (already decided in SQL — see lib/premium-sql.ts). */
    isPremium: boolean;
    hasPersonalChannel: boolean;
    activeListeningRaw?: unknown;
    anthemTrackRaw?: unknown;
    pinnedPlaylistId?: string | null;
  }
): Promise<{
  badges: ProfileBadgeId[];
  activities: ProfileActivity[];
  viewerNote: string | null;
  mutualGroupsCount: number;
  mutualContactsCount: number;
  anthemTrack: MusicTrack | null;
  pinnedPlaylist: ProfilePinnedPlaylist | null;
  gameStats: ProfileGameStats;
}> {
  const nowMs = Date.now();

  const [listeningRows, gameRows, noteRows, mutualCounts, pinnedPlaylist] = await Promise.all([
    db
      .select({
        track: listeningSessions.track,
        playing: listeningSessions.playing,
        positionMs: listeningSessions.positionMs,
        updatedAt: listeningSessions.updatedAt,
        expiresAt: listeningSessions.expiresAt,
      })
      .from(listeningSessions)
      .where(eq(listeningSessions.hostId, targetUserId))
      .orderBy(desc(listeningSessions.updatedAt))
      .limit(3),
    db
      .select({
        gameId: games.id,
        kind: games.kind,
        status: games.status,
        winnerUserId: games.winnerUserId,
        startedAt: games.startedAt,
        updatedAt: games.updatedAt,
      })
      .from(gamePlayers)
      .innerJoin(games, eq(games.id, gamePlayers.gameId))
      .where(eq(gamePlayers.userId, targetUserId)),
    options.isSelf
      ? Promise.resolve([] as { note: string }[])
      : db
          .select({ note: userProfileNotes.note })
          .from(userProfileNotes)
          .where(
            and(
              eq(userProfileNotes.authorId, viewerId),
              eq(userProfileNotes.targetUserId, targetUserId)
            )
          )
          .limit(1),
    options.isSelf || options.blockedBy
      ? Promise.resolve({ mutualGroupsCount: 0, mutualContactsCount: 0 })
      : countMutuals(db, targetUserId, viewerId),
    !options.blockedBy && options.pinnedPlaylistId
      ? resolvePinnedPlaylist(db, options.pinnedPlaylistId, viewerId)
      : Promise.resolve(null),
  ]);

  const parsedAnthem =
    !options.blockedBy && options.anthemTrackRaw
      ? musicTrackSchema.safeParse(options.anthemTrackRaw)
      : null;
  const anthemTrack = parsedAnthem?.success ? parsedAnthem.data : null;

  const badges: ProfileBadgeId[] = ["early_pioneer"];
  if (options.hasPersonalChannel) {
    badges.push("channel_creator");
  }
  if (listeningRows.length > 0 || anthemTrack) {
    badges.push("music_lover");
  }

  let finishedGames = 0;
  let wonGames = 0;
  let lostGames = 0;
  let drawnGames = 0;
  let elo = 1000;
  const perGame = new Map<string, ProfileGameBreakdown>();
  const activeGames: typeof gameRows = [];

  for (const g of gameRows) {
    if (g.status === "finished") {
      finishedGames += 1;
      const entry = perGame.get(g.kind) ?? {
        kind: g.kind,
        title: formatGameTitle(g.kind),
        played: 0,
        wins: 0,
        losses: 0,
        draws: 0,
      };
      entry.played += 1;
      if (g.winnerUserId === targetUserId) {
        wonGames += 1;
        entry.wins += 1;
        elo += 24;
      } else if (!g.winnerUserId) {
        drawnGames += 1;
        entry.draws += 1;
        elo += 4;
      } else {
        lostGames += 1;
        entry.losses += 1;
        elo = Math.max(800, elo - 18);
      }
      perGame.set(g.kind, entry);
    } else if (g.status === "active") {
      activeGames.push(g);
    }
  }
  if (wonGames >= 3) {
    badges.push("game_champion");
  } else if (finishedGames >= 1) {
    badges.push("game_contender");
  }
  if (options.hasCustomStyle) {
    badges.push("nitro_styled");
  }
  if (options.isPremium) {
    badges.push("premium");
  }

  const gameStats: ProfileGameStats = {
    played: finishedGames,
    wins: wonGames,
    losses: lostGames,
    draws: drawnGames,
    winRate: finishedGames > 0 ? Math.round((wonGames / finishedGames) * 100) : 0,
    eloRating: elo,
    tier: computeEloTier(finishedGames, elo),
    byGame: [...perGame.values()].sort((a, b) => b.wins - a.wins || b.played - a.played),
  };

  const activities: ProfileActivity[] = [];
  if (options.includeActivities) {
    let addedListening = false;

    // 1. Check solo/profile-wide activeListening broadcast first if fresh
    if (options.activeListeningRaw && typeof options.activeListeningRaw === "object") {
      const raw = options.activeListeningRaw as Record<string, unknown>;
      const expiresAtMs =
        typeof raw.expiresAt === "string" ? Date.parse(raw.expiresAt) : 0;
      const playing = raw.playing === true;
      if (playing && expiresAtMs > nowMs) {
        const parsedTrack = musicTrackSchema.safeParse(raw.track);
        if (parsedTrack.success) {
          const t = parsedTrack.data;
          activities.push({
            type: "listening",
            title: t.title,
            subtitle: t.artist ? `by ${t.artist}` : null,
            detail: t.album ? `on ${t.album}` : "Listening on MatChat Music",
            imageUrl: t.artworkUrl ?? null,
            startedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
            updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
            positionMs: typeof raw.positionMs === "number" ? raw.positionMs : 0,
            track: t,
          });
          addedListening = true;
        }
      }
    }

    // 2. Fallback to chat-scoped listeningSessions
    if (!addedListening) {
      for (const s of listeningRows) {
        if (!s.playing || s.expiresAt.getTime() <= nowMs) continue;
        const parsedTrack = musicTrackSchema.safeParse(s.track);
        const trackObj = (s.track ?? {}) as Record<string, unknown>;
        const title = parsedTrack.success
          ? parsedTrack.data.title
          : typeof trackObj.title === "string"
            ? trackObj.title
            : null;
        if (!title) continue;
        const artist = parsedTrack.success
          ? parsedTrack.data.artist
          : typeof trackObj.artist === "string"
            ? trackObj.artist
            : null;
        const album = parsedTrack.success
          ? parsedTrack.data.album
          : typeof trackObj.album === "string"
            ? trackObj.album
            : null;
        const cover = parsedTrack.success
          ? parsedTrack.data.artworkUrl ?? null
          : typeof trackObj.coverUrl === "string"
            ? trackObj.coverUrl
            : typeof trackObj.artworkUrl === "string"
              ? trackObj.artworkUrl
              : null;
        activities.push({
          type: "listening",
          title,
          subtitle: artist ? `by ${artist}` : null,
          detail: album ? `on ${album}` : "Listening on MatChat Music",
          imageUrl: cover,
          startedAt: s.updatedAt?.toISOString() ?? null,
          updatedAt: s.updatedAt?.toISOString() ?? null,
          positionMs: s.positionMs,
          track: parsedTrack.success ? parsedTrack.data : null,
        });
        break;
      }
    }

    activeGames.sort(
      (a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0)
    );
    for (const g of activeGames.slice(0, 2)) {
      activities.push({
        type: "playing",
        title: formatGameTitle(g.kind),
        subtitle: "In an active match",
        detail: "MatChat Games",
        startedAt: (g.startedAt ?? g.updatedAt)?.toISOString() ?? null,
        gameId: g.gameId,
      });
    }
  }

  return {
    badges,
    activities,
    viewerNote: noteRows[0]?.note ?? null,
    mutualGroupsCount: mutualCounts.mutualGroupsCount,
    mutualContactsCount: mutualCounts.mutualContactsCount,
    anthemTrack,
    pinnedPlaylist,
    gameStats,
  };
}

async function resolvePinnedPlaylist(
  db: Db,
  playlistId: string,
  viewerId: string
): Promise<ProfilePinnedPlaylist | null> {
  if (!/^[0-9a-f-]{36}$/i.test(playlistId)) return null;
  const [row] = await db
    .select()
    .from(musicPlaylists)
    .where(eq(musicPlaylists.id, playlistId))
    .limit(1);
  if (!row) return null;
  if (row.visibility === "private" && row.createdBy !== viewerId) return null;

  const [countRow, firstCover] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(musicPlaylistSongs)
      .where(eq(musicPlaylistSongs.playlistId, playlistId)),
    db
      .select({ artworkUrl: musicSongs.artworkUrl })
      .from(musicPlaylistSongs)
      .innerJoin(musicSongs, eq(musicSongs.id, musicPlaylistSongs.songId))
      .where(eq(musicPlaylistSongs.playlistId, playlistId))
      .limit(1),
  ]);

  return {
    id: row.id,
    title: row.title,
    description: row.description ?? null,
    songCount: Number(countRow[0]?.count ?? 0),
    coverUrl: row.coverUrl || firstCover[0]?.artworkUrl || null,
  };
}

async function countMutuals(
  db: Db,
  targetUserId: string,
  viewerId: string
): Promise<{ mutualGroupsCount: number; mutualContactsCount: number }> {
  const [viewerChats, targetChats, viewerContacts, targetContacts, blocked] = await Promise.all([
    db
      .select({ chatId: chatParticipants.chatId })
      .from(chatParticipants)
      .where(eq(chatParticipants.userId, viewerId)),
    db
      .select({ chatId: chatParticipants.chatId })
      .from(chatParticipants)
      .where(eq(chatParticipants.userId, targetUserId)),
    db
      .select({ contactUserId: contacts.contactUserId })
      .from(contacts)
      .where(eq(contacts.ownerUserId, viewerId)),
    db
      .select({ contactUserId: contacts.contactUserId })
      .from(contacts)
      .where(eq(contacts.ownerUserId, targetUserId)),
    blockedUserIds(db, viewerId),
  ]);

  const targetChatSet = new Set(targetChats.map((r) => r.chatId));
  const sharedChatIds = viewerChats
    .map((r) => r.chatId)
    .filter((id) => targetChatSet.has(id));

  let mutualGroupsCount = 0;
  if (sharedChatIds.length > 0) {
    const sharedRows = await db
      .select({ id: chats.id, type: chats.type })
      .from(chats)
      .where(inArray(chats.id, sharedChatIds));
    mutualGroupsCount = sharedRows.filter(
      (c) => c.type === "group" || c.type === "channel"
    ).length;
  }

  const targetContactSet = new Set(targetContacts.map((r) => r.contactUserId));
  const mutualContactIds = viewerContacts
    .map((r) => r.contactUserId)
    .filter(
      (id) =>
        id !== viewerId &&
        id !== targetUserId &&
        targetContactSet.has(id) &&
        !blocked.has(id)
    );

  return {
    mutualGroupsCount,
    mutualContactsCount: mutualContactIds.length,
  };
}

export async function listProfileMutuals(
  db: Db,
  targetUserId: string,
  viewerId: string
): Promise<{
  mutualGroups: MutualGroupSummary[];
  mutualContacts: MutualContactSummary[];
}> {
  if (targetUserId === viewerId) {
    return { mutualGroups: [], mutualContacts: [] };
  }
  const { blocked: hasBlocked, blockedBy } = await getBlockRelation(db, viewerId, targetUserId);
  if (hasBlocked || blockedBy) {
    return { mutualGroups: [], mutualContacts: [] };
  }

  const [viewerChats, targetChats, viewerContacts, targetContacts, blocked] = await Promise.all([
    db
      .select({ chatId: chatParticipants.chatId })
      .from(chatParticipants)
      .where(eq(chatParticipants.userId, viewerId)),
    db
      .select({ chatId: chatParticipants.chatId })
      .from(chatParticipants)
      .where(eq(chatParticipants.userId, targetUserId)),
    db
      .select({ contactUserId: contacts.contactUserId })
      .from(contacts)
      .where(eq(contacts.ownerUserId, viewerId)),
    db
      .select({ contactUserId: contacts.contactUserId })
      .from(contacts)
      .where(eq(contacts.ownerUserId, targetUserId)),
    blockedUserIds(db, viewerId),
  ]);

  const targetChatSet = new Set(targetChats.map((r) => r.chatId));
  const sharedChatIds = viewerChats
    .map((r) => r.chatId)
    .filter((id) => targetChatSet.has(id));

  let mutualGroups: MutualGroupSummary[] = [];
  if (sharedChatIds.length > 0) {
    const [chatRows, countRows] = await Promise.all([
      db
        .select({ id: chats.id, name: chats.name, type: chats.type, image: chats.image })
        .from(chats)
        .where(inArray(chats.id, sharedChatIds)),
      db
        .select({
          chatId: chatParticipants.chatId,
          count: sql<number>`count(*)::int`,
        })
        .from(chatParticipants)
        .where(inArray(chatParticipants.chatId, sharedChatIds))
        .groupBy(chatParticipants.chatId),
    ]);
    const countsById = new Map(countRows.map((r) => [r.chatId, Number(r.count) || 0]));
    mutualGroups = chatRows
      .filter((c): c is typeof c & { type: "group" | "channel" } => c.type === "group" || c.type === "channel")
      .map((c) => ({
        id: c.id,
        name: c.name ?? (c.type === "channel" ? "Channel" : "Group"),
        type: c.type,
        image: c.image,
        memberCount: countsById.get(c.id) ?? 0,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  const targetContactSet = new Set(targetContacts.map((r) => r.contactUserId));
  const mutualIds = [
    ...new Set(
      viewerContacts
        .map((r) => r.contactUserId)
        .filter(
          (id) =>
            id !== viewerId &&
            id !== targetUserId &&
            targetContactSet.has(id) &&
            !blocked.has(id)
        )
    ),
  ];

  let mutualContacts: MutualContactSummary[] = [];
  if (mutualIds.length > 0) {
    const userRows = await db
      .select({
        id: users.id,
        username: users.username,
        name: users.name,
        displayName: users.displayName,
        image: users.image,
        avatarDecoration: premiumAvatarDecoration,
        presenceStatus: users.presenceStatus,
        lastSeen: users.lastSeen,
        privacySettings: users.privacySettings,
      })
      .from(users)
      .where(inArray(users.id, mutualIds));

    mutualContacts = userRows.map((u) => {
      const privacy = parsePrivacySettings(u.privacySettings);
      const revealed = revealActivity(privacy.lastSeen, true);
      const eff = resolveEffectivePresence({
        presenceStatus: u.presenceStatus,
        lastSeen: u.lastSeen,
        revealed,
      });
      const showPhoto = fieldVisible(privacy, "photo", { isSelf: false, isContact: true });
      return {
        id: u.id,
        username: u.username,
        name: u.name,
        displayName: u.displayName,
        image: showPhoto ? u.image : null,
        avatarDecoration: showPhoto ? u.avatarDecoration : null,
        presence: eff.presence,
        isOnline: eff.isOnline,
      };
    });
  }

  return { mutualGroups, mutualContacts };
}

export async function setUserProfileNote(
  db: Db,
  authorId: string,
  targetUserId: string,
  rawNote: string
): Promise<string | null> {
  if (authorId === targetUserId) return null;
  const trimmed = rawNote.trim();
  if (!trimmed) {
    await db
      .delete(userProfileNotes)
      .where(
        and(
          eq(userProfileNotes.authorId, authorId),
          eq(userProfileNotes.targetUserId, targetUserId)
        )
      );
    return null;
  }
  await db
    .insert(userProfileNotes)
    .values({
      authorId,
      targetUserId,
      note: trimmed,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [userProfileNotes.authorId, userProfileNotes.targetUserId],
      set: {
        note: trimmed,
        updatedAt: new Date(),
      },
    });
  return trimmed;
}

/**
 * Whether the profile wears any premium styling. Pass the GATED row (the values the
 * read returned), so a lapsed account is never awarded the styling badge for a
 * banner it can no longer see. The solid banner colour is free and deliberately
 * does not count.
 */
export function hasCustomProfileStyle(row: {
  bannerImage?: string | null;
  /** Accepted because real rows carry it; deliberately never counted (see above). */
  bannerColor?: string | null;
  themePrimary?: string | null;
  themeAccent?: string | null;
  avatarDecoration?: string | null;
}): boolean {
  return Boolean(
    row.bannerImage ||
      isValidHexColor(row.themePrimary) ||
      isValidHexColor(row.themeAccent) ||
      row.avatarDecoration
  );
}

export type GameLeaderboardRow = {
  userId: string;
  username: string;
  name: string | null;
  displayName: string | null;
  image: string | null;
  isSelf: boolean;
  stats: ProfileGameStats;
};

export async function getFriendsGameLeaderboard(
  db: Db,
  viewerId: string
): Promise<{ me: ProfileGameStats; standings: GameLeaderboardRow[] }> {
  const contactRows = await db
    .select({ contactUserId: contacts.contactUserId })
    .from(contacts)
    .where(eq(contacts.ownerUserId, viewerId))
    .limit(24);

  const blocked = await blockedUserIds(db, viewerId);
  const candidateIds = Array.from(
    new Set([
      viewerId,
      ...contactRows.map((c) => c.contactUserId).filter((id) => !blocked.has(id)),
    ])
  );

  const userRows = await db
    .select({
      id: users.id,
      username: users.username,
      name: users.name,
      displayName: users.displayName,
      image: users.image,
      accountStatus: users.accountStatus,
    })
    .from(users)
    .where(inArray(users.id, candidateIds));

  const activeUsers = userRows.filter((u) => u.accountStatus === "active");
  const allGameRows = await db
    .select({
      userId: gamePlayers.userId,
      kind: games.kind,
      status: games.status,
      winnerUserId: games.winnerUserId,
    })
    .from(gamePlayers)
    .innerJoin(games, eq(games.id, gamePlayers.gameId))
    .where(inArray(gamePlayers.userId, activeUsers.map((u) => u.id)));

  const byUser = new Map<string, typeof allGameRows>();
  for (const row of allGameRows) {
    const arr = byUser.get(row.userId) ?? [];
    arr.push(row);
    byUser.set(row.userId, arr);
  }

  const buildStats = (uid: string): ProfileGameStats => {
    const rows = byUser.get(uid) ?? [];
    let played = 0;
    let wins = 0;
    let losses = 0;
    let draws = 0;
    let elo = 1000;
    const perGame = new Map<string, ProfileGameBreakdown>();
    for (const g of rows) {
      if (g.status !== "finished") continue;
      played += 1;
      const entry = perGame.get(g.kind) ?? {
        kind: g.kind,
        title: formatGameTitle(g.kind),
        played: 0,
        wins: 0,
        losses: 0,
        draws: 0,
      };
      entry.played += 1;
      if (g.winnerUserId === uid) {
        wins += 1;
        entry.wins += 1;
        elo += 24;
      } else if (!g.winnerUserId) {
        draws += 1;
        entry.draws += 1;
        elo += 2;
      } else {
        losses += 1;
        entry.losses += 1;
        elo = Math.max(800, elo - 16);
      }
      perGame.set(g.kind, entry);
    }
    const tier: ProfileGameStats["tier"] =
      elo >= 1450
        ? "Grandmaster"
        : elo >= 1300
          ? "Diamond"
          : elo >= 1180
            ? "Gold"
            : elo >= 1060
              ? "Silver"
              : "Bronze";
    return {
      played,
      wins,
      losses,
      draws,
      winRate: played > 0 ? Math.round((wins / played) * 100) : 0,
      eloRating: elo,
      tier,
      byGame: [...perGame.values()].sort((a, b) => b.played - a.played),
    };
  };

  const standings: GameLeaderboardRow[] = activeUsers
    .map((u) => ({
      userId: u.id,
      username: u.username,
      name: u.name,
      displayName: u.displayName,
      image: u.image,
      isSelf: u.id === viewerId,
      stats: buildStats(u.id),
    }))
    .sort((a, b) => b.stats.eloRating - a.stats.eloRating || b.stats.wins - a.stats.wins);

  const me = standings.find((s) => s.isSelf)?.stats ?? buildStats(viewerId);
  return { me, standings };
}
