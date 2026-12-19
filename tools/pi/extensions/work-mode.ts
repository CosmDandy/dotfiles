import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { totalmem } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { fleetFooterContext } from "../subagents/fleet-footer.ts";
import { bindProgress, registerProgressReader } from "../agents/progress.ts";

const childTools = ["read", "grep", "find", "ls", "bash", "edit", "write", "contact_supervisor", "report_progress"];
const launchDenied = "Enable Agents with Option+G before launching a subagent.";
const collaboration = "Discuss and investigate freely. Discussion is not authorization to implement. Once authorized, take small verifiable steps and continue through routine decisions. Ask before consequential changes outside the agreed scope.";
const delegation = `You may investigate, implement, write documents and run checks yourself or delegate independent parts through subagent. Only the parent delegates. The limit is a ceiling, not a target. Do small tasks yourself. Never delegate a change the user has not authorized.
Use basic for general work. Choose a specialist when its focus helps. Give each tasks or chain call a short label for the group. Give each child a short action label, precise brief, scope, constraints and acceptance checks. Use fresh context unless prior conversation matters. Use a cheaper model when appropriate.
Use tasks for independent parallel work. For read-only investigation say so explicitly and use worktree:false. For changes use basic. Parallel and background writers require managed Git worktrees from clean HEAD. Keep managed worktrees until acceptance and any follow-up are complete. For an existing exclusive checkout set worktree:false. When the source is dirty or not in Git, use one writer at a time in the current directory (async:false). Never write alongside another writer in the same checkout.
Manage children by exact run ID with subagent status, steer, stop and resume. Read agent_progress for reported milestones and subagent_supervisor for pending decisions. Continue your own independent work while children run; do not poll. Resume the same child for follow-up.
You own integration and acceptance. Inspect the actual diff or handoff patch, check evidence, integrate only verified changes into the task branch, rerun relevant checks and clean up owned worktrees. Never accept a report alone. Review a nontrivial diff once in fresh context for correctness and stated requirements.`;

type Ceiling = { allowedTools: string[]; allowedAgents?: string[] };
type CeilingRegistration = {
  update(ceiling: Ceiling): void;
  dispose(): void;
};

type Subagents = {
  setExecuteLimit?(sessionId: string, limit: number): void;
  executeAgentLimits?(totalBytes: number, constrainedBytes: number | undefined): number[];
  registerSubagentCapabilityCeiling(options: { sessionId: string; source: string; ceiling: Ceiling }): CeilingRegistration;
  load(): Promise<{ default: (pi: ExtensionAPI) => void }>;
};

async function loadSubagents(packageDir: string): Promise<Subagents | undefined> {
  const nativeEntry = join(packageDir, "bundle", "native.mjs");
  if (existsSync(nativeEntry)) {
    const entry = createRequire(import.meta.url)(realpathSync(nativeEntry));
    if (entry.getAgentDir !== getAgentDir) throw new Error("Restart Pi to use the updated subagent package.");
    return entry;
  }
  const entry = join(packageDir, "bundle", "index.js");
  if (!existsSync(entry)) return;
  const capacity = join(packageDir, "execute-capacity.mjs");
  const load = (path: string) => import(pathToFileURL(path).href);
  const { registerSubagentCapabilityCeiling } = await load(join(packageDir, "src", "api", "capability-ceiling.js"));
  if (!registerSubagentCapabilityCeiling) return;
  return {
    ...(existsSync(capacity) ? await load(capacity) : {}),
    registerSubagentCapabilityCeiling,
    load: () => load(entry),
  };
}

