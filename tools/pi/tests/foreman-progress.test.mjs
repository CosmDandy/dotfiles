import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

const source = fileURLToPath(new URL("../", import.meta.url));
const modules = process.env.PI_TEST_SUBAGENTS;
assert.ok(modules, "PI_TEST_SUBAGENTS must point to the patched package's lib/node_modules");

// A real Foreman parent and two detached Pi children; the provider never makes a network request.
test("Foreman status reads a durable logical checklist through native launch, reload and resume", async t => {
  const dir = mkdtempSync(join(tmpdir(), "foreman-progress-"));
  const agent = join(dir, "agent");
  const extensions = join(agent, "extensions");
  const log = join(dir, "trace.jsonl");
  const provider = join(extensions, "probe.ts");
  const roots = [join(dir, "work-a"), join(dir, "work-b")];
  const socket = `foreman-progress-${process.pid}`;
  const tmux = (...args) => execFileSync("tmux", ["-f", "/dev/null", "-L", socket, ...args], { encoding: "utf8" });
  let pane;
  const prompt = text => { tmux("send-keys", "-t", pane, "-l", text); tmux("send-keys", "-t", pane, "Enter"); };
  const frame = () => tmux("capture-pane", "-p", "-t", pane);
  const trace = () => existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n").filter(Boolean).map(JSON.parse) : [];
  async function until(fn, label, timeout = 12000) {
    const deadline = Date.now() + timeout;
    do {
      const value = fn();
      if (value) return value;
      await delay(50);
    } while (Date.now() < deadline);
    assert.fail(`${label}\n${frame()}\n${JSON.stringify(trace().slice(-6)).slice(0, 2500)}`);
  }
  try {
    mkdirSync(join(extensions, "subagent"), { recursive: true });
    for (const root of roots) execFileSync("git", ["init", "-q", root]);
    symlinkSync(modules, join(agent, "subagent-package"));
    symlinkSync(join(source, "extensions", "work-mode.ts"), join(extensions, "work-mode.ts"));
    symlinkSync(join(source, "subagents", "config.json"), join(extensions, "subagent", "config.json"));
    writeFileSync(join(agent, "settings.json"), JSON.stringify({
      quietStartup: true, subagents: { defaultModel: "probe/local", defaultExtensions: [provider] },
    }));
    writeFileSync(provider, `import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream, getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
const roots = ${JSON.stringify(roots)};
const pending = { id: "verify", outcome: "Verify fixture", state: "pending" };
const active = { ...pending, state: "active", nextCheck: "Run the fixture assertion" };
const done = { ...pending, state: "done", evidence: "Fixture assertion passed" };
const blocked = { items: [active], blocker: "Need fixture scope", decision: { question: "Use the local fixture?", alternative: "Skip the fixture" } };
const call = (id, name, args) => ({ type: "toolCall", id, name, arguments: args });
const report = (id, plan) => call(id, "report_progress", plan ? { plan } : {});
const worker = (id, args) => call(id, "foreman_worker", args);
export default pi => pi.registerProvider("probe", {
  baseUrl: "http://127.0.0.1:1", apiKey: "fixture", api: "probe",
  models: [{ id: "local", name: "Fixture", reasoning: false, input: ["text"], contextWindow: 16000, maxTokens: 1000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  streamSimple(model, context) {
    const user = context.messages.filter(m => m.role === "user").at(-1)?.content;
    const text = typeof user === "string" ? user : user?.map(c => c.text).join("");
    const key = text?.match(/probe_[a-z0-9]+/)?.[0];
    const tools = getCurrentTools(context.messages).map(t => t.name);
    const specs = {
      probe_launch: [worker("start-a", { action: "start", label: "alpha", cwd: roots[0], message: "probe_fresh" }),
        worker("start-b", { action: "start", label: "beta", cwd: roots[1], message: "probe_legacy" })],
      probe_summary: [worker("summary", { action: "status" })],
      probe_detail: [worker("detail", { action: "status", worker: "alpha" })],
      probe_resume: [worker("resume", { action: "resume", worker: "alpha", message: "probe_continue" })],
      probe_done: [worker("done", { action: "status", worker: "alpha" })],
      probe_fresh: [report("read-first"), report("plan", { items: [pending] }), report("work", { items: [active] }),
        report("block", blocked), report("repeat", blocked), call("gate", "bash", { command: "while [ ! -f .release ]; do sleep 0.1; done", timeout: 20 })],
      probe_continue: [report("read-resumed"), report("clear", { items: [active] }), report("finish", { items: [done] })],
    }[key] ?? [];
    const results = context.messages.filter(m => m.role === "toolResult" && specs.some(s => s.id === m.toolCallId));
    const next = specs.find(s => !results.some(m => m.toolCallId === s.id));
    const notice = text?.startsWith("<pi_subagents_notice") || text?.includes("pi_subagents_supervisor_request");
    const guideline = ["probe_fresh", "probe_continue"].includes(key) && /Call report_progress.*first.*on resume/.test(getCurrentSystemPrompt(context.messages));
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({ key, tools, guideline, notice, last: results.at(-1)?.toolCallId,
      result: results.at(-1)?.content[0]?.text, details: next ? undefined : results.map(r => [r.toolCallId, r.details?.asyncId]) }) + "\\n");
    const response = { role: "assistant", content: next ? [next] : [{ type: "text", text: "Finished " + key }],
      api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: next ? "toolUse" : "stop",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      if (next) stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: next, partial: response });
      else stream.push({ type: "text_delta", contentIndex: 0, delta: response.content[0].text, partial: response });
      stream.push({ type: "done", reason: response.stopReason, message: response });
      stream.end();
    });
    return stream;
  },
});`);
    pane = tmux("new-session", "-d", "-P", "-F", "#{pane_id}", "-c", roots[0], "-x", "115", "-y", "45",
      "env", "-i", `PATH=${process.env.PATH}`, `HOME=${dir}`, `PI_CODING_AGENT_DIR=${agent}`,
      `PI_SUBAGENTS_TEMP_ROOT=${join(dir, "native")}`, "TERM=xterm-256color", "PI_TELEMETRY=0", process.env.PI_TEST_BIN ?? "pi",
      "--offline", "--no-approve", "--no-mcp", "--tui-mode", "regular", "--model", "probe/local", "probe_boot").trim();
    await until(() => frame().includes("Finished probe_boot"), "parent fixture ready");
    prompt("/foreman");
    await until(() => /\bFOREMAN\b/.test(frame()), "Foreman ready");
    prompt("probe_launch");
    const fresh = await until(() => trace().find(r => r.key === "probe_fresh"), "actual Foreman child reached provider");
    assert.ok(fresh.tools.includes("report_progress"));
    assert.ok(fresh.guideline);
    assert.ok(!fresh.tools.some(name => ["foreman_worker", "subagent", "contact_supervisor"].includes(name)));
    const repeat = await until(() => trace().find(r => r.last === "repeat"), "reported plan, active item, decision and retry");
    assert.match(repeat.result, /No decision wake was sent/);
    const [snapshot] = globSync("foreman-progress/*/workers/*.json", { cwd: agent });
    assert.ok(snapshot);
    const before = JSON.parse(readFileSync(join(agent, snapshot), "utf8"));
    assert.match(before.plan.decision.question, /local fixture/);
    assert.ok(!trace().find(r => r.key === "probe_launch").tools.includes("report_progress"));
    await until(() => frame().includes("Finished probe_launch"), "parent returned while child is blocked");
    prompt("probe_summary");
    const summary = await until(() => trace().find(r => r.last === "summary"), "parent summary");
    assert.match(summary.result, /^alpha \[[\da-f-]+\] active — 1 left · decision needed: Use the local fixture\?\nbeta \[[\da-f-]+\] .* — no progress reported$/);
    const logicalId = summary.result.match(/^alpha \[([^\]]+)\]/)[1];
    await until(() => frame().includes("Finished probe_summary"), "summary settled");
    prompt("/reload");
    await until(() => /reloaded/i.test(frame()), "parent reloaded");
    prompt("probe_detail");
    const detail = await until(() => trace().find(r => r.last === "detail"), "parent exact detail after reload");
    assert.match(detail.result, /\[>\] verify: Verify fixture — next check: Run the fixture assertion/);
    assert.match(detail.result, /Decision needed: Use the local fixture\? · Alternative: Skip the fixture/);
    assert.ok(detail.result.includes(before.updatedAt));
    assert.ok(!trace().some(r => r.notice && !r.key?.startsWith("probe_legacy")), "reports did not wake parent");
    writeFileSync(join(roots[0], ".release"), "");
    await until(() => frame().includes("Finished probe_fresh"), "native completion notice");
    prompt("probe_resume");
    const resumed = await until(() => trace().find(r => r.last === "read-resumed"), "new native attempt self-read");
    assert.ok(resumed.guideline && resumed.tools.includes("report_progress"));
    assert.match(resumed.result, /Decision needed: Use the local fixture/);
    assert.ok(resumed.result.includes(before.updatedAt));
    await until(() => frame().includes("Finished probe_continue"), "resumed native completion notice");
    prompt("probe_done");
    const final = await until(() => trace().find(r => r.last === "done"), "parent sees completed checklist");
    assert.ok(final.result.includes(`alpha [${logicalId}] exited`));
    assert.match(final.result, /\[x\] verify: Verify fixture — evidence: Fixture assertion passed/);
    assert.doesNotMatch(final.result, /Decision needed|Blocker:|step 1\/1|events\.jsonl/);
    const launchId = trace().find(r => r.last === "start-b").details.find(([id]) => id === "start-a")[1];
    const resumeId = trace().find(r => r.last === "resume").details.find(([id]) => id === "resume")[1];
    assert.ok(launchId && resumeId && launchId !== resumeId);
    t.diagnostic(summary.result + "\n" + detail.result);
  } finally {
    if (pane) {
      writeFileSync(join(roots[0], ".release"), "");
      tmux("kill-server");
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
