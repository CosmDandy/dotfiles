import { createHash, randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type, type Static, type TProperties } from "typebox";
import { Value } from "typebox/value";

export const workerName = "foreman-worker";
export const progressTool = "report_progress";
export const progressBindingEvent = "pi-subagents:foreman-child:v1";
export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const noProgress = "no progress reported";
const decisionConstraint = "Decision recorded for parent status. No decision wake was sent: Foreman does not expose the native supervisor reply tool.";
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

function statePath(sessionId: string, key: string, kind: "workers" | "attempts") {
  if (!uuid.test(key)) throw new Error("Invalid Foreman identity.");
  return join(getAgentDir(), "foreman-progress", createHash("sha256").update(sessionId).digest("hex"), kind, `${key}.json`);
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
    if (bytes > maxBytes) throw new Error("Foreman state exceeds its size limit.");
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

export function bindProgressAttempt(sessionId: string, runId: string, workerId: string) {
  writeJson(statePath(sessionId, runId, "attempts"), workerId);
}

export function forgetProgressAttempt(sessionId: string, runId: string) {
  // A stale receipt cannot bind a new run. Cleanup must not affect native controls.
  try { rmSync(statePath(sessionId, runId, "attempts"), { force: true }); }
  catch { /* best effort */ }
}

export function readProgress(sessionId: string, workerId: string): Progress | undefined {
  const value = readJson(statePath(sessionId, workerId, "workers"));
  if (value === undefined) return;
  if (!Value.Check(snapshot, value)) throw new Error("Invalid stored Foreman progress.");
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

export function progressSummary(progress?: Progress) {
  if (!progress) return noProgress;
  const { items, blocker, decision } = progress.plan;
  const remaining = items.filter(i => i.state !== "done").length;
  const current = items.find(i => i.state === "active") ?? items.find(i => i.state === "pending");
  const state = decision ? `decision needed: ${decision.question}` : blocker ? `blocked: ${blocker}` :
    current ? `${current.state === "active" ? "working" : "pending"}: ${current.outcome}` : "all items reported done";
  return `${remaining} left · ${state}`;
}

export function progressDetail(progress?: Progress) {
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

export function registerForemanProgress(pi: ExtensionAPI) {
  let childSessionId: string | undefined;
  const off = pi.events.on(progressBindingEvent, payload => {
    const { parentSessionId, runId, sessionId } = payload as { parentSessionId: string; runId: string; sessionId: string };
    if (childSessionId || !parentSessionId || !uuid.test(runId)) return;
    const binding = statePath(parentSessionId, runId, "attempts");
    const workerId = readJson(binding);
    if (typeof workerId !== "string" || !uuid.test(workerId)) return;
    childSessionId = sessionId;
    pi.registerTool({
      name: progressTool,
      label: "Report progress",
      description: "Read your Foreman checklist with {}. Set the full current checklist with {plan}; omit blocker and decision to clear them. Reuse item IDs. Single-line text only; no logs.",
      exposure: "model-only",
      promptGuidelines: [
        "Call report_progress({}) first, including on resume, to read the persisted plan. Then report only meaningful milestones or changes, not every command.",
        "Use one checkable outcome for a simple fix, usually 3–6 for ordinary work. Refine pending outcomes as needed, keep at most one active with its concrete next check, and give brief observed evidence when marking an item done. Self-report is not acceptance. No percentage, ETA, heartbeat or pretend work.",
        "In Foreman, use report_progress rather than contact_supervisor for blockers and decisions. Include the decision the parent must make and an alternative. If blocked, stop and return the blocker in your final result; clear the blocker and decision when work resumes. Routine progress does not message the parent.",
      ],
      parameters: params,
      async execute(_id, args, signal, _onUpdate, ctx) {
        if (ctx.sessionManager.getSessionId() !== childSessionId || readJson(binding) !== workerId)
          throw new Error("Foreman progress is unavailable for this attempt.");
        if (!Value.Check(params, args)) throw new Error("Invalid Foreman progress fields or size.");
        signal?.throwIfAborted();
        const previous = readProgress(parentSessionId, workerId);
        if (!args.plan) return { content: [{ type: "text", text: progressDetail(previous) }], details: {} };
        const next = normalize(args.plan);
        if (JSON.stringify(previous?.plan) !== JSON.stringify(next)) {
          const updatedAt = new Date().toISOString();
          const starts = Object.fromEntries(next.items.flatMap(i => {
            const startedAt = previous && Object.hasOwn(previous.starts, i.id) ? previous.starts[i.id] :
              i.state === "active" ? updatedAt : undefined;
            return startedAt ? [[i.id, startedAt]] : [];
          }));
          writeJson(statePath(parentSessionId, workerId, "workers"), { version: 1, plan: next, updatedAt, starts });
        }
        return { content: [{ type: "text", text: next.decision ? decisionConstraint : `Saved: ${progressSummary(readProgress(parentSessionId, workerId))}` }], details: {} };
      },
    });
  });
  pi.on("session_shutdown", () => { childSessionId = undefined; off(); });
}
