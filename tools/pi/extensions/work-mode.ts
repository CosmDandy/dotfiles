import { existsSync } from "node:fs";
import { totalmem } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Type } from "typebox";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { fleetFooterContext } from "../subagents/fleet-footer.ts";
import { registerForemanWorkers } from "../subagents/foreman-workers.ts";
import { progressTool, registerForemanProgress, workerName } from "../subagents/foreman-progress.ts";
import { registerTuiLiveness } from "../subagents/session-liveness.ts";

const childTools = ["read", "grep", "find", "ls", "bash", "contact_supervisor"];
const workerTools = ["read", "grep", "find", "ls", "bash", "edit", "write", progressTool];
const foremanTools = new Set(["foreman_worker", "foreman_diff"]);

type Mode = "execute" | "explore" | "foreman";

const readOnlyTools = new Set([
  "read", "grep", "find", "ls", "codex_web_search",
  "mcp__knowledge__search", "mcp__knowledge__read", "mcp__knowledge__related", "mcp__knowledge__status",
  "mcp__context7__resolve_library_id", "mcp__context7__query_docs",
  "mcp__exa__web_search_exa", "mcp__exa__web_fetch_exa",
]);

const agentInstructions = ` Use the subagent tool for authorized, independent investigation or review. Default to one basic agent for an ordinary brief: subagent({agent:"basic", task:"<brief>", label:"<short task title>", context:"fresh"}). Give each launch a short action title, not a role name. Choose a specialist instead when its advertised focus materially helps the task. Use tasks or chain only for genuinely distinct subtasks or when the operator asks for multiple agents, not to get more perspectives on one brief.
Default to fresh context and a cheaper model when it fits. Fork only when the task needs the prior conversation.
Keep noise out of this context. Broad search, log trawls, unfamiliar code, another
repo — a subagent, returning findings and \`file:line\`
rather than the dumps that produced them.

- Brief it as precisely as an implementation task: what to look for, where, what shape
  the answer takes. A vague "investigate X" reliably returns a confident answer to the
  wrong question.
- Don't delegate one named file, one grep, one known path — a round trip costs more
  than doing it.
- Delegates may run diagnostics and tests with bash. Do not delegate source edits, commits, deploys, or system changes in Execute.
- A report is not evidence — spot-check any claim that drives a decision. A reviewer
  will always find something; weigh by effect on correctness.
- Background sessions forbid subagents unless you asked for them — say so rather than
  quietly doing the work here.
- Every scope, once: a subagent reviews the diff in a fresh context, reporting only
  gaps that affect correctness or a stated requirement. Same threshold as plan mode;
  per file it burns a whole context for nothing. (INTERACTIVE)`;

const profiles = [
  {
    name: "Pair",
    instructions: "Once authorized to implement, work in small, verifiable steps. Continue through routine changes, but at a consequential decision present the alternatives and wait for the user's choice before proceeding.",
  },
  {
    name: "Autonomous",
    instructions: "Once authorized to implement, make reversible decisions independently and carry the task through verification. Pause only when blocked or when user approval is required. Ask only when stuck: the same failure twice with no new hypothesis; show what you ruled out, one question.",
  },
];

type Ceiling = { allowedTools: string[]; allowedAgents?: string[] };
type CeilingRegistration = {
  update(ceiling: Ceiling): void;
  dispose(): void;
};

