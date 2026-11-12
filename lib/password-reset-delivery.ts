import { AsyncLocalStorage } from "node:async_hooks";
import type { RecoveryBotProvider } from "@/lib/recovery-bots";

type BotResetDestination = { userId: string; provider: RecoveryBotProvider; chatId: string };
const resetDestination = new AsyncLocalStorage<BotResetDestination>();

/** Run Better Auth's reset callback in the request-specific bot-delivery context. */
export function withBotPasswordResetDelivery<T>(destination: BotResetDestination, run: () => Promise<T>): Promise<T> {
  return resetDestination.run(destination, run);
}

export function currentBotPasswordResetDelivery(): BotResetDestination | undefined {
  return resetDestination.getStore();
}
