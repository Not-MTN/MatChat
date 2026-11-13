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
    chatId?: string | null;
  } | null>(null);

  const openPopout = useCallback(
    (userId: string, anchorEl?: HTMLElement | null, chatId?: string | null) => {
      if (!userId) return;
      const rect = anchorEl ? anchorEl.getBoundingClientRect() : null;
      setPopoutState({ userId, rect, chatId: chatId ?? null });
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
        onClose={closePopout}
        onViewFullProfile={openFullProfile}
        onEditProfile={onEditSelfProfile}
      />
    </ProfileCardContext.Provider>
  );
}