export default async function (pi: ExtensionAPI) {
  if (process.env.PI_SUBAGENT_CHILD === "1") {
    registerForemanProgress(pi);
    return;
  }
  let mode: Mode = "execute";
  let executeTools: string[] | undefined;
  let profile = profiles[0];
  let agentLimit = 0;
  let agentSessionId: string | undefined;
  let ceiling: CeilingRegistration | undefined;
  let workerRegistration: { dispose(): void } | undefined;
  const foreman = registerForemanWorkers(pi, () => mode === "foreman" && !!workerRegistration);
  const agentTools = new Set<string>();
  const mayDelegate = () => mode === "execute" && agentLimit > 0;
  const launchDenied = () => mode !== "execute"
    ? "Switch to Execute before launching a subagent."
    : "Enable Agents with Option+G in Execute before launching a subagent.";
  const capability = (): Ceiling => mode === "foreman"
    ? { allowedTools: workerTools, allowedAgents: [workerName] }
    : { allowedTools: childTools, ...(mayDelegate() ? {} : { allowedAgents: [] }) };

  function registerWorker() {
    const request: {
      version: 1;
      name: string;
      definition: object;
      result?: { ok: true; registration: { dispose(): void } } | { ok: false; error: Error };
    } = {
      version: 1,
      name: workerName,
      definition: {
        description: "Local implementation worker for Foreman mode",
        systemPrompt: "Implement only the approved brief in the current working copy. Preserve unrelated changes. Do not delegate, push, deploy or change system settings. Run relevant checks. If blocked or a decision would change the brief, stop and report it. Return changed paths, observed check results and open issues.",
        systemPromptMode: "append",
        tools: [...workerTools, fileURLToPath(import.meta.url)],
        acceptanceRole: "writer",
        inheritProjectContext: true,
      },
    };
    pi.events.emit("pi-subagents:runtime-agent-register:v1", request);
    if (!request.result) throw new Error("The managed pi-subagents package is not available.");
    if (!request.result.ok) throw request.result.error;
    return request.result.registration;
  }

  const packageDir = join(getAgentDir(), "subagent-package", "pi-subagents");
  const entry = join(packageDir, "bundle", "index.js");
  const capacityModule = join(packageDir, "execute-capacity.mjs");
  const load = (path: string) => import(pathToFileURL(path).href);
  const capacity: {
    setExecuteLimit(sessionId: string, limit: number): void;
    executeAgentLimits(totalBytes: number, constrainedBytes: number | undefined): number[];
  } | undefined = existsSync(capacityModule) ? await load(capacityModule) : undefined;
  const setExecuteLimit = capacity?.setExecuteLimit;
  const agentLimits = capacity?.executeAgentLimits(totalmem(), process.constrainedMemory()) ?? [0];
  const syncAgentLimit = () => {
    if (agentSessionId) setExecuteLimit?.(agentSessionId, mode === "execute" ? agentLimit : 0);
  };
  const registerCeiling: ((options: { sessionId: string; source: string; ceiling: Ceiling }) => CeilingRegistration) | undefined =
    existsSync(entry) ? (await load(join(packageDir, "src", "api", "capability-ceiling.js"))).registerSubagentCapabilityCeiling : undefined;

  if (registerCeiling) {
    registerTuiLiveness(pi);
    const { default: registerSubagents } = await load(entry);
    const withFleetFooter = fleetFooterContext(pi);
    registerSubagents(new Proxy(pi, {
      get(target, key, receiver) {
        if (key === "on") return (name: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) =>
          Reflect.apply(target.on, target, [name, name === "session_start" || name === "tool_result"
            ? (event: unknown, ctx: ExtensionContext) => handler(event, withFleetFooter(ctx)) : handler]);
        if (key === "registerTool") return ((definition) => {
          agentTools.add(definition.name);
          pi.registerTool({ ...definition, defaultActive: false });
        }) as ExtensionAPI["registerTool"];
        if (key === "registerCommand") return ((name, command) => {
          if (name === "subagents-fleet") pi.registerCommand("agents", command);
          if (name === "run") {
            const run = command.handler;
            command = { ...command, handler: async (args, ctx) => {
              if (mayDelegate()) await run(args, ctx);
              else ctx.ui.notify(launchDenied(), "warning");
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

  const textResult = (text: string) => ({ content: [{ type: "text" as const, text }], details: {} });

  pi.registerTool({
    name: "foreman_diff",
    label: "Foreman diff",
    description: "Inspect tracked changes against HEAD without a shell. Optionally select an exact Foreman worker ID or label to review its worktree. Read reported new files separately.",
    parameters: Type.Object({ worker: Type.Optional(Type.String()) }),
    defaultActive: false,
    async execute(_id, { worker }, signal, _onUpdate, ctx) {
      if (mode !== "foreman") throw new Error("Switch to Foreman to use this tool.");
      const cwd = worker === undefined ? ctx.cwd : foreman.worktreeFor(worker);
      if (!cwd) throw new Error("No exact Foreman worker in this session matches that target.");
      const result = await pi.exec("git", ["--no-pager", "diff", "--no-ext-diff", "--no-textconv", "HEAD", "--"], {
        cwd, signal, timeout: 5000, maxBuffer: 256 * 1024,
      });
      if (result.code !== 0) throw new Error(result.truncated ? "Diff exceeds 256 KiB. Read changed files individually." : result.stderr.trim() || "Git diff did not complete.");
      return textResult(result.stdout || "No tracked changes against HEAD.");
    },
  });

  function showMode(ctx: ExtensionContext) {
    if (ctx.mode !== "tui") return;
    if (mode === "explore") ctx.ui.setStatus("work-mode", "EXPLORE");
    else if (mode === "foreman") ctx.ui.setStatus("work-mode", `FOREMAN${profile.name === "Autonomous" ? " · AUTONOMOUS" : ""}`);
    else ctx.ui.setStatus("work-mode", [profile.name === "Autonomous" ? "AUTONOMOUS" : "", agentLimit ? `AGENTS ${agentLimit}` : ""].filter(Boolean).join(" · ") || undefined);
  }

  async function cycleAgents(ctx: ExtensionContext) {
    if (!ctx.isIdle()) {
      ctx.ui.notify("Wait for the current run to finish before changing the Agents limit.", "info");
      return;
    }
    if (!agentTools.has("subagent") || !setExecuteLimit) {
      ctx.ui.notify("Install the managed pi-subagents package with Execute limits and restart Pi.", "warning");
      return;
    }
    agentLimit = agentLimits[(agentLimits.indexOf(agentLimit) + 1) % agentLimits.length];
    syncAgentLimit();
    ceiling?.update(capability());
    if (mode !== "execute") ctx.ui.notify(`Agents ${agentLimit || "off"} for Execute.`, "info");
    else syncTools();
    showMode(ctx);
  }

  function canSwitchProfile(ctx: ExtensionContext) {
    if (ctx.isIdle()) return true;
    ctx.ui.notify("Wait for the current run to finish before switching profiles.", "info");
    return false;
  }

  function applyProfile(selected: (typeof profiles)[number], ctx: ExtensionContext) {
    profile = selected;
    showMode(ctx);
  }

  async function selectProfile(ctx: ExtensionContext) {
    if (!canSwitchProfile(ctx)) return;
    const choices = new Map([profile, ...profiles.filter(item => item !== profile)]
      .map(item => [`${item.name}${item === profile ? " (active)" : ""}`, item] as const));
    const choice = await ctx.ui.select("Execute profile", [...choices.keys()]);
    const selected = choice === undefined ? undefined : choices.get(choice);
    if (selected && ctx.isIdle()) applyProfile(selected, ctx);
  }

  function setTools(wanted: string[]) {
    const active = pi.getActiveTools();
    if (active.length !== wanted.length || wanted.some(name => !active.includes(name))) pi.setActiveTools(wanted);
  }

  function setExecuteTools(tools: string[], enabled = agentLimit > 0) {
    const wanted = tools.filter(name => !agentTools.has(name) && !foremanTools.has(name));
    if (enabled) wanted.push(...pi.getAllTools().map(tool => tool.name).filter(name => agentTools.has(name)));
    setTools(wanted);
  }

  function syncTools() {
    if (mode === "execute") setExecuteTools(pi.getActiveTools());
    else setTools(pi.getAllTools().map(tool => tool.name).filter(name =>
      readOnlyTools.has(name) || (mode === "foreman" && workerRegistration && foremanTools.has(name))));
  }

  async function canLeaveForeman(ctx: ExtensionContext) {
    if (mode !== "foreman" || !(await foreman.active())) return true;
    ctx.ui.notify("Wait for the Foreman workers to stop before leaving the session or mode.", "warning");
    return false;
  }

  async function switchMode(next: Mode, ctx: ExtensionContext) {
    if (!ctx.isIdle()) {
      ctx.ui.notify("Wait for the current run to finish before switching modes.", "info");
      return;
    }
    const current = mode;
    if (!(await canLeaveForeman(ctx)) || mode !== current || !ctx.isIdle()) return;
    if (next === "foreman") {
      try { workerRegistration = registerWorker(); }
      catch (error) { ctx.ui.notify(String(error), "warning"); return; }
    }
    if (mode === "execute") executeTools = pi.getActiveTools();
    const wasForeman = mode === "foreman";
    mode = next;
    syncAgentLimit();
    if (wasForeman) {
      workerRegistration?.dispose();
      workerRegistration = undefined;
    }
    if (wasForeman || mode === "foreman") foreman.save(mode === "foreman");
    ceiling?.update(capability());
    if (mode === "execute") {
      setExecuteTools(executeTools ?? pi.getActiveTools());
      executeTools = undefined;
    } else syncTools();
    showMode(ctx);
  }

  async function toggleWorkMode(ctx: ExtensionContext) {
    if (mode === "foreman") ctx.ui.notify("Use /foreman to return to Execute.", "info");
    else await switchMode(mode === "execute" ? "explore" : "execute", ctx);
  }

  const workMode = { description: "Switch between Explore and Execute", handler: toggleWorkMode };
  pi.registerShortcut("shift+tab", workMode);
  pi.registerCommand("work-mode", { description: workMode.description, handler: (_args, ctx) => toggleWorkMode(ctx) });
  pi.registerCommand("foreman", {
    description: "Toggle read-only Foreman mode with background implementation workers",
    handler: async (_args, ctx) => switchMode(mode === "foreman" ? "execute" : "foreman", ctx),
  });

  pi.registerShortcut("alt+r", {
    description: "Cycle Execute profiles",
    handler: async ctx => {
      if (!canSwitchProfile(ctx)) return;
      applyProfile(profiles[(profiles.indexOf(profile) + 1) % profiles.length], ctx);
    },
  });
  pi.registerCommand("execute", {
    description: "Choose an Execute profile",
    handler: async (_args, ctx) => selectProfile(ctx),
  });

  const agentsMode = { description: `Cycle Agents: ${agentLimits.map(limit => limit || "off").join(", ")}`, handler: cycleAgents };
  pi.registerShortcut("alt+g", agentsMode);
  pi.registerCommand("toggle-agents", { description: agentsMode.description, handler: (_args, ctx) => cycleAgents(ctx) });

  pi.on("session_start", async (event, ctx) => {
    if (await foreman.restore(ctx, event.reason === "fork")) {
      executeTools = pi.getActiveTools();
      mode = "foreman";
      try { workerRegistration = registerWorker(); }
      catch (error) { ctx.ui.notify(String(error), "warning"); }
    }
    ceiling?.dispose();
    if (agentSessionId) setExecuteLimit?.(agentSessionId, 0);
    agentSessionId = ctx.sessionManager.getSessionId();
    syncAgentLimit();
    ceiling = registerCeiling?.({ sessionId: agentSessionId, source: "work-mode", ceiling: capability() });
    syncTools();
    showMode(ctx);
  });
  pi.on("session_tree", syncTools);
  pi.on("session_before_switch", async (_event, ctx) => {
    if (!(await canLeaveForeman(ctx))) return { cancel: true };
  });
  pi.on("session_before_fork", async (_event, ctx) => {
    if (!(await canLeaveForeman(ctx))) return { cancel: true };
  });
  pi.on("session_shutdown", event => {
    ceiling?.dispose();
    ceiling = undefined;
    workerRegistration?.dispose();
    workerRegistration = undefined;
    if (agentSessionId) setExecuteLimit?.(agentSessionId, 0);
    if (event.reason === "reload" && (mode !== "execute" || agentLimit)) {
      setExecuteTools(executeTools ?? pi.getActiveTools(), false);
      executeTools = undefined;
    }
  });
  pi.on("before_agent_start", event => {
    syncTools();
    if (mode === "execute") {
      const delegation = agentLimit ? ` The limit is ${agentLimit} concurrent subagents in this session.${agentInstructions}` : "";
      event.systemPromptOptions.sections["work_mode"] = `Execute profile: ${profile.name}. ${profile.instructions}${delegation}`;
    } else if (mode === "foreman") {
      event.systemPromptOptions.sections["work_mode"] = `Foreman mode (${profile.name}): ${profile.instructions}
You own the discussion, decisions, brief and acceptance. Selecting this mode enables delegation, not permission to implement an unapproved task. After authorization, delegate implementation and test commands through foreman_worker. Use one worker for an ordinary task; start concurrent workers only for genuinely independent approved scopes with distinct existing worktrees and labels. Include the goal, scope, constraints and acceptance checks. Do not implement directly or fall back to another executor. For "what's left?", use foreman_worker status; target an exact worker ID or label for its reported checklist, next check or blocker. A decision in status is a request for you to resolve; resume or steer with the answer. Target steering, stopping and resuming by the exact worker ID or label. After each result, inspect the actual diff and check evidence; resume the same worker for follow-ups. Return control instead of waiting or polling. Do not accept a report without checking it.`;
    } else {
      event.systemPromptOptions.sections["work_mode"] =
        "Explore mode: investigate without changing files or external state. Clarify the goal and scope, surface relevant trade-offs, and propose a next step or concise plan when useful. Wait for the user to switch to Execute before implementing.";
    }
  });
  pi.on("tool_call", event => {
    if (!mayDelegate() && agentTools.has(event.toolName)) return { block: true, reason: launchDenied() };
    if (mode === "foreman" && workerRegistration && foremanTools.has(event.toolName)) return;
    if (mode !== "execute" && !readOnlyTools.has(event.toolName)) {
      return { block: true, reason: mode === "foreman"
        ? "Foreman reads and verifies; delegate approved changes to the Foreman worker."
        : "Explore mode allows read-only tools. Switch to Execute to make changes." };
    }
    if (foremanTools.has(event.toolName)) return { block: true, reason: "Switch to Foreman to use this tool." };
  });
}
