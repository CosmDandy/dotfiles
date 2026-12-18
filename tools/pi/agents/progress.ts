import { createHash, randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type, type Static, type TProperties } from "typebox";
import { Value } from "typebox/value";

const binding = "pi.progress/1";
const entryType = "agent-progress";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const noProgress = "no progress reported";
const maxBytes = 16_384;
const text = (maxLength: number) => Type.String({ minLength: 1, maxLength });
const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false });
const item = object({
  id: Type.String({ pattern: "^[a-z][a-z0-9-]{0,15}$" }),
  outcome: text(96),
  state: StringEnum(["pending", "active", "done"] as const),
  nextCheck: Type.Optional(text(112)),
  evidence: Type.Optional(text(112)),
});
const plan = object({
  items: Type.Array(item, { minItems: 1, maxItems: 8 }),
  blocker: Type.Optional(text(128)),
  decision: Type.Optional(object({ question: text(128), alternative: text(112) })),
});
const params = object({ plan: Type.Optional(plan) });
const time = Type.String({ pattern: "^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z$" });
const snapshot = object({ version: Type.Literal(1), plan, updatedAt: time, starts: Type.Record(item.properties.id, time) });
type Progress = Static<typeof snapshot>;
type Plan = Static<typeof plan>;
export type ProgressReport = { label: string; plan: Plan };

function directory(group: string) {
  if (!uuid.test(group)) throw new Error("Invalid progress group.");
  return join(getAgentDir(), "agent-progress", group);
}

function readJson(path: string): unknown {
  let fd: number;
  try { fd = openSync(path, "r"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const buffer = Buffer.alloc(maxBytes + 1);
    const bytes = readSync(fd, buffer);
    if (bytes > maxBytes) throw new Error("Progress state exceeds its size limit.");
    return JSON.parse(buffer.toString("utf8", 0, bytes));
  } finally { closeSync(fd); }
}

function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}

function readProgress(path: string): Progress | undefined {
  const value = readJson(path);
  if (value === undefined) return;
  if (!Value.Check(snapshot, value)) throw new Error("Invalid stored progress.");
  return { ...value, plan: normalize(value.plan) };
}

function normalize(plan: Plan): Plan {
  const clean = (value: string) => {
    if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) || !value.trim()) throw new Error("Use nonblank, single-line progress text.");
    return value.trim().replace(/ +/g, " ");
  };
  let active = 0;
  const ids = new Set<string>();
  const items = plan.items.map(({ id, outcome, state, nextCheck, evidence }) => {
    if (ids.has(id)) throw new Error("Progress item IDs must be unique.");
    ids.add(id);
    if (state === "active") active++;
    if ((state === "active") !== (nextCheck !== undefined) || (state === "done") !== (evidence !== undefined))
      throw new Error("Active items need a nextCheck; done items need evidence. Omit those fields on other items.");
    return { id, outcome: clean(outcome), state, ...(nextCheck !== undefined ? { nextCheck: clean(nextCheck) } : {}),
      ...(evidence !== undefined ? { evidence: clean(evidence) } : {}) };
  });
  if (active > 1) throw new Error("Report at most one active item.");
  if (plan.decision && !plan.blocker) throw new Error("A decision requires a blocker.");
  if (plan.blocker && items.every(i => i.state === "done")) throw new Error("A blocker needs unfinished work.");
  return { items, ...(plan.blocker !== undefined ? { blocker: clean(plan.blocker) } : {}),
    ...(plan.decision ? { decision: { question: clean(plan.decision.question), alternative: clean(plan.decision.alternative) } } : {}) };
}

function progressSummary(progress?: Progress) {
  if (!progress) return noProgress;
  const { items, blocker, decision } = progress.plan;
  const remaining = items.filter(i => i.state !== "done").length;
  const current = items.find(i => i.state === "active") ?? items.find(i => i.state === "pending");
  const state = decision ? `decision needed: ${decision.question}` : blocker ? `blocked: ${blocker}` :
    current ? `${current.state === "active" ? "working" : "pending"}: ${current.outcome}` : "all items reported done";
  return `${remaining} left · ${state}`;
}

