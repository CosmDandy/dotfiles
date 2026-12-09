import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import extension from "../extensions/session-retention.ts";

const onlyPi = { code: 0, stdout: `${process.pid}\n` };
const anotherPi = { code: 0, stdout: `${process.pid}\n1\n` };

function fixture(t, { preview = false, checks = [onlyPi], probe, mode = "tui", reason = "startup", ephemeral = false, custom = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), "pi-retention-"));
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (oldHome === undefined) delete process.env.HOME;
    else process.env.HOME = oldHome;
    rmSync(home, { recursive: true, force: true });
  });
  const project = join(home, ".pi", "agent", "sessions", "--project with spaces--");
  const worker = join(project, "worker");
  mkdirSync(worker, { recursive: true });
  function file(path, hoursAgo, content = '{"type":"session","id":"test-session"}\n') {
    const when = new Date(Date.now() - hoursAgo * 3_600_000);
    writeFileSync(path, content);
    utimesSync(path, when, when);
    return path;
  }
  const current = file(join(project, "current.jsonl"), 170);
  const old = file(join(project, "expired.jsonl"), 169);
  const recent = file(join(project, "recent.jsonl"), 167);
  const nested = file(join(worker, "worker.jsonl"), 169);
  const artifact = file(join(project, "notes.txt"), 169);
  const events = file(join(project, "tool-events.jsonl"), 169, '{"type":"tool_event"}');
  const invalid = file(join(project, "invalid.jsonl"), 169, '{"type":"session"}');
  const malformed = file(join(project, "malformed.jsonl"), 169, 'not json');
  const link = join(project, "linked.jsonl");
  symlinkSync(artifact, link);
  const notices = [];
  let checkCount = 0;
  let start;
  extension({
    registerFlag(name) { assert.equal(name, "session-retention-dry-run"); },
    getFlag() { return preview; },
    on(event, handler) { assert.equal(event, "session_start"); start = handler; },
    async exec(command, args) {
      assert.equal(command, "/usr/bin/pgrep");
      assert.deepEqual(args.slice(-2), ["-x", "pi"]);
      if (probe) return probe(command, args);
      return checks[checkCount++] ?? onlyPi;
    },
  });
  return {
    old, others: [current, recent, nested, artifact, link, events, invalid, malformed], notices,
    extra: () => file(join(project, "extra.jsonl"), 169),
    checks: () => checkCount,
    start: () => start({ reason }, {
      mode,
      sessionManager: {
        getSessionFile: () => ephemeral ? undefined : current,
        getSessionDir: () => custom ? home : project,
      },
      ui: { notify: text => notices.push(text) },
    }),
  };
}

test("deletes only expired regular top-level sessions other than the current one", async t => {
  const f = fixture(t);
  await f.start();
  assert.equal(existsSync(f.old), false);
  assert.ok(f.others.every(existsSync));
  assert.match(f.notices[0], /deleted: 1/);
});

test("Darwin pgrep sees the process that invoked it", { skip: process.platform !== "darwin" }, async t => {
  const f = fixture(t, { probe(command, args) {
    const result = spawnSync(command, [...args.slice(0, -1), basename(process.execPath)], { encoding: "utf8" });
    const own = result.stdout.trim().split(/\s+/).filter(pid => pid === String(process.pid));
    assert.deepEqual(own, [String(process.pid)]);
    return { code: result.status, stdout: own.join("\n") };
  } });
  await f.start();
  assert.equal(existsSync(f.old), false);
});

test("preview reports eligible sessions without touching files or probing processes", async t => {
  const f = fixture(t, { preview: true });
  await f.start();
  assert.ok(existsSync(f.old));
  assert.equal(f.checks(), 0);
  assert.match(f.notices[0], /dry run: 1 expired/);
});

test("skips all deletion when another Pi is open or its status is unknown", async t => {
  for (const check of [anotherPi, { code: 2, stdout: "" }]) {
    await t.test(JSON.stringify(check), async t => {
      const f = fixture(t, { checks: [check] });
      await f.start();
      assert.ok(existsSync(f.old));
      assert.match(f.notices[0], /cleanup stopped/);
    });
  }
});

test("stops the batch if a second Pi opens between deletions", async t => {
  const f = fixture(t, { checks: [onlyPi, anotherPi] });
  const extra = f.extra();
  await f.start();
  assert.equal([extra, f.old].filter(existsSync).length, 1);
  assert.match(f.notices[0], /Deleted: 1/);
});

test("does not run on /new, session replacement, ephemeral sessions or headless runs", async t => {
  for (const options of [{ reason: "new" }, { reason: "resume" }, { reason: "reload" }, { mode: "rpc" }, { ephemeral: true }, { custom: true }]) {
    await t.test(JSON.stringify(options), async t => {
      const f = fixture(t, options);
      await f.start();
      assert.ok(existsSync(f.old));
      assert.equal(f.checks(), 0);
      assert.deepEqual(f.notices, []);
    });
  }
});
