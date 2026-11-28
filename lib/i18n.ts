"use client";
import { useCallback, useMemo } from "react";
import { EXTRA_FA } from "@/lib/i18n-extra";
import { usePrefs } from "@/components/providers";

/** Only explicit interface strings use this dictionary; user content is never translated. */
const FA: Record<string, string> = {
  ...EXTRA_FA,
  "Release to refresh": "برای تازه‌سازی رها کنید", "Refreshing chats…": "در حال تازه‌سازی گفت‌وگوها…",
  "Status emoji": "ایموجی وضعیت", "Could not update status": "به‌روزرسانی وضعیت ناموفق بود",
  "Self-destruct timer": "زمان‌سنج خودتخریبی", "Send later": "ارسال در آینده",
  "Mood mixes": "مجموعه‌های حال‌وهوا", "songs": "آهنگ", "Chill": "آرام", "Late Night": "آخر شب", "Workout": "ورزش", "Focus": "تمرکز", "Hype": "پرانرژی", "Dreamy": "رویایی",
  "Vibe & tempo": "حال‌وهوا و ضرب‌آهنگ", "Browse songs with catalogued mood and tempo tags.": "آهنگ‌ها را بر پایه برچسب‌های ثبت‌شده حال‌وهوا و ضرب‌آهنگ مرور کنید.",
  "Advanced": "پیشرفته", "More appearance settings": "تنظیمات ظاهری بیشتر", "Aurora": "شفق", "Mint": "نعنایی",
  "Listening Party": "دورهمی شنیداری", "Could not update the listening party": "به‌روزرسانی دورهمی شنیداری ناموفق بود", "No other listeners yet": "هنوز شنونده دیگری وجود ندارد", "Vote": "رأی",
  "Offline — new messages cannot be loaded": "آفلاین هستید — پیام‌های جدید بارگیری نمی‌شوند",
  "Add MatChat to your home screen for quick access.": "برای دسترسی سریع، مت‌چت را به صفحه اصلی اضافه کنید.",
  "Anywhere": "همه‌جا", "In the conversation list": "در فهرست گفت‌وگوها", "In a conversation": "در گفت‌وگو", "Not keys, on purpose": "میانبرهای تعمداً وجودندارنده",
  "Jump to a chat, a section or a setting": "رفتن به گفت‌وگو، بخش یا تنظیمات", "Search messages, chats and people": "جست‌وجوی پیام‌ها، گفت‌وگوها و افراد", "This list": "این فهرست", "Close whatever is open": "بستن پنجره باز", "Next conversation": "گفت‌وگوی بعدی", "Previous conversation": "گفت‌وگوی قبلی", "Open the selected one": "باز کردن مورد انتخاب‌شده", "Chat actions (same as long-press)": "عملیات گفت‌وگو (مانند لمس طولانی)", "Search this chat": "جست‌وجو در این گفت‌وگو", "Send if enabled · Shift+Enter for a new line": "ارسال در صورت فعال بودن · شیفت و اینتر برای خط جدید", "Close the search, picker or reply bar": "بستن جست‌وجو، انتخابگر یا نوار پاسخ", "Play / pause": "پخش / مکث", "No global “mute” — muting lives on the chat, not on a chord.": "میانبر بی‌صدای سراسری وجود ندارد؛ بی‌صدا کردن در خود گفت‌وگو است.", "No vim grammar (gg, counts, modes): a shortcut nobody can guess is not a shortcut.": "دستورهای ویم (gg، تعداد و حالت‌ها) پشتیبانی نمی‌شوند.",
  "Menu": "منو", "Main menu": "منوی اصلی", "My account": "حساب من", "Tap to view and edit your profile": "برای مشاهده و ویرایش نمایه ضربه بزنید",
  "Contacts": "مخاطبان", "Your saved people": "مخاطبان ذخیره‌شده", "New chat": "گفت‌وگوی جدید", "Start a conversation": "شروع گفت‌وگو", "New group": "گروه جدید", "Chat with several people": "گفت‌وگو با چند نفر", "New channel": "کانال جدید", "Broadcast to subscribers": "انتشار برای مشترکان", "Discover channels": "کشف کانال‌ها", "Browse public channels": "مرور کانال‌های عمومی", "Music": "موسیقی", "Browse, play, share": "مرور، پخش، اشتراک‌گذاری", "Games": "بازی‌ها", "Challenges & your record": "چالش‌ها و سوابق شما", "Edit profile": "ویرایش نمایه", "Name, bio and photo": "نام، معرفی و عکس", "Settings": "تنظیمات", "Privacy, security & notifications": "حریم خصوصی، امنیت و اعلان‌ها", "Sign out": "خروج از حساب", "Log out": "خروج از حساب", "Staff & permissions": "کارکنان و دسترسی‌ها", "Grant roles to your team": "واگذاری نقش به اعضای تیم", "Who has platform power": "افراد دارای دسترسی مدیریتی",
  "Chats": "گفت‌وگوها", "Inbox": "صندوق ورودی", "Archived": "بایگانی‌شده", "Archived Chats": "گفت‌وگوهای بایگانی‌شده", "Archived chats": "گفت‌وگوهای بایگانی‌شده", "Search": "جست‌وجو", "Search contacts": "جست‌وجوی مخاطبان", "Search conversations": "جست‌وجوی گفت‌وگوها", "Clear search": "پاک کردن جست‌وجو", "Saved Messages": "پیام‌های ذخیره‌شده", "your notes, links and media": "یادداشت‌ها، پیوندها و رسانه‌های شما", "Message": "پیام", "Send": "ارسال", "Cancel": "لغو", "Close": "بستن", "Back": "بازگشت", "Save": "ذخیره", "Saved": "ذخیره شد", "Delete": "حذف", "Edit": "ویرایش", "Search emoji": "جست‌وجوی ایموجی", "Jump to latest message": "رفتن به آخرین پیام", "Mention someone": "نام بردن از کسی", "Attach and send files": "پیوست و ارسال فایل", "Cancel selection": "لغو انتخاب", "Editing message": "ویرایش پیام", "Replying": "در حال پاسخ",
  "Account": "حساب", "Chat settings": "تنظیمات گفت‌وگو", "Notifications": "اعلان‌ها", "Privacy & security": "حریم خصوصی و امنیت", "Blocked users": "کاربران مسدودشده", "Devices": "دستگاه‌ها", "Themes": "پوسته‌ها", "Close settings": "بستن تنظیمات", "Profile, phone, accounts": "نمایه، تلفن، حساب‌ها", "Appearance, gestures, media": "ظاهر، حرکت‌ها، رسانه", "Alerts, sounds, devices": "هشدارها، صداها، دستگاه‌ها", "Who can see you, devices": "چه کسانی شما را ببینند، دستگاه‌ها",
  "Appearance": "ظاهر", "Color theme": "رنگ پوسته", "Language": "زبان", "Text size": "اندازه متن", "Day": "روز", "Night": "شب", "Username": "نام کاربری", "First name": "نام", "Last name": "نام خانوادگی", "Phone number": "شماره تلفن", "Birthday": "تاریخ تولد", "Bio": "معرفی", "Personal channel": "کانال شخصی", "New username": "نام کاربری جدید", "New email": "ایمیل جدید", "Login email": "ایمیل ورود", "Message corners": "گوشه‌های پیام", "Chat list view": "نمای فهرست گفت‌وگو", "Swipe action": "عملکرد کشیدن", "Auto night mode": "حالت شب خودکار", "Tap to show next media": "ضربه برای نمایش رسانه بعدی", "Advance through albums with a tap.": "با ضربه در آلبوم‌ها جلو بروید.", "Pause music while recording": "توقف موسیقی هنگام ضبط", "Pause music while playing media": "توقف موسیقی هنگام پخش رسانه", "Save listening history": "ذخیره تاریخچه پخش", "Send with Enter": "ارسال با اینتر", "Shift+Enter still inserts a new line.": "شیفت و اینتر همچنان خط جدید ایجاد می‌کند.", "Undo send window": "زمان لغو ارسال", "Microphone for voice messages": "میکروفون برای پیام صوتی",
  "Now playing": "در حال پخش", "Paused": "متوقف‌شده", "Show lyrics": "نمایش متن آهنگ", "Hide lyrics": "پنهان کردن متن آهنگ", "Lyrics": "متن آهنگ", "Finding lyrics…": "در حال یافتن متن آهنگ…", "No lyrics found for this track.": "متنی برای این آهنگ پیدا نشد.", "This track is instrumental.": "این قطعه بی‌کلام است.", "Lyrics are temporarily unavailable.": "متن آهنگ موقتاً در دسترس نیست.", "Try again": "تلاش دوباره", "Seek": "جابه‌جایی در آهنگ", "Play": "پخش", "Pause": "مکث", "Previous": "قبلی", "Next": "بعدی", "Volume": "صدا", "Mute": "بی‌صدا", "Unmute": "فعال کردن صدا", "Stop": "توقف", "Queue": "صف پخش", "Share to chat": "اشتراک در گفت‌وگو", "Invite to listen": "دعوت به شنیدن", "Listening together": "شنیدن با هم", "Waiting for the host…": "در انتظار میزبان…", "Sharing live playback with a chat": "اشتراک پخش زنده با یک گفت‌وگو", "Stop sharing": "توقف اشتراک‌گذاری", "Leave": "خروج", "Join live listening": "پیوستن به شنیدن زنده", "Listen together invitation": "دعوت به شنیدن با هم",
  "Copy": "کپی", "Forward": "ارسال مجدد", "Reply": "پاسخ", "Copy text": "کپی متن", "Edit history": "سابقه ویرایش", "Select": "انتخاب", "Report message": "گزارش پیام", "Drop files to attach": "فایل‌ها را برای پیوست رها کنید", "Channel": "کانال", "Only the owner can post — you can read and react.": "فقط مالک می‌تواند پیام بفرستد؛ شما می‌توانید بخوانید و واکنش نشان دهید.", "Loading earlier messages": "در حال بارگذاری پیام‌های قدیمی‌تر", "Load earlier messages": "بارگذاری پیام‌های قدیمی‌تر", "No conversations yet": "هنوز گفت‌وگویی وجود ندارد", "Tap the pencil above to message someone.": "برای پیام دادن روی مداد بالا ضربه بزنید.", "Remove chat?": "گفت‌وگو حذف شود؟", "Remove this chat from your list?": "این گفت‌وگو از فهرست شما حذف شود؟", "Remove": "حذف", "Move to folder": "انتقال به پوشه", "Folder name (leave empty to clear)": "نام پوشه (برای پاک کردن خالی بگذارید)", "Pinned": "سنجاق‌شده", "Muted": "بی‌صدا", "Encrypted": "رمزگذاری‌شده", "React": "واکنش", "More actions": "عملیات بیشتر", "Forwarded": "ارسال‌شده از دیگران", "Timed": "زمان‌دار", "Starting timer…": "در حال شروع زمان‌سنج…", "Seen": "دیده شد", "Sent": "ارسال شد", "Who has seen this": "چه کسانی دیده‌اند", "The timer starts when it's ready": "زمان‌سنج پس از آماده شدن شروع می‌شود", "No chats yet": "هنوز گفت‌وگویی وجود ندارد", "Find people in Contacts": "یافتن افراد در مخاطبان", "Messages": "پیام‌ها", "searching…": "در حال جست‌وجو…", "Clear": "پاک کردن", "Loading contacts": "در حال بارگذاری مخاطبان", "Loading chats": "در حال بارگذاری گفت‌وگوها",
  "Profile information": "اطلاعات نمایه", "That username is already taken.": "این نام کاربری قبلاً گرفته شده است.", "Username is available.": "این نام کاربری در دسترس است.", "Add a channel you own…": "کانالی که مالک آن هستید اضافه کنید…", "Create a channel first, then link it here.": "ابتدا کانالی بسازید و سپس آن را اینجا پیوند دهید.", "Open full profile editor": "باز کردن ویرایشگر کامل نمایه", "Account management": "مدیریت حساب", "Active": "فعال", "Remove account": "حذف حساب", "Add account": "افزودن حساب", "Username already in use": "نام کاربری قبلاً استفاده شده است", "Email already in use": "ایمیل قبلاً استفاده شده است", "Check & continue to register": "بررسی و ادامه ثبت‌نام", "Chat wallpaper": "پس‌زمینه گفت‌وگو", "Name color": "رنگ نام", "Message color": "رنگ پیام", "Browse wallpapers": "مرور پس‌زمینه‌ها", "App icon": "نماد برنامه", "Chat list gestures": "حرکت‌های فهرست گفت‌وگو", "Night mode": "حالت شب", "Media and sound": "رسانه و صدا", "Other settings": "تنظیمات دیگر", "Verified": "تأیید شده", "Unverified": "تأیید نشده", "Dismiss": "رد کردن", "Change login email": "تغییر ایمیل ورود", "Current password": "گذرواژه فعلی", "Security": "امنیت", "Two-step verification": "تأیید دومرحله‌ای", "Require a second password after sign-in.": "پس از ورود، گذرواژه دوم درخواست شود.", "Password & sessions": "گذرواژه و نشست‌ها", "Who can see": "چه کسانی می‌توانند ببینند", "Read receipts": "رسید خواندن", "Loading…": "در حال بارگذاری…", "No blocked users.": "کاربر مسدودشده‌ای وجود ندارد.", "Unblock": "رفع مسدودیت", "Loading devices…": "در حال بارگذاری دستگاه‌ها…", "No active devices.": "دستگاه فعالی وجود ندارد.", "Browser permission": "مجوز مرورگر", "Allowed.": "مجاز.", "Granted": "داده شده", "Allow": "اجازه دادن", "Background notifications": "اعلان‌های پس‌زمینه", "Get alerts on this device even when MatChat is closed.": "حتی وقتی مت‌چت بسته است در این دستگاه اعلان دریافت کنید.", "Quiet hours": "ساعات سکوت", "From": "از", "to": "تا", "Save quiet hours": "ذخیره ساعات سکوت",
  "Close security": "بستن امنیت", "Change password": "تغییر گذرواژه", "Your current password": "گذرواژه فعلی شما", "New password": "گذرواژه جدید", "Confirm new password": "تکرار گذرواژه جدید", "Repeat your new password": "گذرواژه جدید را تکرار کنید", "Show passwords": "نمایش گذرواژه‌ها", "New password is too short.": "گذرواژه جدید خیلی کوتاه است.", "New passwords don't match.": "گذرواژه‌های جدید یکسان نیستند.", "New password must differ from the current one.": "گذرواژه جدید باید با گذرواژه فعلی متفاوت باشد.", "Passkeys": "کلیدهای عبور", "Loading passkeys…": "در حال بارگذاری کلیدهای عبور…", "Active sessions": "نشست‌های فعال", "Loading sessions…": "در حال بارگذاری نشست‌ها…", "Couldn't load your sessions.": "بارگذاری نشست‌ها ناموفق بود.", "Retry": "تلاش دوباره", "No active sessions.": "نشست فعالی وجود ندارد.", "Active now": "اکنون فعال", "Login history": "تاریخچه ورود", "Loading history…": "در حال بارگذاری تاریخچه…", "Couldn't load your history.": "بارگذاری تاریخچه ناموفق بود.", "No sign-ins recorded yet.": "هنوز ورودی ثبت نشده است.", "Danger zone": "منطقه خطر", "Delete my account": "حذف حساب من", "Your email": "ایمیل شما", "Your password": "گذرواژه شما", "Recovery codes": "کدهای بازیابی",
  "Report": "گزارش", "Spam": "هرزنامه", "Harassment": "آزار و اذیت", "Hate": "نفرت‌پراکنی", "Violence": "خشونت", "Sexual content": "محتوای جنسی", "Scam": "کلاهبرداری", "Other": "سایر", "Reason": "دلیل", "Details (optional)": "جزئیات (اختیاری)", "Sending…": "در حال ارسال…", "Send report": "ارسال گزارش", "Report received": "گزارش دریافت شد", "Choose a reason. Moderators can review the reported item and your note.": "دلیلی انتخاب کنید. مدیران می‌توانند مورد گزارش‌شده و یادداشت شما را بررسی کنند.", "Secret message content cannot be read by moderators. Do not include private information unless you want to share it.": "مدیران نمی‌توانند محتوای پیام محرمانه را بخوانند. اطلاعات خصوصی را فقط در صورت تمایل به اشتراک‌گذاری وارد کنید.",
  "Home": "خانه", "Library": "کتابخانه", "Music sections": "بخش‌های موسیقی", "Team": "تیم", "Manage": "مدیریت", "Your music, your way.": "موسیقی شما، به سبک شما.", "Jump back in": "ادامه شنیدن", "Made for you": "ساخته‌شده برای شما", "Playlists": "فهرست‌های پخش", "Liked Songs": "آهنگ‌های پسندیده", "Tap a heart to fill this": "برای افزودن، روی قلب ضربه بزنید", "Recently played": "اخیراً پخش‌شده", "Play all": "پخش همه", "Albums": "آلبوم‌ها", "All songs": "همه آهنگ‌ها", "Search the catalog": "جست‌وجو در کتابخانه", "Songs, artists, albums, genres…": "آهنگ‌ها، هنرمندان، آلبوم‌ها، سبک‌ها…", "You're offline — search and streaming need a connection.": "آفلاین هستید؛ جست‌وجو و پخش آنلاین به اتصال نیاز دارند.", "Share": "اشتراک‌گذاری", "Buffering…": "در حال بارگذاری…", "Quality:": "کیفیت:", "Lyrics by LRCLIB ↗": "متن آهنگ از LRCLIB ↗", "Preview clips may start partway through the song, so lyric timing may not match.": "نمونه ممکن است از میانه آهنگ شروع شود؛ زمان‌بندی متن ممکن است هماهنگ نباشد.",
};
export function translate(language: "en" | "fa", text: string): string {
  return language === "fa" ? FA[text] ?? text : text;
}
export function useT() {
  const { prefs } = usePrefs();
  return useCallback((text: string) => translate(prefs.language, text), [prefs.language]);
}