export default async function (pi: ExtensionAPI) {
  if (process.env.PI_SUBAGENT_CHILD === "1") return;
  let agentSessionId: string | undefined;
  let ceiling: CeilingRegistration | undefined;
  const agentTools = new Set<string>();
  const liveWorker = Boolean(process.env.PI_LIVE_ID);
  let readPending: (() => Promise<unknown>) | undefined;
  const agents = await loadSubagents(join(getAgentDir(), "subagent-package", "pi-subagents"));
  const setExecuteLimit = agents?.setExecuteLimit;
  const agentLimits: number[] = agents?.executeAgentLimits?.(totalmem(), process.constrainedMemory()) ?? [0];
  let agentLimit = agentLimits.includes(10) ? 10 : 0;
  const capability = (): Ceiling => ({ allowedTools: childTools, ...(agentLimit ? {} : { allowedAgents: [] }) });

  if (agents) {
    registerProgressReader(pi);
    agentTools.add("agent_progress");
    const { default: registerSubagents } = await agents.load();
    const withFleetFooter = fleetFooterContext(pi);
    registerSubagents(new Proxy(pi, {
      get(target, key, receiver) {
        if (key === "on") return (name: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) =>
          Reflect.apply(target.on, target, [name, name === "session_start" || name === "tool_result"
            ? (event: unknown, ctx: ExtensionContext) => handler(event, withFleetFooter(ctx)) : handler]);
        if (key === "registerTool") return ((definition) => {
          if (liveWorker && definition.name === "subagent_supervisor") {
            readPending = async () => {
              const result = await Reflect.apply(definition.execute, definition, ["live-pending", { action: "pending" }]);
              return result.details;
            };
          }
          agentTools.add(definition.name);
          pi.registerTool({ ...definition, defaultActive: false });
        }) as ExtensionAPI["registerTool"];
        if (key === "registerCommand") return ((name, command) => {
          if (name === "subagents-fleet") pi.registerCommand("agents", command);
          if (name === "run") {
            const run = command.handler;
            command = { ...command, handler: async (args, ctx) => {
              if (agentLimit) await run(args, ctx);
              else ctx.ui.notify(launchDenied, "warning");
            } };
          }
          if (name === "subagents") {
            const administer = command.handler;
            command = { ...command, handler: (args, ctx) => {
              const scoped = ctx.scopedModels.map(({ model }) => model);
              if (!scoped.length) return administer(args, ctx);
              const modelRegistry = new Proxy(ctx.modelRegistry, {
                get(registry, property) {
                  if (property === "getAvailable") return () => scoped;
                  const value = Reflect.get(registry, property, registry);
                  return typeof value === "function" ? value.bind(registry) : value;
                },
              });
              return administer(args, { ...ctx, modelRegistry });
            } };
          }
          pi.registerCommand(name, command);
        }) as ExtensionAPI["registerCommand"];
        return Reflect.get(target, key, receiver);
      },
    }));
  }

  if (liveWorker) {
    const off = pi.events.on("pi-live:supervisor", data => {
      const query = data as { sessionId: string; result?: Promise<unknown> };
      if (agentSessionId && query?.sessionId === agentSessionId) query.result = readPending?.();
    });
    pi.on("session_shutdown", off);
  }

  function syncTools(enabled = agentLimit > 0) {
    const active = pi.getActiveTools();
    const wanted = active.filter(name => !agentTools.has(name));
    if (enabled) wanted.push(...pi.getAllTools().map(tool => tool.name).filter(name => agentTools.has(name)));
    if (active.length !== wanted.length || wanted.some(name => !active.includes(name))) pi.setActiveTools(wanted);
  }

  function syncLimit(ctx: ExtensionContext) {
    if (agentSessionId) setExecuteLimit?.(agentSessionId, agentLimit);
    ceiling?.update(capability());
    syncTools();
    ctx.ui.setStatus("work-mode", agentLimit ? `A${agentLimit}` : undefined);
  }

  async function cycleAgents(ctx: ExtensionContext) {
    if (!ctx.isIdle()) {
      ctx.ui.notify("Wait for the current run to finish before changing the agent limit.", "info");
      return;
    }
    if (!agentTools.has("subagent") || !setExecuteLimit) {
      ctx.ui.notify("Install the managed pi-subagents package and restart Pi.", "warning");
      return;
    }
    const previous = agentLimit;
    agentLimit = agentLimits[(agentLimits.indexOf(agentLimit) + 1) % agentLimits.length];
    syncLimit(ctx);
    if (agentLimit !== previous) pi.events.emit("dotfiles:agent-limit-changed", { previous, limit: agentLimit });
  }

  const description = "Cycle agent limit: " + agentLimits.map(limit => limit || "off").join(", ");
  pi.registerShortcut("alt+g", { description, handler: cycleAgents });
  pi.registerCommand("toggle-agents", { description, handler: (_args, ctx) => cycleAgents(ctx) });

  pi.on("session_start", (_event, ctx) => {
    ceiling?.dispose();
    if (agentSessionId) setExecuteLimit?.(agentSessionId, 0);
    agentSessionId = ctx.sessionManager.getSessionId();
    ceiling = agents?.registerSubagentCapabilityCeiling({ sessionId: agentSessionId, source: "agent-limit", ceiling: capability() });
    syncLimit(ctx);
  });
  pi.on("session_tree", () => syncTools());
  pi.on("session_shutdown", event => {
    ceiling?.dispose();
    ceiling = undefined;
    if (agentSessionId) setExecuteLimit?.(agentSessionId, 0);
    if (event.reason === "reload") syncTools(false);
  });
  pi.on("before_agent_start", event => {
    syncTools();
    event.systemPromptOptions.sections["collaboration"] = collaboration +
      (agentLimit ? ` Up to ${agentLimit} concurrent subagents. ${delegation}` : "");
  });
  pi.on("tool_call", event => {
    if (!agentLimit && agentTools.has(event.toolName)) return { block: true, reason: launchDenied };
    if (event.toolName !== "subagent") return;
    const input = event.input;
    if (input.action && input.action !== "null") return;
    const tasks = input.tasks ?? input.chain?.flatMap(step => step.parallel ?? [step]) ?? [input];
    if (!tasks.some(task => task.agent?.trim() === "basic")) return;
    if (input.tasks || input.chain?.some(step => step.parallel) || input.async !== false) input.worktree ??= true;
    bindProgress(pi, input);
  });
}
