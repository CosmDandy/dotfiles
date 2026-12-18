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

test("Native agents share one pool, persist checklists and write in isolated worktrees", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-progress-"));
  const agent = join(dir, "agent");
  const extensions = join(agent, "extensions");
  const log = join(dir, "trace.jsonl");
  const provider = join(extensions, "probe.ts");
  const roots = [join(dir, "work-a"), join(dir, "work-b")];
  const socket = `agent-progress-${process.pid}`;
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
    const git = (...args) => execFileSync("git", ["-C", roots[0], "-c", "user.name=Pi", "-c", "user.email=test@example.invalid", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" });
    execFileSync("git", ["init", "-q", roots[0]]);
    writeFileSync(join(roots[0], "doc.md"), "initial");
    git("add", "--", "doc.md");
    git("commit", "-qm", "Fixture", "--no-gpg-sign");
    symlinkSync(join(source, "agents"), join(agent, "agents"));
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
const worker = (id, args) => call(id, "subagent", args);
export default pi => pi.registerProvider("probe", {
  baseUrl: "http://127.0.0.1:1", apiKey: "fixture", api: "probe",
  models: [{ id: "local", name: "Fixture", reasoning: false, input: ["text"], contextWindow: 16000, maxTokens: 1000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  streamSimple(model, context) {
    const user = context.messages.filter(m => m.role === "user").at(-1)?.content;
    const text = typeof user === "string" ? user : user?.map(c => c.text).join("");
    const key = text?.startsWith("<pi_subagents_notice") ? undefined : text?.match(/probe_[a-z0-9]+/g)?.at(-1);
    const tools = getCurrentTools(context.messages).map(t => t.name);
    const receipt = context.messages.find(m => m.role === "toolResult" && m.toolCallId === "start-a");
    const group = context.messages.find(m => m.role === "toolResult" && m.toolCallId === "summary")?.content[0]?.text.match(/[a-f0-9-]{36}/)?.[0];
    const specs = {
      probe_launch: [worker("start-a", { agent: " basic ", action: "null", label: "alpha", async: true, task: "probe_fresh" })],
      probe_summary: [call("summary", "agent_progress", {})],
      probe_detail: [call("detail", "agent_progress", { group })],
      probe_status: [worker("inspect", { action: "status", id: receipt?.details?.asyncId })],
      probe_resume: [worker("resume", { action: "resume", id: receipt?.details?.asyncId, message: "probe_continue" })],
      probe_done: [call("done", "agent_progress", { group })],
      probe_fresh: [report("read-first"), report("plan", { items: [pending] }), report("work", { items: [active] }),
        report("block", blocked), report("repeat", blocked), call("gate", "bash", { command: "while [ ! -f " + roots[1] + " ]; do sleep 0.1; done", timeout: 45 })],
      probe_continue: [report("read-resumed"), report("clear", { items: [active] }), report("finish", { items: [done] })],
      probe_foreground: [worker("front", { agent: "basic", task: "probe_temp", worktree: true, async: false })],
      probe_temp: [call("front-pwd", "bash", { command: "pwd" })],
      probe_check: [call("check", "agent_progress", {})],
      probe_parallel: [worker("parallel", { tasks: [{ agent: "basic", task: "probe_left" }, { agent: "basic", task: "probe_right" }], async: false })],
      probe_left: [report("left-plan", { items: [{ ...active, outcome: "Left task" }] }), call("edit-left", "edit", { path: "doc.md", edits: [{ oldText: "initial", newText: "left" }] }), call("read-left", "bash", { command: "pwd; grep left doc.md" })],
      probe_right: [report("right-plan", { items: [{ ...active, outcome: "Right task" }] }), call("write-right", "write", { path: "doc.md", content: "right" }), call("read-right", "bash", { command: "pwd; grep right doc.md" })],
    }[key] ?? [];
    const results = context.messages.filter(m => m.role === "toolResult" && specs.some(s => s.id === m.toolCallId));
    const next = specs.find(s => !results.some(m => m.toolCallId === s.id));
    const notice = text?.startsWith("<pi_subagents_notice") || text?.includes("pi_subagents_supervisor_request");
    const guideline = ["probe_fresh", "probe_continue"].includes(key) && /report_progress/.test(getCurrentSystemPrompt(context.messages));
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({ key, tools, guideline, notice, last: results.at(-1)?.toolCallId,
      result: results.at(-1)?.content[0]?.text, details: next ? undefined : results.map(r => [r.toolCallId, r.details?.asyncId]) }) + "\\n");
    const acceptance = {
      criteriaSatisfied: [1, 2].map(n => ({ id: "criterion-" + n, status: "satisfied", evidence: "Verified fixture" })),
      changedFiles: ["probe_left", "probe_right"].includes(key) ? ["doc.md"] : [], testsAddedOrUpdated: [], commandsRun: [{ command: "grep", result: "passed", summary: "checked doc.md" }],
      validationOutput: ["checked doc.md"], residualRisks: ["none"], noStagedFiles: true,
    };
    const completion = "Finished " + key + (tools.includes("report_progress") ? "\\nACCEPTANCE_REPORT: " + JSON.stringify(acceptance) : "");
    const response = { role: "assistant", content: next ? [next] : [{ type: "text", text: completion }],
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
    const result = name => trace().find(r => r.last === name)?.result;
    prompt("probe_launch");
    const fresh = await until(() => trace().find(r => r.key === "probe_fresh"), "child started");
    assert.ok(fresh.tools.includes("report_progress"));
    assert.ok(fresh.guideline);
    assert.ok(fresh.tools.includes("write") && fresh.tools.includes("edit"));
    assert.ok(!fresh.tools.includes("subagent"));
    await until(() => result("repeat"), "persisted progress");
    assert.match(result("repeat"), /decision needed/);
    assert.match(result("read-first"), /no progress reported/);
    assert.ok(!trace().find(r => r.key === "probe_launch").tools.includes("report_progress"));
    await until(() => frame().includes("Finished probe_launch"), "parent ready");
    tmux("send-keys", "-t", pane, "Down");
    await until(() => /● alpha +0\/1 +local .*0% +\d+/m.test(frame()), "live checklist and context in FleetView");
    tmux("send-keys", "-t", pane, "Escape");
    await until(() => !/● alpha +0\/1 +local /.test(frame()), "back in editor");
    prompt("probe_summary");
    await until(() => result("summary"), "summary");
    assert.match(result("summary"), /alpha .*decision needed/);
    prompt("/reload");
    await until(() => /reloaded/i.test(frame()), "reload");
    prompt("probe_detail");
    await until(() => result("detail"), "detail");
    assert.match(result("detail"), /Run the fixture assertion/);
    assert.match(result("detail"), /Skip the fixture/);
    prompt("probe_status");
    await until(() => result("inspect"), "status");
    assert.match(result("inspect"), /running|active/i);
    assert.match(git("worktree", "list", "--porcelain"), /pi-worktree-/);
    writeFileSync(roots[1], "");
    await until(() => result("gate") !== undefined, "released");
    await until(() => trace().some(r => r.notice), "completion");
    prompt("probe_resume");
    await until(() => result("read-resumed"), "resume");
    assert.match(result("read-resumed"), /Use the local fixture/);
    await until(() => result("finish"), "finish");
    prompt("probe_done");
    await until(() => result("done"), "done");
    assert.match(result("done"), /Fixture assertion passed/);
    assert.doesNotMatch(result("done"), /Decision needed/);
    prompt("probe_parallel");
    await until(() => result("read-left") && result("read-right"), "isolated writes", 25000);
    const dirs = ["left", "right"].map(side => {
      const [cwd, value] = result("read-" + side).trim().split("\n");
      assert.equal(value, side);
      assert.notEqual(cwd, roots[0]);
      return cwd;
    });
    assert.notEqual(...dirs);
    await until(() => /workflow .*done/i.test(frame()), "parallel handoff");
    const patches = globSync("**/*.patch", { cwd: dir }).map(file => readFileSync(join(dir, file), "utf8"));
    for (const side of ["left", "right"]) assert.ok(patches.some(patch => patch.includes("+" + side)), side);
    const handoffs = globSync("native/async-subagent-runs/*/handoff.json", { cwd: dir }).filter(file =>
      JSON.parse(readFileSync(join(dir, file, "..", "status.json"), "utf8")).parentWorkflowRunId);
    assert.equal(handoffs.length, 2);
    for (const file of handoffs) {
      const status = JSON.parse(readFileSync(join(dir, file, "..", "status.json"), "utf8"));
      assert.equal(status.steps[0].acceptance.evidenceStatus, "checked");
      assert.equal(status.steps[0].acceptance.status, "review-required");
    }
    assert.equal(readFileSync(join(roots[0], "doc.md"), "utf8"), "initial");
    assert.equal(git("status", "--porcelain"), "");
    prompt("probe_check");
    await until(() => result("check"), "parallel progress");
    assert.match(result("check"), /Left task/);
    assert.match(result("check"), /Right task/);
    prompt("probe_foreground");
    await until(() => result("front"), "foreground handoff");
    const cwd = result("front-pwd").trim();
    assert.match(cwd, /pi-worktree-/);
    assert.ok(existsSync(cwd), "keep foreground worktree for follow-up");
  } finally {
    writeFileSync(roots[1], "");
    try { tmux("kill-server"); } catch {}
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
