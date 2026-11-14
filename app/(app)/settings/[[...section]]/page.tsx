"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { notFound, useParams, useRouter } from "next/navigation";
import { useMe } from "@/lib/chat-queries";
import { usePrefs } from "@/components/providers";
import { DEFAULT_CHAT_PREFS, type ChatPrefs } from "@/lib/app-prefs";
import { SettingsPanel, type Page } from "@/components/settings/SettingsModal";

const EditProfileModal = dynamic(() => import("@/components/profile/EditProfileModal").then((m) => m.EditProfileModal), { ssr: false });
const SecurityModal = dynamic(() => import("@/components/settings/SecurityModal").then((m) => m.SecurityModal), { ssr: false });
const pages: readonly string[] = ["home", "account", "chat", "privacy", "blocked", "devices", "themes", "notifications"];

/** Settings is a real route: section links survive refresh and browser history. */
export default function SettingsRoute() {
  const router = useRouter();
  const { data: me } = useMe();
  const { replacePrefs } = usePrefs();
  useEffect(() => {
    if (!me?.prefs) return;
    replacePrefs({ ...DEFAULT_CHAT_PREFS, ...(me.prefs as Partial<ChatPrefs>) } as ChatPrefs);
  }, [me?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- hydrate once per account, as in chat
  const params = useParams<{ section?: string[] }>();
  const [profileOpen, setProfileOpen] = useState(false);
  const [securityOpen, setSecurityOpen] = useState(false);
  const segments = params.section ?? [];
  const section = segments[0] ?? "home";
  if (segments.length > 1 || !pages.includes(section)) notFound();
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <SettingsPanel
        key={section}
        fullPage
        initialPage={section as Page}
        onNavigate={(page) => router.push(page === "home" ? "/settings" : `/settings/${page}`)}
        onClose={() => router.push("/")}
        onOpenEditProfile={() => setProfileOpen(true)}
        onOpenSecurity={() => setSecurityOpen(true)}
      />
      <EditProfileModal open={profileOpen} onClose={() => setProfileOpen(false)} />
      <SecurityModal open={securityOpen} onClose={() => setSecurityOpen(false)} />
    </div>
  );
}
