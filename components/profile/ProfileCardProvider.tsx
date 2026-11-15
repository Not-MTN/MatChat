"use client";
import React, { createContext, useCallback, useContext, useMemo, useState } from "react";
import { DiscordProfilePopoutOverlay } from "@/components/profile/DiscordProfilePopout";

export type ProfileCardContextValue = {
  /** Open the compact Discord popout card anchored next to an avatar or username. */
  openPopout: (userId: string, anchorEl?: HTMLElement | null, chatId?: string | null) => void;
  /** Open the full tabbed Discord profile modal. */
  openFullProfile: (userId: string) => void;
  /** Close any open popout card. */
  closePopout: () => void;
};

const NOOP_CONTEXT: ProfileCardContextValue = {
  openPopout: () => {},
  openFullProfile: () => {},
  closePopout: () => {},
};

const ProfileCardContext = createContext<ProfileCardContextValue>(NOOP_CONTEXT);

export function useProfileCard(): ProfileCardContextValue {
  return useContext(ProfileCardContext);
}

export function ProfileCardProvider({
  children,
  onOpenFullProfile,
  onEditSelfProfile,
}: {
  children: React.ReactNode;
  onOpenFullProfile: (userId: string) => void;
  onEditSelfProfile: () => void;
}) {
  const [popoutState, setPopoutState] = useState<{
    userId: string;
    rect: DOMRect | null;
    /** The picture that was tapped (the row's avatar), for the avatar's journey to the card. */
    avatarRect: DOMRect | null;
    chatId?: string | null;
  } | null>(null);

  const openPopout = useCallback(
    (userId: string, anchorEl?: HTMLElement | null, chatId?: string | null) => {
      if (!userId) return;
      const rect = anchorEl ? anchorEl.getBoundingClientRect() : null;
      // A tapped row is not a picture, but it usually holds one.
      const avatarEl = anchorEl
        ? anchorEl.matches("[data-avatar]")
          ? anchorEl
          : anchorEl.querySelector("[data-avatar]")
        : null;
      const avatarRect = avatarEl ? avatarEl.getBoundingClientRect() : null;
      setPopoutState({ userId, rect, avatarRect, chatId: chatId ?? null });
    },
    []
  );

  const closePopout = useCallback(() => {
    setPopoutState(null);
  }, []);

  const openFullProfile = useCallback(
    (userId: string) => {
      setPopoutState(null);
      onOpenFullProfile(userId);
    },
    [onOpenFullProfile]
  );

  const value = useMemo<ProfileCardContextValue>(
    () => ({ openPopout, openFullProfile, closePopout }),
    [openPopout, openFullProfile, closePopout]
  );

  return (
    <ProfileCardContext.Provider value={value}>
      {children}
      <DiscordProfilePopoutOverlay
        userId={popoutState?.userId ?? null}
        chatId={popoutState?.chatId ?? null}
        anchorRect={popoutState?.rect ?? null}
        avatarRect={popoutState?.avatarRect ?? null}
        onClose={closePopout}
        onViewFullProfile={openFullProfile}
        onEditProfile={onEditSelfProfile}
      />
    </ProfileCardContext.Provider>
  );
}
