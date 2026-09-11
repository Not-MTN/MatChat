/**
 * Which DEVICE this is.
 *
 * A secret chat's keys have always been generated on the device and never
 * uploaded, and the banner has said so out loud: "readable only on this device".
 * That is the right property, and it is also why a second device looks like a
 * stranger — it publishes a different key, so the other person is told "identity
 * changed, verify again" for what is only a laptop next to a phone.
 *
 * The fix is not to make devices share a key. It is to stop pretending a person
 * has one identity when they plainly have several, and to give each device a name
 * and its own verification. That is the model Signal settled on and the reason is
 * worth keeping in mind when somebody proposes the shortcut: a phone that vouches
 * for every laptop it ever paired means one compromised phone silently authorises
 * all of them, with no screen on any of them ever asking.
 *
 * So: a device id, generated once per browser profile and kept in localStorage.
 * It is not a secret and it is not sent anywhere except the key relay, where it
 * labels a public key that is already public. Losing the profile loses the id,
 * which is correct — a fresh profile IS a fresh device, and should be verified
 * again like one.
 *
 * Dependency-free, like the rest of the secret-chat modules.
 */

const DEVICE_ID_KEY = "matchat.deviceId.v1";
const DEVICE_LABEL_KEY = "matchat.deviceLabel.v1";

/** A browser's best guess at a readable name for itself. */
export function describeThisDevice(): string {
  if (typeof navigator === "undefined") return "This device";
  const ua = navigator.userAgent;
  const os = /Windows/i.test(ua)
    ? "Windows"
    : /Android/i.test(ua)
      ? "Android"
      : /iPhone|iPad|iPod/i.test(ua)
        ? "iOS"
        : /Mac OS X|Macintosh/i.test(ua)
          ? "macOS"
          : /Linux/i.test(ua)
            ? "Linux"
            : "this device";
  const browser = /Edg\//i.test(ua)
    ? "Edge"
    : /OPR\//i.test(ua)
      ? "Opera"
      : /Firefox\//i.test(ua)
        ? "Firefox"
        : /Chrome\//i.test(ua)
          ? "Chrome"
          : /Safari\//i.test(ua)
            ? "Safari"
            : "a browser";
  return `${browser} on ${os}`;
}

function store(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // Private modes that throw on access. A device without stable storage gets a
    // fresh identity each session, which is the honest answer for it.
    return null;
  }
}

/**
 * This browser's device id, generated on first use.
 *
 * A v4 uuid: it needs to be unique and unguessable enough that one user's device
 * cannot be confused with another's in a chat, and it is never used as a secret.
 */
export function thisDeviceId(): string {
  const s = store();
  if (!s) return "ephemeral";
  const existing = s.getItem(DEVICE_ID_KEY);
  if (existing && /^[0-9a-f-]{8,}$/i.test(existing)) return existing;
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  try {
    s.setItem(DEVICE_ID_KEY, id);
  } catch {
    // Storage full or blocked; the session still works, it just is not remembered.
  }
  return id;
}

/** The label shown next to this device in somebody else's verification list. */
export function thisDeviceLabel(): string {
  const s = store();
  const custom = s?.getItem(DEVICE_LABEL_KEY);
  if (custom && custom.trim()) return custom.trim().slice(0, 60);
  return describeThisDevice();
}

/** Rename this device. Empty clears the custom name and falls back to the guess. */
export function setThisDeviceLabel(label: string): void {
  const s = store();
  if (!s) return;
  const clean = label.trim().slice(0, 60);
  if (clean) s.setItem(DEVICE_LABEL_KEY, clean);
  else s.removeItem(DEVICE_LABEL_KEY);
}
