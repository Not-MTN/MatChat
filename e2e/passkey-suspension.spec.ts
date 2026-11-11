import { expect, test } from "@playwright/test";
import fs from "node:fs";
import { DEMO_PEER, STATE, signIn } from "./helpers";

test.use({ storageState: STATE.demo });

// Virtual WebAuthn credentials are scoped to the RP ID, so run this on the
// configured auth hostname (localhost in the demo) rather than a proxy alias.
test("a registered passkey cannot sign in while suspended", async ({ page, browser, baseURL }) => {
  test.skip(new URL(baseURL!).hostname !== "localhost", "The demo passkey RP is localhost; use E2E_BASE_URL=http://localhost:3000");
  const peer = await browser.newContext({ storageState: STATE.peer });
  // Conditional passkey autofill may sign in before the explicit button is
  // clicked. Exercise the button deterministically on both attempts.
  await peer.addInitScript(() => {
    if (window.PublicKeyCredential) Object.defineProperty(window.PublicKeyCredential, "isConditionalMediationAvailable", { configurable: true, value: async () => false });
  });
  const other = await peer.newPage();
  const cdp = await peer.newCDPSession(other);
  let reportId: string | undefined;
  let suspended = false;
  let revoked = false;
  try {
    await cdp.send("WebAuthn.enable");
    const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    await page.goto("/");
    await other.goto("/");
    const me = await other.evaluate(async () => (await (await fetch("/api/me")).json()));
    await other.getByRole("button", { name: "Main menu" }).click();
    await other.getByRole("button", { name: /Settings Privacy/ }).click();
    await other.getByRole("button", { name: /Privacy & security/ }).click();
    await other.getByRole("button", { name: "Password & sessions" }).click();
    await other.getByRole("button", { name: "Add a passkey" }).click();
    await expect.poll(async () => (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials.length, { timeout: 15000 }).toBe(1);
    await expect(other.getByText("Passkey added", { exact: true })).toBeVisible();
    const filed = await page.evaluate(async (id) => (await (await fetch("/api/reports", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ targetType: "user", targetId: id, reason: "spam" }) })).json()), me.id);
    expect(filed.ok).toBe(true);
    const reports = await page.evaluate(async () => (await (await fetch("/api/admin/reports?status=open")).json()).reports);
    reportId = reports.find((r: { targetId: string }) => r.targetId === me.id)?.id;
    expect(reportId).toBeTruthy();
    const action = async (kind: "suspend" | "reinstate") => page.evaluate(async ({ id, kind }) => (await fetch(`/api/admin/reports/${id}/account`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: kind, reason: "Passkey browser test" }) })).status, { id: reportId, kind });
    expect(await action("suspend")).toBe(200);
    suspended = true;
    revoked = true;
    await other.goto("/login");
    const [denied] = await Promise.all([
      other.waitForResponse((response) => new URL(response.url()).pathname.endsWith("/passkey/verify-authentication"), { timeout: 15000 }),
      other.getByRole("button", { name: "Use a passkey" }).click({ timeout: 15000 }),
    ]);
    expect(denied.status()).toBeGreaterThanOrEqual(400);
    await expect(other.locator("form").getByRole("alert")).toBeVisible({ timeout: 15000 });
    await expect(other.getByRole("button", { name: "Use a passkey" })).toBeEnabled();
    expect(await other.evaluate(async () => (await fetch("/api/me")).status)).toBe(401);
    expect(await action("reinstate")).toBe(200);
    suspended = false;
    await other.getByRole("button", { name: "Use a passkey" }).click({ timeout: 15000 });
    await expect(other.getByRole("button", { name: "Main menu" })).toBeVisible({ timeout: 15000 });
  } finally {
    if (suspended && reportId) await page.evaluate(async (id) => fetch(`/api/admin/reports/${id}/account`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "reinstate", reason: "Browser test cleanup" }) }), reportId);
    // Suspension revokes the shared peer fixture too. Restore it for subsequent
    // specs, including when a passkey assertion fails after the suspension.
    if (revoked) {
      const status = await other.evaluate(async () => (await fetch("/api/me")).status).catch(() => 401);
      if (status !== 200) await signIn(other, DEMO_PEER);
      const { cookies } = await peer.storageState();
      fs.writeFileSync(STATE.peer, JSON.stringify({ cookies, origins: [] }, null, 2));
    }
    await peer.close();
  }
});
