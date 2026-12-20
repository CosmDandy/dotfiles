import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters as plain } from "node:util";

const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "pi-hidden-cards-")));
const parent = join(root, "session.jsonl");
const id = i => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const write = (file, data) => {
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
};
const save = (i, state, steps) => write(join(root, "async-subagent-runs", id(i), "status.json"),
  { sessionId: "owner", runId: id(i), state, steps });
process.env.PI_SUBAGENTS_TEMP_ROOT = root;
const paths = [];
const open = fsp.open.bind(fsp);
let onOpen;
mock.method(fsp, "open", async (path, ...args) => {
  if (path.startsWith(root + "/")) { paths.push(path); onOpen?.(); }
  return open(path, ...args);
});
syncBuiltinESMExports();
try {
  const dist = join(process.env.PI_TEST_MODULES, "@earendil-works/pi-coding-agent/dist");
  const load = name => import(pathToFileURL(join(dist, name + ".js")));
  const { loadExtensions } = await load("core/extensions/loader");
  const { createEventBus } = await load("core/event-bus");
  const theme = await load("modes/interactive/theme/theme");
  theme.initTheme("dark", false);
  const events = createEventBus();
  const loaded = await loadExtensions([fileURLToPath(new URL("../extensions/compact-tools.ts", import.meta.url))], root, events);
  assert.deepEqual(loaded.errors, []);
  const ext = loaded.extensions[0], renderer = ext.toolRenderers[0]("subagent", () => undefined);
  let redraws = 0, now = 0;
  mock.method(Date, "now", () => now);
  const activity = [];
  events.on("dotfiles:active-chat-cards", value => activity.push(value));
  const branch = [];
  const ctx = { mode: "tui", ui: {
    setWidget(_key, factory) { factory({ motionClock, requestRender() { redraws++; } }); },
  }, sessionManager: {
    getSessionId: () => "owner", getSessionFile: () => parent, getBranch: () => branch, getEntries: () => [],
  } };
  let tick;
  const motionClock = {
    request(cb) {
      if (tick) assert.equal(tick, cb, "one shared frame callback");
      tick = cb;
    },
    cancel(cb) { if (cb === tick) tick = undefined; },
    setHidden(hidden) { if (hidden) tick = undefined; },
  };
  const lifecycle = async name => { for (const h of ext.handlers.get(name) ?? []) await h({}, ctx); };
  const timers = new Map();
  mock.method(globalThis, "setTimeout", cb => {
    const handle = { unref() {} }; timers.set(handle, cb); return handle;
  });
  mock.method(globalThis, "clearTimeout", key => timers.delete(key));
  const drain = async () => {
    const pending = [...timers.values()]; timers.clear();
    for (const cb of pending) await cb();
  };
  const visible = yes => events.emit("dotfiles:pane-hidden", !yes);
  const burst = () => { for (let i = 0; i < 8; i++) events.emit("subagent:jobs-changed", {}); };
  const rows = Array.from({ length: 4 }, (_, i) => ({ index: i, agent: "child" + i, runId: id(i + 1), status: "running" }));
  const update = tokens => {
    save(0, "running", rows);
    for (const row of rows) save(row.index + 1, "running", [{ ...row, tokens }]);
  };
  await lifecycle("session_start");
  update(100);
  const tc = { args: { tasks: rows }, state: {}, outputPad: 1, executionStarted: true };
  const card = renderer.renderCall(tc.args, theme.theme, tc);
  renderer.renderResult({ details: { asyncId: id(0) }, content: [] }, { isPartial: false }, theme.theme, tc);
  await drain();
  assert.equal(paths.length, 5);
  let before = redraws;
  tick();
  assert.equal(redraws, before + 1, "a visible card redraws the pulse");
  paths.length = 0; burst(); visible(false); await drain();
  before = redraws;
  assert.equal(tick, undefined, "a hidden card releases the clock");
  assert.equal(redraws, before, "a hidden card does not redraw the pulse");
  for (let i = 0; i < 3; i++) { burst(); await drain(); }
  assert.deepEqual(paths, [], "a burst, including an already scheduled refresh, does not open hidden files");
  update(700); visible(true); await drain();
  before = redraws;
  tick();
  assert.equal(redraws, before + 1, "the pulse redraws after reveal");
  assert.match(card.render(160).join("\n"), /700 tok/);
  assert.equal(paths.length, 5, "one parent and exactly four child snapshots on reveal");
  paths.length = 0; burst();
  onOpen = () => { onOpen = undefined; visible(false); };
  await drain();
  assert.equal(paths.length, 1, "hide during a parent read must not start reading its children");
  paths.length = 0;
  save(0, "failed", rows.map(row => ({ ...row, status: "failed", tokens: 999 })));
  events.emit("subagent:async-complete", { runId: id(0), status: "failed", error: "\x9b1;48:5:123;4:3mhidden failure\x1b[0m at 12:34; [4:3m" });
  const reason = card.render(160).join("\n");
  assert.match(reason, /hidden failure at 12:34; \[4:3m/);
  assert.doesNotMatch(reason, /:5:123|;4:3mhidden/);
  assert.deepEqual(paths, [], "delivery settles the hidden card without disk access");
  assert.equal(tick, undefined, "a hidden completion has no flash tail");
  visible(true);
  for (let i = 0; i < 200 && !card.render(160).join("").includes("999 tok"); ++i) await new Promise(setImmediate);
  assert.match(card.render(160).join(""), /999 tok/);
  assert.equal(paths.length, 1, "only terminal usage is read on reveal");
  visible(false); paths.length = 0;
  const cold = { ...tc, state: {} }, coldId = id(9);
  const neverPainted = renderer.renderCall(cold.args, theme.theme, cold);
  renderer.renderResult({ details: { asyncId: coldId }, content: [] }, { isPartial: false }, theme.theme, cold);
  save(9, "failed", rows.map(row => ({ ...row, status: "failed", tokens: 999 })));
  events.emit("subagent:async-complete", { runId: coldId, status: "failed", error: "receipt reason" });
  await drain(); assert.deepEqual(paths, []);
  visible(true);
  for (let i = 0; i < 200 && !neverPainted.render(160).join("").includes("999 tok"); ++i) await new Promise(setImmediate);
  const recovered = neverPainted.render(160).join("");
  assert.equal(recovered.match(/999 tok/g)?.length, 4);
  assert.match(recovered, /receipt reason/); assert.equal(paths.length, 1);
  assert.equal(tick, undefined, "reveal does not replay a hidden completion");
  paths.length = 0;
  const group = (palette, toolCallId, live) => {
    const context = { ...tc, toolCallId, state: {}, isPartial: live, executionStarted: live };
    const view = renderer.renderCall(context.args, palette, context);
    return {
      frame: () => view.render(160),
      send(results, isPartial, isError = false) {
        renderer.renderResult({ details: { results } }, { isPartial }, palette, { ...context, isPartial, isError });
      },
    };
  };
  const markers = lines => lines.slice(1).map(line => line.match(/\x1b\[38;[\d;]+m[●◌]/u)?.[0]);
  for (const appearance of ["dark", "light"]) {
    const file = fileURLToPath(new URL(`../themes/solarized-${appearance}.json`, import.meta.url));
    for (const failed of [false, true]) {
      const palette = theme.loadThemeFromPath(file, "truecolor");
      activity.length = 0;
      const live = group(palette, "live", true);
      const queued = live.frame();
      now += 800;
      assert.notDeepEqual(markers(live.frame()), markers(queued));
      assert.ok(queued.slice(1).every(line => plain(line).includes("◌")));
      live.send(rows, true);
      const first = live.frame();
      const lights = markers(first);
      assert.equal(new Set(lights).size, rows.length, "running siblings have distinct phases");
      assert.ok(lights.every(light => light.endsWith("●")));
      live.send(rows.toReversed(), true);
      assert.deepEqual(markers(live.frame()), lights.toReversed(), "phase follows identity, not display order");
      now += 800; tick();
      live.send(rows, true);
      assert.notDeepEqual(markers(live.frame()), lights);
      assert.deepEqual(live.frame().map(plain), first.map(plain));
      const child = { ...rows[0], status: failed ? "failed" : "completed", error: failed ? "child failed" : undefined };
      const partial = [child, ...rows.slice(1)];
      live.send(partial, true);
      const peak = live.frame();
      now += 300; tick();
      live.send(partial, true);
      const halfway = live.frame();
      now += 300; tick();
      const steady = live.frame();
      for (const i of [0, 1]) {
        assert.notEqual(peak[i], halfway[i]);
        assert.notEqual(halfway[i], steady[i]);
        assert.equal(plain(peak[i]), plain(steady[i]));
      }
      if (failed) assert.match(plain(steady[2]), /child failed/);
      now += 400; tick();
      assert.equal(live.frame()[1], steady[1], "identical updates do not restart a child's flash");
      const results = [child, ...rows.slice(1).map(row => ({ ...row, status: "completed" }))];
      live.send(results, false, failed);
      assert.deepEqual(activity, [true, false], "the tail is not an active job");
      const summary = live.frame();
      assert.equal(summary.length, 1);
      now += 300; tick();
      const mid = live.frame();
      assert.notDeepEqual(summary, mid);
      now += 300; before = redraws; tick();
      assert.equal(redraws, before + 1, "paint the final resting tone");
      assert.equal(tick, undefined, "no idle repaint");
      const settled = live.frame();
      assert.notDeepEqual(mid, settled);
      assert.deepEqual(summary.map(plain), settled.map(plain));
      const color = (frame, label) => frame[0].match(new RegExp(`\\x1b\\[38;2;([\\d;]+)m${label}`))[1].split(";").map(Number);
      for (const label of ["child0", "child1"]) {
        const start = color(summary, label), finish = color(settled, label);
        assert.notDeepEqual(start, finish);
        assert.equal(start[0] > start[1], failed && label === "child0", "flash follows individual outcome");
        assert.equal(finish[0] > finish[1], failed && label === "child0", "result preserves individual outcome");
        assert.ok(color(mid, label).every((channel, i) => Math.abs(channel - (start[i] + finish[i]) / 2) <= 1));
      }
      const history = group(palette, "history", false);
      history.send(results, false, failed);
      assert.deepEqual(history.frame(), settled, "history uses normal result tones immediately");
      assert.equal(tick, undefined);
      if (failed) assert.match(plain(settled[0]), /child failed/);
    }
  }
  const interrupted = group(theme.theme, "interrupted", true);
  interrupted.send(rows, true);
  const oneDone = rows.map((row, i) => i ? row : { ...row, status: "completed" });
  interrupted.send(oneDone, true);
  visible(false);
  interrupted.send(oneDone.map((row, i) => i === 1 ? { ...row, status: "failed" } : row), true);
  now += 100;
  visible(true);
  await drain();
  const resumed = interrupted.frame()[0];
  now += 600;
  assert.equal(interrupted.frame()[0], resumed, "neither interrupted nor hidden child flashes replay");
  interrupted.send([], false);
  now += 600; tick();
  const siblings = ["left", "right"].map(id => group(theme.theme, id, true));
  for (const card of siblings) card.send(rows.slice(0, 1), true);
  assert.notDeepEqual(markers(siblings[0].frame()), markers(siblings[1].frame()), "simultaneous single launches breathe independently");
  siblings[0].send([{ agent: "child0", status: "completed" }], false);
  now += 300; tick();
  siblings[1].send([{ agent: "child0", status: "failed" }], false, true);
  now += 300; tick();
  assert.ok(tick, "the later result still needs frames");
  now += 300; tick();
  assert.equal(tick, undefined);
  assert.deepEqual(paths, [], "animation adds no presentation reads");
  branch.push({ type: "message", message: { role: "toolResult", toolName: "subagent", toolCallId: "restored" } });
  await lifecycle("session_start");
  save(10, "completed", [{ agent: "restored", status: "completed" }]);
  const restored = { ...tc, state: {}, toolCallId: "restored", executionStarted: false };
  const restoredView = renderer.renderCall(restored.args, theme.theme, restored);
  renderer.renderResult({ details: { asyncId: id(10) } }, { isPartial: false }, theme.theme, restored);
  await drain();
  assert.equal(tick, undefined, "terminal async history does not flash after disk refresh");
  const snapshot = restoredView.render(160);
  now += 500;
  assert.deepEqual(restoredView.render(160), snapshot);
  const ending = group(theme.theme, "ending", true);
  ending.send([{ agent: "done", status: "completed" }], false);
  assert.ok(tick);
  await lifecycle("session_shutdown");
  assert.equal(tick, undefined, "shutdown cancels the last flash");
  assert.equal(timers.size, 0);
  console.log("PASS: hidden I/O, reveal, independent pulses, live result fades, restoration and shutdown");
} finally {
  mock.restoreAll(); syncBuiltinESMExports(); fs.rmSync(root, { recursive: true, force: true });
}
