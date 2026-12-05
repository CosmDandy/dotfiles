import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const modules = process.env.PI_TEST_MODULES;
assert.ok(modules, "PI_TEST_MODULES must point to the Nix-built Pi node_modules");
const load = path => import(pathToFileURL(join(modules, "@earendil-works/pi-coding-agent/dist/core", path)).href);
const { loadExtensions } = await load("extensions/loader.js");
const { createEventBus } = await load("event-bus.js");

test("Foreman upgrades singleton state and recovers lost start/resume receipts without routing to another worker", async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "foreman-receipts-")));
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(cwd, "agent");
  try {
    execFileSync("git", ["init", "-q", cwd]);
    const fixture = join(cwd, "fixture.ts");
    const helper = new URL("../subagents/foreman-workers.ts", import.meta.url).pathname;
    writeFileSync(fixture, `import { registerForemanWorkers } from ${JSON.stringify(helper)};
export default pi => {
  const foreman = registerForemanWorkers(pi, () => true);
  pi.on("session_start", (e, ctx) => foreman.restore(ctx, e.reason === "fork"));
};`);
    const entries = [];
    const knownRuns = new Map();
    const requests = [];
    const original = "00000000-0000-0000-0000-000000000001";
    entries.push({ type: "custom", customType: "work-mode-foreman", data: { pending: "rpc-spawn-legacy" } });
    const legacy = { runId: original, terminal: false };
    knownRuns.set("rpc-spawn-legacy", legacy);
    knownRuns.set(original, legacy);
    let hide = false;

    async function session(id, reason = "reload") {
      const events = createEventBus();
      events.on("subagents:rpc:v1:request", ({ requestId, method, params }) => {
        requests.push({ requestId, method, params });
        const respond = reply => events.emit(`subagents:rpc:v1:reply:${requestId}`, reply);
        if (method === "status") {
          const job = knownRuns.get(params.id);
          if (!job || hide) return respond({ success: false, error: { message: "absent" } });
          return respond({ success: true, data: { text: job.terminal ? "exited" : "<html>running</html>" + "x".repeat(5000), details: {
            runId: job.runId, lifecycleStatus: { state: job.terminal ? "complete" : "running", processTerminal: { state: job.terminal ? "observed" : "pending" } },
          } } });
        }
        if (method === "spawn" || method === "resume") {
          const runId = requestId.slice("foreman-".length);
          knownRuns.set(runId, { runId, terminal: true });
          // The child exits before the tool receipt is usable. Scope still belongs to the reserved UUID.
          return respond({ success: true, data: {} });
        }
        if (method === "stop") return respond({ success: true, data: {} });
        assert.fail(`unexpected ${method}`);
      });
      const loaded = await loadExtensions([fixture], cwd, events);
      assert.deepEqual(loaded.errors, []);
      loaded.runtime.appendEntry = (customType, data) => entries.push({ type: "custom", customType, data });
      const ctx = { cwd, sessionManager: { getSessionId: () => id, getEntries: () => entries } };
      const extension = loaded.extensions[0];
      for (const handle of extension.handlers.get("session_start")) await handle({ type: "session_start", reason }, ctx);
      const execute = extension.tools.get("foreman_worker").definition.execute;
      return (action, extra) => execute("call", { action, ...extra }, undefined, undefined, ctx);
    }

    let call = await session("session-one");
    const normal = (await call("status", { worker: "legacy" })).content[0].text;
    assert.match(normal, /active\nno progress reported$/);
    assert.doesNotMatch(normal, /<html>/);
    assert.equal(requests.at(-1).params.view, "lifecycle");
    const diagnostics = (await call("diagnostics", { worker: "legacy" })).content[0].text;
    assert.match(diagnostics, /<html>running<\/html>/);
    assert.match(diagnostics, /Native diagnostics truncated/);
    assert.ok(diagnostics.length <= 4000);
    assert.equal(requests.at(-1).params.view, undefined);
    await call("stop", { worker: "legacy" });
    assert.equal(requests.at(-1).method, "stop");
    assert.deepEqual(requests.at(-1).params, { id: original });
    legacy.terminal = true;

    const launched = await call("start", { label: "probe", message: "synthetic work" });
    assert.match(launched.content[0].text, /receipt pending/);
    const workerId = launched.content[0].text.match(/\[([a-f0-9-]+)\]/)[1];
    const runId = launched.details.asyncId;
    assert.notEqual(workerId, runId);
    hide = true;
    call = await session("session-one");
    await assert.rejects(call("resume", { worker: workerId, message: "no duplicate" }), /receipt.*unresolved/);
    assert.equal(requests.filter(r => r.method === "spawn").length, 1);
    assert.equal(requests.filter(r => r.method === "resume").length, 0);
    hide = false;
    assert.match((await call("status", { worker: workerId })).content[0].text, /exited/);
    const resumed = await call("resume", { worker: workerId, message: "continue" });
    assert.match(resumed.content[0].text, new RegExp(workerId));
    assert.notEqual(resumed.details.asyncId, runId);
    assert.equal(requests.findLast(r => r.method === "resume").params.id, runId);
    call = await session("session-one");
    await call("stop", { worker: workerId });
    assert.equal(requests.at(-1).params.id, resumed.details.asyncId);
    await assert.rejects(call("stop", { worker: runId }), /No exact/);
    const other = await session("session-two");
    await assert.rejects(other("stop", { worker: workerId }), /No exact/);
  } finally {
    if (agentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = agentDir;
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("Progress binding rejects cross-session and forged writes; snapshots are bounded and idempotent", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "foreman-binding-"));
  const originalDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = cwd;
  try {
    const fixture = join(cwd, "fixture.ts");
    const helper = new URL("../subagents/foreman-progress.ts", import.meta.url).pathname;
    writeFileSync(fixture, `import * as p from ${JSON.stringify(helper)};
export default pi => {
  p.registerForemanProgress(pi);
  pi.events.on("fixture:bind", ({ parent, run, worker }) => p.bindProgressAttempt(parent, run, worker));
  pi.events.on("fixture:forget", ({ parent, run }) => p.forgetProgressAttempt(parent, run));
};`);
    async function child(parentSessionId, runId, bind) {
      const events = createEventBus();
      const { errors, extensions } = await loadExtensions([fixture], cwd, events);
      assert.deepEqual(errors, []);
      if (bind) events.emit("fixture:bind", bind);
      const sessionId = randomUUID();
      events.emit("pi-subagents:foreman-child:v1", { parentSessionId, runId, sessionId });
      const extension = extensions[0];
      const tool = extension.tools.get("report_progress")?.definition;
      return { tool, execute: (args, caller = sessionId) => tool.execute("test", args, undefined, undefined,
        { sessionManager: { getSessionId: () => caller } }).then(r => r.content[0].text),
        shutdown: async () => {
          for (const handle of extension.handlers.get("session_shutdown")) await handle({ type: "session_shutdown" }, {});
        },
        forget: () => events.emit("fixture:forget", { parent: parentSessionId, run: runId }),
      };
    }
    const run = randomUUID(), worker = randomUUID();
    const a = await child("one", run, { parent: "one", run, worker });
    assert.equal((await child("two", run)).tool, undefined);
    assert.equal((await child("one", randomUUID())).tool, undefined);
    // Even identical worker/run IDs in separate sessions use different storage.
    const b = await child("two", run, { parent: "two", run, worker });
    const item = { id: "verify", outcome: "Check fixture", state: "active", nextCheck: "Run focused test" };
    const plan = { items: [item] };
    assert.equal(await a.execute({}), "no progress reported");
    await assert.rejects(a.execute({ plan }, "wrong-child"), /unavailable/);
    for (const args of [
      { plan, worker }, { plan, path: "/tmp/leak" }, { plan: { items: [] } },
      { plan: { items: Array(9).fill(item) } }, { plan: { items: [{ ...item, outcome: "a".repeat(97) }] } },
      { plan: { items: [{ ...item, outcome: "fake\nsecond line" }] } }, { plan: { items: [item, item] } },
      { plan: { items: [item, { ...item, id: "second" }] } }, { plan: { items: [{ id: "test", outcome: "Check", state: "done" }] } },
      { plan: { items: [item], decision: { question: "Proceed?", alternative: "Skip" } } },
    ]) await assert.rejects(a.execute(args));
    assert.equal(await a.execute({}), "no progress reported");
    await a.execute({ plan });
    const active = await a.execute({});
    await delay(5);
    await a.execute({ plan: { items: [{ ...item, outcome: " Check  fixture " }] } });
    assert.equal(await a.execute({}), active);
    assert.equal(await b.execute({}), "no progress reported");
    await b.execute({ plan: { items: [{ ...item, outcome: "Other fixture" }] } });
    assert.equal(await a.execute({}), active);
    const decision = { items: [item], blocker: "Need approval", decision: { question: "Proceed?", alternative: "Skip" } };
    await a.execute({ plan: decision });
    const blocked = await a.execute({});
    assert.notEqual(active, blocked);
    await delay(5);
    await a.execute({ plan: decision });
    assert.equal(await a.execute({}), blocked);
    a.forget();
    await assert.rejects(a.execute({ plan }), /unavailable/);
    const newRun = randomUUID();
    const resumed = await child("one", newRun, { parent: "one", run: newRun, worker });
    assert.equal(await resumed.execute({}), blocked);
    await resumed.execute({ plan });
    assert.doesNotMatch(await resumed.execute({}), /Blocker|Decision/);
    await resumed.execute({ plan: { items: [{ id: "verify", outcome: item.outcome, state: "done", evidence: "Focused test passed" }] } });
    const done = await resumed.execute({});
    assert.match(done, /\[x\].*evidence: Focused test passed/);
    assert.equal(done.match(/started ([^)]+)/)[1], active.match(/started ([^)]+)/)[1]);
    await resumed.shutdown();
    await assert.rejects(resumed.execute({ plan }), /unavailable/);
  } finally {
    if (originalDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = originalDir;
    rmSync(cwd, { recursive: true, force: true });
  }
});
