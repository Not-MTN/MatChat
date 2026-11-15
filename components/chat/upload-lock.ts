/**
 * Serialize attempts for the same reselected file across tabs. A shared multipart
 * session must not be completed by two tabs while either is replacing a part.
 * Web Locks releases automatically if the tab closes. Older browsers without
 * Web Locks retain the existing best-effort behavior and should not upload the
 * same file in multiple tabs simultaneously.
 */
export async function withUploadLock<T>(
  key: string,
  signal: AbortSignal | undefined,
  action: () => Promise<T>,
  locks: LockManager | undefined = globalThis.navigator?.locks,
): Promise<T> {
  const run = () => {
    if (signal?.aborted) {
      const error = new Error("Upload cancelled");
      error.name = "AbortError";
      throw error;
    }
    return action();
  };
  if (!locks) return run();
  return locks.request(`matchat:upload:${key}`, { mode: "exclusive", ifAvailable: true }, (lock) => {
    if (!lock) throw new Error("This file is already uploading in another tab. Wait for it to finish before trying again.");
    return run();
  });
}
