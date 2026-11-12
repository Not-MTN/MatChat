/**
 * Next.js builds instrumentation for both Edge and Node. Keep every Node-only
 * dependency behind the statically analyzable runtime guard, not just a return
 * inside register(): the Edge compiler still traces top-level imports and
 * helpers reachable outside that guard.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerNodeInstrumentation } = await import("@/lib/instrumentation-node");
    await registerNodeInstrumentation();
  }
}
