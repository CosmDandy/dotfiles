import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { watchAgents } from "../agents.mjs";

function bus() {
  const emitter = new EventEmitter();
  return {
    on(name, fn) {
      emitter.on(name, fn);
      return () => emitter.off(name, fn);
    },
    emit: emitter.emit.bind(emitter),
    names: () => emitter.eventNames(),
  };
}

const rpc = "subagents:rpc:v1:";
const ctx = { sessionManager: { getSessionId: () => "mine", getSessionFile: () => "/mine.jsonl" } };

test("coalesces fleet changes, discards late results and disposes subscriptions", async () => {
  const pi = { ...bus(), events: bus() };
  const requests = [];
  const updates = [];
  const off = pi.events.on(rpc + "request", request => requests.push(request));
  const reply = (index, totalActive) => {
    const { requestId } = requests[index];
    pi.events.emit(rpc + "reply:" + requestId, { requestId, success: true, data: { fleet: { totalActive } } });
  };
  const stop = watchAgents(pi, ctx, state => updates.push(state));
  await delay(80);
  for (let i = 0; i < 10; i++) pi.events.emit("subagent:jobs-changed", { version: 1 });
  await delay(80);
  assert.equal(requests.length, 2);
  reply(1, 23);
  reply(0, 0);
  pi.emit("tool_execution_update", { toolName: "subagent" });
  await delay(80);
  stop();
  stop();
  reply(2, 1);
  off();
  assert.deepEqual(updates, [{ agents: 23, waiting: 0 }]);
  assert.deepEqual(pi.names(), []);
  assert.deepEqual(pi.events.names(), []);
});

test("counts children rather than requests; silent withdrawals clear without another event", async () => {
  const pi = { ...bus(), events: bus() };
  const requests = [0, 0, 1].map(childIndex => ({ childIndex, runId: "run", expectsReply: true, reason: "need_decision" }));
  requests.push({ childIndex: 2, runId: "run", expectsReply: false, reason: "progress_update" });
  pi.events.on("pi-live:supervisor", query => {
    if (query.sessionId === "mine") query.result = Promise.resolve({ pending: requests });
  });
  const updates = [];
  const stop = watchAgents(pi, ctx, state => updates.push(state));
  await delay(80);
  assert.deepEqual(updates.at(-1), { agents: 2, waiting: 2 });
  requests.length = 0;
  await delay(1150);
  assert.deepEqual(updates.at(-1), { agents: 0, waiting: 0 });
  stop();
});

