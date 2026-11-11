import { expect, test } from "@playwright/test";
import { STATE, listChats } from "./helpers";

test.use({ storageState: STATE.demo });

test("a ballot can be replaced and retracted through the demo API", async ({ page }) => {
  await page.goto("/");
  const chats = await listChats(page);
  const chat = chats.find((item) => item.type === "direct");
  expect(chat).toBeTruthy();
  const result = await page.evaluate(async (chatId) => {
    const post = async (url: string, body: unknown) => {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    const created = await post(`/api/chats/${chatId}/polls`, { question: "Transaction test?", options: ["A", "B", "C"], allowMultiple: true });
    if (!created.body.pollId) return { created };
    const path = `/api/polls/${created.body.pollId}/vote`;
    const first = await post(path, { options: [0, 2] });
    const second = await post(path, { options: [1] });
    const retract = await post(path, { options: [] });
    return { created, first, second, retract };
  }, chat!.id);
  expect(result.created.status).toBe(201);
  expect(result.first?.status).toBe(200);
  expect(result.first?.body.poll.myVotes).toEqual([0, 2]);
  expect(result.second?.status).toBe(200);
  expect(result.second?.body.poll.myVotes).toEqual([1]);
  expect(result.retract?.status).toBe(200);
  expect(result.retract?.body.poll.myVotes).toEqual([]);
});