/** Render an explicitly marked, static interface string. Never pass user text. */
export function Trans({ text }: { text: string }) { return useT()(text); }

/** Locale-aware formatting for explicit UI values, never for user-authored text. */
export type UiLanguage = "en" | "fa";
/*
 * Intl constructors resolve locale data and patterns — expensive enough that
 * building one per rendered value (every bubble clock, every date) shows up in
 * profiles. Formatters are cached by language+options and reused.
 */
const numberFormatters = new Map<string, Intl.NumberFormat>();
const dateFormatters = new Map<string, Intl.DateTimeFormat>();
const relativeFormatters = new Map<string, Intl.RelativeTimeFormat>();

export function formatNumber(language: UiLanguage, value: number, options?: Intl.NumberFormatOptions): string {
  const key = `${language}|${JSON.stringify(options ?? null)}`;
  let f = numberFormatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat(language, options);
    numberFormatters.set(key, f);
  }
  return f.format(value);
}
export function formatDate(language: UiLanguage, value: Date | number | string, options?: Intl.DateTimeFormatOptions): string {
  const key = `${language}|${JSON.stringify(options ?? null)}`;
  let f = dateFormatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(language, options);
    dateFormatters.set(key, f);
  }
  return f.format(typeof value === "string" ? new Date(value) : value);
}
export function formatRelativeTime(language: UiLanguage, value: number, unit: Intl.RelativeTimeFormatUnit): string {
  let f = relativeFormatters.get(language);
  if (!f) {
    f = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
    relativeFormatters.set(language, f);
  }
  return f.format(value, unit);
}

