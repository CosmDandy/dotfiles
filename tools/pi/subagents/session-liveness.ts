import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const subagentLivenessEvent = "dotfiles:subagent-liveness";
const key = Symbol.for("@agegr/pi-web/session-liveness/v1");
type Provider = { name: string; sessionId: string; isActive(): boolean };

// pi-subagents owns both live children and completion wakes still owed to the parent.
export function registerTuiLiveness(pi: ExtensionAPI) {
  const host = globalThis as typeof globalThis & { [key]?: unknown };
  const providers = new Set<Provider>();
  const registry = {
    version: 1,
    register(provider: Provider) {
      providers.add(provider);
      return () => providers.delete(provider);
    },
  };
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui" || host[key]) return;
    host[key] = registry;
    const id = ctx.sessionManager.getSessionId();
    pi.events.emit(subagentLivenessEvent, () => {
      for (const p of providers) if (p.sessionId === id && p.name === "pi-subagents" && p.isActive()) return true;
      return false;
    });
  });
  pi.on("session_shutdown", () => {
    if (host[key] === registry) delete host[key];
    providers.clear();
  });
}
