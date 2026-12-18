import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const { PI_TEST_MODULES, PI_TEST_SUBAGENTS } = process.env;
const { ProgramStatusReporter } = await import(join(PI_TEST_MODULES, "@earendil-works/pi-coding-agent/dist/modes/interactive/program-status-reporter.js"));
const { registerProgramStatusReporter } = await import(join(PI_TEST_SUBAGENTS, "pi-subagents/src/integrations/program-status.js"));
const config = JSON.parse(readFileSync(new URL("../subagents/config.json", import.meta.url)));

function childReports(enabled) {
  const reports = [];
  const jobs = [{ asyncId: "first", status: "running" }, { asyncId: "second", status: "running" }];
  const reporter = registerProgramStatusReporter({
    enabled, isTTY: true, env: { TERM: "xterm-256color" },
    getJobs: () => jobs, getPendingRequests: () => [], write: data => reports.push(data),
  });
  try {
    reporter.sessionStarted({ hasUI: true, mode: "tui" });
    reporter.agentStarted();
    jobs[0].status = "complete";
    reporter.sync();
    jobs[1].status = "failed";
    reporter.sync();
    return reports;
  } finally {
    reporter.dispose("quit");
  }
}

test("managed subagents do not send per-run OSC 7501 records", () => {
  const control = childReports(true).join("");
  assert.ok(control.includes("\x1b]7501;state=done:id=subagents/first:"));
  assert.ok(control.includes("\x1b]7501;state=error:id=subagents/second:"));
  assert.deepEqual(childReports(config.programStatus !== false), []);
});

test("Pi reports real prompts and completion at settlement, not intermediate run ends", () => {
  const reports = [];
  const reporter = new ProgramStatusReporter(() => ({ setProgramStatus: status => reports.push(status) }), () => "Parent");
  reporter.handleEvent({ type: "agent_start" });
  reporter.setBlocked("extension-dialog", { kind: "permission", message: "Approve?" });
  reporter.setBlocked("extension-dialog", undefined);
  reporter.handleEvent({ type: "agent_end" });
  assert.deepEqual(reports.map(r => r.state), ["working", "blocked", "working"]);
  assert.equal(reports[1].kind, "permission");
  reporter.handleEvent({ type: "agent_settled", aborted: false });
  assert.deepEqual(reports.at(-1), { app: "pi", state: "done", message: "Parent" });
});