const PLURALS = {
  openReports: {
    en: { one: "{count} open report", other: "{count} open reports" },
    fa: { one: "{count} گزارش باز", other: "{count} گزارش باز" },
  },
  messages: {
    en: { one: "{count} message", other: "{count} messages" },
    fa: { one: "{count} پیام", other: "{count} پیام" },
  },
  queuedMessages: {
    en: { one: "{count} queued message", other: "{count} queued messages" },
    fa: { one: "{count} پیام در صف", other: "{count} پیام در صف" },
  },
  queuedAttention: {
    en: { one: "{count} needs attention", other: "{count} need attention" },
    fa: { one: "{count} مورد نیاز به بررسی دارد", other: "{count} مورد نیاز به بررسی دارد" },
  },
} as const;
export type PluralKey = keyof typeof PLURALS;
export function translatePlural(language: UiLanguage, key: PluralKey, count: number): string {
  const forms = PLURALS[key][language];
  const category = new Intl.PluralRules(language).select(count);
  const template = category === "one" ? forms.one : forms.other;
  return template.replace("{count}", formatNumber(language, count));
}
export function usePlural() {
  const { prefs } = usePrefs();
  return useCallback((key: PluralKey, count: number) => translatePlural(prefs.language, key, count), [prefs.language]);
}