function progressDetail(progress?: Progress) {
  if (!progress) return noProgress;
  const { plan, starts, updatedAt } = progress;
  return [`Worker checklist (self-report; not acceptance) · updated ${updatedAt}`,
    ...plan.items.map(i => `${i.state === "done" ? "[x]" : i.state === "active" ? "[>]" : "[ ]"} ${i.id}: ${i.outcome}` +
      (i.evidence ? ` — evidence: ${i.evidence}` : i.nextCheck ? ` — next check: ${i.nextCheck}` : "") +
      (Object.hasOwn(starts, i.id) ? ` (started ${starts[i.id]})` : "")),
    ...(plan.blocker ? [`Blocker: ${plan.blocker}`] : []),
    ...(plan.decision ? [`Decision needed: ${plan.decision.question} · Alternative: ${plan.decision.alternative}`] : []),
  ].join("\n");
}

export function bindProgress(pi: ExtensionAPI, input: Record<string, any>) {
  const group = randomUUID();
  const options = input.options ??= {};
  options.extensionBindings = { ...options.extensionBindings, [binding]: group };
  pi.appendEntry(entryType, { group, label: input.label ?? input.agent ?? "batch" });
}

export function registerProgressReader(pi: ExtensionAPI) {
  pi.registerTool({
    name: "agent_progress",
    label: "Agent progress",
    description: "Read reported checklists for this session. Omit group for summaries; pass a listed group ID for evidence, blockers and next checks. Use subagent status for actual lifecycle.",
    parameters: object({ group: Type.Optional(Type.String()) }),
    async execute(_id, { group }, _signal, _update, ctx) {
      const lines: string[] = [];
      const reports: ProgressReport[] = [];
      for (const entry of ctx.sessionManager.getBranch()) {
        if (entry.type !== "custom" || entry.customType !== entryType) continue;
        const task = entry.data as { group: string; label: string };
        if (group && group !== task.group) continue;
        const dir = directory(task.group);
        let files: string[];
        try { files = readdirSync(dir); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw error;
        }
        for (const file of files.filter(name => name.endsWith(".json"))) {
          const progress = readProgress(join(dir, file));
          if (progress) reports.push({ label: task.label, plan: progress.plan });
          lines.push(`${task.label} [${task.group}] · ${group ? progressDetail(progress) : progressSummary(progress)}`);
        }
      }
      return { content: [{ type: "text", text: lines.join("\n") || noProgress }], details: { reports } };
    },
  });
}

function checklist(plan?: Plan) {
  return plan ? { checklist: `${plan.items.filter(item => item.state === "done").length}/${plan.items.length}` } : {};
}

export default function (pi: ExtensionAPI) {
  const group = JSON.parse(process.env.PI_SUBAGENT_EXTENSION_BINDINGS || "{}")[binding];
  pi.registerTool({
    name: "report_progress",
    label: "Report progress",
    description: "Read your checklist with {}. Set the current checklist with {plan}. Keep item IDs stable. Single-line text only.",
    promptGuidelines: [
      "On multi-step work, read report_progress({}) on resume. Report milestones, not every command. Include a nextCheck on the active item and observed evidence for done items.",
      "For a blocking decision, record the blocker and alternative and use contact_supervisor to request a reply.",
    ],
    parameters: params,
    async execute(_id, args, signal, _onUpdate, ctx) {
      signal?.throwIfAborted();
      const session = ctx.sessionManager.getSessionId();
      const key = createHash("sha256").update(session).digest("hex");
      const path = join(directory(group ?? session), key + ".json");
      const previous = readProgress(path);
      if (!args.plan) return { content: [{ type: "text", text: progressDetail(previous) }], details: checklist(previous?.plan) };
      const next = normalize(args.plan);
      if (JSON.stringify(previous?.plan) !== JSON.stringify(next)) {
        const updatedAt = new Date().toISOString();
        const starts = Object.fromEntries(next.items.flatMap(i => {
          const startedAt = previous?.starts[i.id] ?? (i.state === "active" ? updatedAt : undefined);
          return startedAt ? [[i.id, startedAt]] : [];
        }));
        writeJson(path, { version: 1, plan: next, updatedAt, starts });
      }
      return { content: [{ type: "text", text: "Saved: " + progressSummary(readProgress(path)) }], details: checklist(next) };
    },
  });
}
