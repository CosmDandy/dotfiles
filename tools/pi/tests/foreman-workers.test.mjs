import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const modules = process.env.PI_TEST_MODULES;
assert.ok(modules, "PI_TEST_MODULES must point to the Nix-built Pi node_modules");
const load = path => import(pathToFileURL(join(modules, "@earendil-works/pi-coding-agent/dist/core", path)).href);
const { loadExtensions } = await load("extensions/loader.js");
const { createEventBus } = await load("event-bus.js");

test("Foreman upgrades singleton state and recovers lost start/resume receipts without routing to another worker", async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "foreman-receipts-")));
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
    knownRuns.set("rpc-spawn-legacy", { runId: original, terminal: false });
    let hide = false;

    async function session(id, reason = "reload") {
      const events = createEventBus();
      events.on("subagents:rpc:v1:request", ({ requestId, method, params }) => {
        requests.push({ requestId, method, params });
        const respond = reply => events.emit(`subagents:rpc:v1:reply:${requestId}`, reply);
        if (method === "status") {
          const job = knownRuns.get(params.id);
          if (!job || hide) return respond({ success: false, error: { message: "absent" } });
          return respond({ success: true, data: { text: job.terminal ? "exited" : "running", details: {
            runId: job.runId, lifecycleStatus: { processTerminal: { state: job.terminal ? "observed" : "pending" } },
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
    assert.match((await call("status", { worker: "legacy" })).content[0].text, /running/);
    await call("stop", { worker: "legacy" });
    assert.equal(requests.at(-1).method, "stop");
    assert.deepEqual(requests.at(-1).params, { id: original });
    knownRuns.get("rpc-spawn-legacy").terminal = true;
    knownRuns.set(original, knownRuns.get("rpc-spawn-legacy"));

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
    rmSync(cwd, { recursive: true, force: true });
  }
});
