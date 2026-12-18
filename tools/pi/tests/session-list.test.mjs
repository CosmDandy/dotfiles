import assert from "node:assert/strict";
import {
  appendFileSync, mkdirSync, mkdtempSync, ReadStream, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const dist = join(process.env.PI_TEST_MODULES, "@earendil-works/pi-coding-agent/dist");
const { SessionManager } = await import(pathToFileURL(join(dist, "core/session-manager.js")));
const { matchSession, parseSearchQuery } = await import(pathToFileURL(join(dist, "modes/interactive/components/session-selector-search.js")));
const timestamp = "2025-01-01T00:00:00.000Z";
const line = (entry) => JSON.stringify({ timestamp, ...entry }) + "\n";
const message = (content, time = 1000) => line({ type: "message", message: { role: "user", content, timestamp: time } });
const session = (cwd, text = "Alpha", time) =>
  line({ type: "session", version: 3, cwd, id: "sample", parentSession: "parent.jsonl" }) + message(text, time);

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "pi-session-list-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "sample.jsonl");
  const list = (progress, signal) => SessionManager.list(dir, dir, progress, signal);
  const push = ReadStream.prototype.push;
  let reads = 0;
  let action;
  t.mock.method(ReadStream.prototype, "push", function (chunk, encoding) {
    if (chunk !== null) {
      reads++;
      const invoke = action;
      action = undefined;
      invoke?.();
    }
    return push.call(this, chunk, encoding);
  });
  return { dir, file, list, reads: () => reads, duringRead: (fn) => { action = fn; } };
}

test("unchanged sessions reuse search text without sharing objects or dates", async (t) => {
  const { dir, file, list, reads } = fixture(t);
  writeFileSync(file, session(dir) + line({ type: "session_info", name: "Named" }) + message("Needle", 2000));
  const [first] = await list();
  const expected = structuredClone(first);
  const initial = reads();
  assert.ok(initial > 0);
  first.created.setTime(0);
  first.modified.setTime(0);
  first.name = "changed";
  first.allMessagesText = "changed";
  const [hit] = await list();
  assert.deepEqual(hit, expected);
  assert.equal(matchSession(hit, parseSearchQuery('"needle"')).matches, true);
  hit.modified.setTime(1);
  hit.firstMessage = "changed";
  assert.deepEqual(await SessionManager.listAll(dir), [expected]);
  assert.deepEqual(await SessionManager.list(join(dir, "other"), dir), []);
  assert.equal(reads(), initial);
});

test("enumeration observes additions, edits, truncation, replacement, rename, project change and deletion", async (t) => {
  const { dir, file, list } = fixture(t);
  const original = session(dir) + line({ type: "session_info", name: "Title" });
  writeFileSync(file, original);
  assert.equal((await list())[0].name, "Title");
  appendFileSync(file, message("Second", 3000) + line({ type: "session_info", name: "" }));
  const [updated] = await list();
  assert.equal(updated.name, undefined);
  assert.equal(updated.allMessagesText, "Alpha Second");
  truncateSync(file, Buffer.byteLength(session(dir)));
  const fixed = new Date(timestamp);
  utimesSync(file, fixed, fixed);
  assert.equal((await list())[0].messageCount, 1);
  const replacement = join(dir, "new");
  writeFileSync(replacement, session(dir, "Bravo"));
  utimesSync(replacement, fixed, fixed);
  assert.equal(statSync(file).size, statSync(replacement).size);
  renameSync(replacement, file);
  assert.equal((await list())[0].firstMessage, "Bravo");
  writeFileSync(file, session(dir, "Delta"));
  utimesSync(file, fixed, fixed);
  assert.equal((await list())[0].firstMessage, "Delta");
  const moved = join(dir, "moved.jsonl");
  renameSync(file, moved);
  writeFileSync(file, session(join(dir, "other")));
  assert.deepEqual((await list()).map((info) => info.path), [moved]);
  assert.equal((await SessionManager.listAll(dir)).length, 2);
  rmSync(moved);
  assert.deepEqual(await list(), []);
});

test("progress remains incremental and sorted, hits honor cancellation", async (t) => {
  const { dir, list, reads } = fixture(t);
  for (let i = 1; i <= 12; i++) writeFileSync(join(dir, `${i}.jsonl`), session(dir, `text${i}`, i));
  const cold = await list();
  const initial = reads();
  const updates = [];
  const warm = await list((loaded, total, partial) => updates.push({ loaded, total, partial }));
  assert.deepEqual(warm, cold);
  assert.equal(updates.length, 12);
  assert.deepEqual(updates.filter((u) => u.partial).map((u) => u.loaded), [1, 10, 12]);
  for (const { partial, total } of updates) {
    assert.equal(total, 12);
    if (partial) assert.deepEqual(partial, [...partial].sort((a, b) => b.modified - a.modified));
  }
  const controller = new AbortController();
  await assert.rejects(list(() => controller.abort(), controller.signal), { name: "AbortError" });
  assert.equal(reads(), initial);
});

test("malformed, incomplete, racing and interrupted reads cannot populate the cache", async (t) => {
  const { dir, file, list, reads, duringRead } = fixture(t);
  for (const data of [session(dir).trimEnd(), session(dir) + '{"type":\n', line({ type: "session", id: {}, cwd: dir })]) {
    writeFileSync(file, data);
    await list();
    const before = reads();
    await list();
    assert.ok(reads() > before);
  }
  writeFileSync(file, session(dir));
  duringRead(() => appendFileSync(file, message("added")));
  assert.equal((await list())[0].firstMessage, "Alpha");
  const controller = new AbortController();
  duringRead(() => controller.abort());
  await assert.rejects(list(undefined, controller.signal), { name: "AbortError" });
  const before = reads();
  assert.equal((await list())[0].allMessagesText, "Alpha added");
  assert.ok(reads() > before);
  writeFileSync(file, session(dir, "delete"));
  duringRead(() => rmSync(file));
  assert.deepEqual(await list(), []);
});

test("byte budget evicts least recently used sessions and bypasses oversized text", async (t) => {
  const { dir, reads } = fixture(t);
  const load = (name) => SessionManager.listAll(join(dir, name));
  for (const name of ["a", "b", "c", "large"]) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, "same.jsonl"), session(dir, name.repeat(750000)));
  }
  await load("a");
  await load("b");
  const initial = reads();
  await load("a");
  assert.equal(reads(), initial);
  await load("c");
  const after = reads();
  await load("a");
  assert.equal(reads(), after);
  await load("b");
  assert.ok(reads() > after);
  await load("large");
  const before = reads();
  await load("large");
  assert.ok(reads() > before);
});