/**
 * Locale-bound formatting for UI values — the call-site form of the helpers
 * above. Dates, times, numbers and counts rendered anywhere in components
 * should go through this hook (verify:i18n rejects raw toLocale* calls), so
 * a fa reader sees Persian digits and Persian date patterns everywhere.
 */
export function useFormat() {
  const { prefs } = usePrefs();
  const language = prefs.language;
  return useMemo(
    () => ({
      /** The active UI language — for pure helpers that format outside hooks. */
      language,
      /** e.g. 1,234 — digits and separators follow the locale. */
      number: (value: number, options?: Intl.NumberFormatOptions) => formatNumber(language, value, options),
      /** Any explicit date style. */
      date: (value: Date | number | string, options?: Intl.DateTimeFormatOptions) => formatDate(language, value, options),
      /** The bubble clock — "10:20". */
      time: (value: Date | number | string) => formatDate(language, value, { hour: "2-digit", minute: "2-digit" }),
      /** Date + time for lists and histories. */
      dateTime: (value: Date | number | string) =>
        formatDate(language, value, { dateStyle: "medium", timeStyle: "short" }),
      /** Medium date without a time. */
      day: (value: Date | number | string) => formatDate(language, value, { dateStyle: "medium" }),
      relative: (value: number, unit: Intl.RelativeTimeFormatUnit) => formatRelativeTime(language, value, unit),
    }),
    [language],
  );
}

/** The shape returned by useFormat — for pure helpers that take formatting in. */
export type UiFormat = ReturnType<typeof useFormat>;
