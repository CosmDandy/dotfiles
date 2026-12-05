import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export const workerName = "foreman-worker";
const entryType = "work-mode-foreman";
const limit = 10;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const labelPattern = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
type Worker = {
  workerId: string; label: string; cwd: string; runId?: string; terminal?: boolean;
  pending?: { runId?: string; alias: string };
  legacyScopeUnknown?: boolean;
};
type Saved = { version: 2; sessionId: string; enabled: boolean; workers: Worker[] };
type Legacy = { id?: string; pending?: string };
type Details = {
  mode?: string; asyncId?: string; runId?: string; foremanLabel?: string;
  lifecycleStatus?: { processTerminal?: { state: string } };
};
type RpcData = { text?: string; details?: Details };
type RpcReply = { success: true; data: RpcData } | { success: false; error: { message: string } };
class RpcTimeout extends Error {}

const result = (text: string, details: Details = { mode: "management" }) => ({
  content: [{ type: "text" as const, text }], details,
});

export function registerForemanWorkers(pi: ExtensionAPI, available: () => boolean) {
  const workers = new Map<string, Worker>();
  const busy = new Set<string>();
  let sessionId: string;

  function rpc(method: string, params: object, requestId: string = randomUUID()): Promise<RpcData> {
    return new Promise((resolve, reject) => {
      const off = pi.events.on(`subagents:rpc:v1:reply:${requestId}`, payload => {
        clearTimeout(timer);
        off();
        const reply = payload as RpcReply;
        if (reply.success) resolve(reply.data);
        else reject(new Error(reply.error.message));
      });
      const timer = setTimeout(() => {
        off();
        reject(new RpcTimeout(`No pi-subagents reply for ${method}.`));
      }, 30_000);
      pi.events.emit("subagents:rpc:v1:request", { version: 1, requestId, method, params });
    });
  }

  function save(enabled = true) {
    const data: Saved = { version: 2, sessionId, enabled, workers: [...workers.values()].map(w => ({ ...w })) };
    pi.appendEntry(entryType, data);
  }

  async function restore(ctx: ExtensionContext, fork: boolean) {
    sessionId = ctx.sessionManager.getSessionId();
    workers.clear();
    // Worker ownership belongs to the session, not a chat branch selected with /tree.
    const saved = ctx.sessionManager.getEntries().findLast(e => e.type === "custom" && e.customType === entryType);
    if (fork) { save(false); return false; }
    if (saved?.type !== "custom" || !saved.data) return false;
    const data = saved.data as Saved | Legacy;
    if ("version" in data) {
      if (data.version !== 2 || data.sessionId !== sessionId) return false;
      for (const w of data.workers) workers.set(w.workerId, { ...w });
      return data.enabled;
    }
    if (data.id || data.pending) {
      const workerId = randomUUID();
      const root = await gitRoot(ctx.cwd).catch(() => undefined);
      workers.set(workerId, { workerId, label: "legacy", cwd: root ?? ctx.cwd, runId: data.id,
        legacyScopeUnknown: !root, pending: data.pending ? { alias: data.pending } : undefined });
    }
    save();
    return true;
  }

  async function inspect(worker: Worker, verbose = false, recovering = false) {
    if (busy.has(worker.workerId) && !recovering) return `Operation in progress for ${worker.label}.`;
    if (worker.terminal && !verbose) return "Process exited.";
    const pending = worker.pending;
    const target = pending ? pending.runId ?? pending.alias : worker.runId;
    if (!target) return "No launch receipt.";
    try {
      const reply = await rpc("status", { id: target });
      const id = reply.details?.runId;
      // A receipt/status from before a resume must never overwrite that newer attempt.
      if (!id || !uuid.test(id) || ((!pending || pending.runId) && id !== target) ||
          worker.pending !== pending || workers.get(worker.workerId) !== worker)
        return `No status for this attempt (${target}).`;
      worker.runId = id;
      worker.pending = undefined;
      const proof = reply.details?.lifecycleStatus?.processTerminal?.state;
      const terminal = proof === "observed" || proof === "not-started";
      if (pending || (terminal && !worker.terminal)) {
        if (terminal) worker.terminal = true;
        save();
      }
      return reply.text ?? "No status text.";
    } catch (error) {
      return `Status unavailable (${target}): ${String(error)}`;
    }
  }

  async function refresh() {
    await Promise.all([...workers.values()].filter(w => !w.terminal).map(w => inspect(w)));
  }

  async function active() {
    await refresh();
    return busy.size > 0 || [...workers.values()].some(w => !w.terminal);
  }

  const lookup = (target: string) => workers.get(target) ?? [...workers.values()].find(w => w.label === target);

  async function gitRoot(path: string, signal?: AbortSignal) {
    if (!isAbsolute(path)) throw new Error("Use an absolute path to the approved local worktree.");
    const pathOnDisk = await realpath(path);
    const top = await pi.exec("git", ["rev-parse", "--show-toplevel"], { cwd: pathOnDisk, signal, timeout: 5000 });
    if (top.code !== 0) throw new Error("Use an existing Git working copy for a Foreman worker.");
    return await realpath(top.stdout.trim());
  }

  function assertSlot(cwd: string, workerId: string) {
    const live = [...workers.values()].filter(w => !w.terminal && w.workerId !== workerId);
    if (live.length >= limit) throw new Error(`Foreman capacity exhausted: ${limit}/${limit} active. Wait for a worker to exit.`);
    if (live.some(w => w.legacyScopeUnknown)) throw new Error("Wait for the legacy worker to exit before adding a writer; its worktree is unknown.");
    if (live.some(w => w.cwd === cwd)) throw new Error("Another Foreman worker owns this worktree. Use a distinct approved worktree.");
  }

  pi.registerTool({
    name: "foreman_worker",
    label: "Foreman worker",
    description: "Start ONE background worker after authorization. Label scopes distinctly; cwd is the approved existing worktree (default: current repo). Active workers must use distinct worktrees. Status without a target lists workers. Steer, resume, stop, and targeted status accept an exact worker ID or label, not a native run ID or prefix. Return control instead of polling.",
    parameters: Type.Object({
      action: StringEnum(["start", "steer", "resume", "status", "stop"] as const),
      worker: Type.Optional(Type.String()),
      label: Type.Optional(Type.String()),
      cwd: Type.Optional(Type.String()),
      message: Type.Optional(Type.String()),
    }, { additionalProperties: false }),
    exposure: "model-only",
    defaultActive: false,
    async execute(_id, { action, worker: target, message, cwd, label }, signal, _onUpdate, ctx) {
      if (!available() || ctx.sessionManager.getSessionId() !== sessionId) throw new Error("Foreman workers are unavailable in this session.");
      if (action !== "start" && (cwd !== undefined || label !== undefined)) throw new Error("Only start accepts cwd or label.");
      if (action === "status" && target === undefined) {
        await refresh();
        const rows = [...workers.values()].map(w => `${w.label} [${w.workerId}] ${w.terminal ? "exited" : w.pending ? "receipt pending" : "active"} — ${w.cwd}`);
        return result(rows.join("\n") || "No Foreman workers have started.");
      }
      if (action === "start" && target !== undefined) throw new Error("Start takes a label, not an existing worker target.");
      if (action !== "start" && !target) throw new Error("Supply the exact worker ID or label from status.");
      if (["start", "resume", "steer"].includes(action) && !message?.trim()) throw new Error("Provide the approved brief or follow-up.");
      const existing = target === undefined ? undefined : lookup(target);
      if (target !== undefined && !existing) throw new Error("No exact Foreman worker in this session matches that target.");
      if (action === "status") return result(await inspect(existing!, true));
      const workerId = existing?.workerId ?? randomUUID();
      const name = existing?.label ?? label ?? `worker-${workerId.slice(0, 8)}`;
      if (!labelPattern.test(name)) throw new Error("Use a 1–32 character worker label (letters, digits, hyphens, underscores; first character a letter).");
      if (busy.has(workerId)) throw new Error(`An operation is in progress for ${name}.`);
      busy.add(workerId);
      try {
        if (existing?.pending) await inspect(existing, false, true);
        if (existing?.pending) throw new Error(`Launch receipt for ${name} is unresolved. Use status; do not retry the launch.`);
        if (action === "stop") {
          await rpc("stop", { id: existing!.runId });
          return result(`Stop requested for ${name}; the slot is held until process exit.`);
        }
        if (action === "steer") {
          const reply = await rpc("steer", { id: existing!.runId, message, mode: "steer" });
          return result(reply.text ?? `Guidance sent to ${name}.`);
        }
        const root = await gitRoot(existing?.cwd ?? cwd ?? ctx.cwd, signal);
        if (existing) {
          await inspect(existing, false, true);
          if (!existing.terminal) throw new Error(`Wait for ${name} to exit or steer it while it is active.`);
        }
        await refresh();
        if (signal?.aborted) throw new Error("Foreman launch cancelled before admission.");
        if (!existing && [...workers.values()].some(w => w.label === name)) throw new Error(`Worker label ${name} already exists. Resume it or choose a new label.`);
        // Synchronous reservation after the last await; sibling launches see this entry before they can admit.
        assertSlot(root, workerId);
        const runId = randomUUID();
        const requestId = `foreman-${runId}`;
        const method = existing ? "resume" : "spawn";
        const pending = { runId, alias: `rpc-${method}-${requestId}` };
        const next: Worker = { workerId, label: name, cwd: root, runId: existing?.runId, pending };
        workers.set(workerId, next);
        save();
        try {
          const reply = await rpc(method, existing ? { id: existing.runId, message } : {
            agent: workerName, task: message, context: "fresh", cwd: root, label: name, worktree: false,
          }, requestId);
          if (!reply.details?.asyncId || !uuid.test(reply.details.asyncId)) throw new RpcTimeout("No valid launch receipt.");
          next.runId = reply.details.asyncId;
          next.pending = undefined;
          return result(`${name} [${workerId}] started in the background. Return control; completion will wake this session.`,
            { ...reply.details, foremanLabel: name });
        } catch (error) {
          if (error instanceof RpcTimeout) {
            // The patched package uses the reserved UUID, so even an early completion is addressable.
            return result(`${name} [${workerId}]: receipt pending. Use status; do not retry the launch.`, { asyncId: runId, foremanLabel: name });
          }
          if (existing) workers.set(workerId, existing); else workers.delete(workerId);
          throw error;
        } finally {
          save();
        }
      } finally {
        busy.delete(workerId);
      }
    },
  });

  return { restore, save, active, worktreeFor: (target: string) => lookup(target)?.cwd };
}