const modules = process.env.PI_TEST_SUBAGENTS;
test("managed RPC and native supervisor channel isolate simultaneous foreground and background children", { skip: !modules }, async t => {
  const root = mkdtempSync(join(tmpdir(), "live-agents-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pkg = join(modules, "pi-subagents");
  const native = pathToFileURL(join(pkg, "bundle/native.mjs")).href;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (/^(typebox\b|@earendil-works\/)/.test(specifier)) return next(specifier, { ...context, parentURL: native });
    return next(specifier, context);
  } });
  t.after(() => hooks.deregister());
  const env = { PI_CODING_AGENT_DIR: root, PI_SUBAGENTS_TEMP_ROOT: root, PI_SUBAGENT_CHILD: "0", PI_LIVE_ID: "fixture" };
  for (const [key, value] of Object.entries(env)) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }
  const { registerSubagentRpcBridge } = await import(join(pkg, "src/extension/rpc.js"));
  const { createNativeSupervisorChannel, ensureSupervisorChannelDir } = await import(join(pkg, "src/intercom/native-supervisor-channel.js"));
  const { default: workMode } = await import("../../extensions/work-mode.ts");
  const fixture = join(root, "subagent-package/pi-subagents");
  mkdirSync(join(fixture, "bundle"), { recursive: true });
  mkdirSync(join(fixture, "src/api"), { recursive: true });
  writeFileSync(join(fixture, "src/api/capability-ceiling.js"), "export function registerSubagentCapabilityCeiling() {}");
  writeFileSync(join(fixture, "bundle/index.js"), 'export default pi => pi.on("session_start", (_, ctx) => ctx.install(pi))');
  const tools = new Map();
  const pi = {
    ...bus(), events: bus(), registerTool: tool => tools.set(tool.name, tool),
    getAllTools: () => [...tools.values()], getActiveTools: () => [], setActiveTools() {},
    registerCommand() {}, registerShortcut() {}, sendMessage() {}, appendEntry() {},
  };
  const sessionId = ctx.sessionManager.getSessionFile();
  const state = {
    currentSessionId: sessionId, statusProjectionSessionId: sessionId, supervisorOwnerSessionId: "mine",
    foregroundControls: new Map(), asyncJobs: new Map(),
  };
  const channelDir = join(root, "channel");
  ensureSupervisorChannelDir(channelDir);
  let channel;
  await workMode(pi);
  pi.emit("session_start", {}, { ...ctx, ui: { setStatus() {} }, install(api) {
    channel = createNativeSupervisorChannel(api, state, { getChannelDirs: () => ({ dirs: [channelDir] }) });
    channel.start();
  } });
  t.after(() => channel.dispose());
  const foreign = { sessionId: "another" };
  pi.events.emit("pi-live:supervisor", foreign);
  assert.equal(foreign.result, undefined);
  const bridge = registerSubagentRpcBridge({ events: pi.events, getContext: () => ctx, state });
  t.after(() => bridge.dispose());
  const updates = [];
  const stop = watchAgents(pi, ctx, state => updates.push(state));
  t.after(stop);
  const expect = async (agents, waiting) => {
    await delay(100);
    assert.deepEqual(updates.at(-1), { agents, waiting });
  };
  const activeChildren = new Map([0, 1].map(index => [index, { agent: "basic", index, startedAt: Date.now() }]));
  state.foregroundControls.set("fg", { sessionId, runId: "fg", activeChildren });
  state.foregroundControls.set("other", { sessionId: "/other.jsonl", runId: "other", activeChildren });
  pi.events.emit("task:subagent:lifecycle", { runId: "fg", status: "started" });
  await expect(2, 0);
  const job = { sessionId, asyncId: "bg", status: "running", startedAt: Date.now(), mode: "chain",
    steps: ["running", "pending"].map((status, index) => ({ agent: "basic", status, index })) };
  state.asyncJobs.set("bg", job);
  state.asyncJobs.set("other", { ...job, sessionId: "/other.jsonl", asyncId: "other" });
  pi.events.emit("subagent:jobs-changed", { version: 1 });
  await expect(3, 0);
  for (const [id, runId, reason, owner] of [["one", "fg", "need_decision"], ["two", "bg", "interview_request"], ["three", "fg", "progress_update"], ["four", "other", "need_decision", "other"]]) {
    writeFileSync(join(channelDir, "requests", id + ".json"), JSON.stringify({
      type: "subagent.supervisor.request", id, runId, reason, createdAt: Date.now(), message: "fixture",
      orchestratorSessionId: owner ?? "mine", agent: "basic", childIndex: 0, expectsReply: reason !== "progress_update",
    }));
  }
  channel.hasPendingRequests();
  await expect(3, 2);
  await tools.get("subagent_supervisor").execute("reply", { action: "reply", replyTo: "one", message: "ok" });
  pi.emit("tool_execution_end", { toolName: "subagent_supervisor" });
  await expect(3, 1);
  state.foregroundControls.delete("fg");
  pi.events.emit("subagent:foreground-complete", {});
  await expect(1, 1);
  job.status = "complete";
  pi.events.emit("subagent:async-complete", {});
  await expect(0, 0);
  stop();
  pi.emit("session_shutdown", { reason: "reload" });
  assert.ok(!pi.events.names().includes("pi-live:supervisor"));
});
