import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const agent = join(homedir(), ".pi", "agent");
const modules = process.env.PI_TEST_MODULES ?? join(agent, "install/releases",
  readFileSync(join(agent, "install/current-version"), "utf8").trim(), "node_modules");
const load = path => import(pathToFileURL(join(modules, "@earendil-works", path)));
const { loadExtensions } = await load("pi-coding-agent/dist/core/extensions/loader.js");
const { createEventBus } = await load("pi-coding-agent/dist/core/event-bus.js");
const { ToolExecutionComponent } = await load("pi-coding-agent/dist/modes/interactive/components/tool-execution.js");
const themes = await load("pi-coding-agent/dist/modes/interactive/theme/theme.js");
const { wrapTextWithAnsi } = await load("pi-tui/dist/index.js");
themes.initTheme("dark", false);
const ext = process.argv[2] ?? fileURLToPath(new URL("../extensions/compact-tools.ts", import.meta.url));
const loaded = await loadExtensions([ext], "/tmp", createEventBus());
assert.deepEqual(loaded.errors, []);
const extension = loaded.extensions[0];
const ui = { requestRender() {}, setWidget(_key, factory) { factory(this); } };
const ctx = { mode: "tui", cwd: "/tmp", ui, sessionManager: {
  getEntries: () => [], getBranch: () => [], getSessionId: () => "test", getSessionFile: () => undefined,
} };
let now = 0;
const timers = new Set();
mock.method(Date, "now", () => now);
mock.method(globalThis, "setInterval", callback => { timers.add(callback); return { unref() {} }; });
const emit = async type => {
  for (const handler of extension.handlers.get(type) ?? []) await handler({ type }, ctx);
};
const plain = line => line.replace(/\x1b\[[0-9:;]*m/g, "").trim();
await emit("session_start");
await emit("agent_start");
for (const [label, unit] of [["ASCII", "a".repeat(19)], ["Cyrillic", "я".repeat(9) + "x"], ["CJK", "界".repeat(6) + "a"]]) {
  const c = new ToolExecutionComponent("bash", label, { command: "printf example" }, { outputPad: 1, showImages: false },
    extension.toolRenderers[0]("bash", () => undefined), { requestRender() {} }, "/tmp");
  const result = { content: [{ type: "text", text: Array.from({ length: 1600 }, (_, i) => unit + String(i).padStart(4, "0") + "\n").join("") + "tail" }] };
  c.markExecutionStarted();
  c.updateResult(result, true);
  const tick = () => { now += 100; for (const callback of timers) callback(); };
  now += 601;
  tick();
  function tail(width) { return c.render(width).map(plain).filter(Boolean).slice(1); }
  function expected(width) {
    const rows = wrapTextWithAnsi(result.content[0].text, width - 2);
    return rows.length > 5 ? [...rows.slice(-4), `… ${rows.length - 4} earlier lines`] : rows;
  }
  const check = width => assert.deepEqual(tail(width), expected(width));
  check(80);
  const saved = c.rendererState.bashTail;
  const samples = [];
  for (let i = 0; i < 35; i++) {
    const start = performance.now();
    tick(); c.render(80);
    if (i >= 5) samples.push(performance.now() - start);
  }
  check(80);
  if (!process.argv[2]) {
    assert.ok(saved?.rows.length);
    assert.strictEqual(c.rendererState.bashTail.rows, saved.rows, "spinner ticks reuse the wrap result");
  }
  console.log(`${label}: ${Buffer.byteLength(result.content[0].text)} bytes, median tick + render ${samples.sort((a,b) => a-b)[15].toFixed(3)} ms (n=30)`);
  check(22);
  result.content[0].text += "\nещё";
  c.updateResult(result, true);
  check(80);
  result.content[0].text = "замена\n短い";
  c.updateResult(result, true);
  check(80);
  result.content[0].text = "строка\n漢字";
  c.updateResult(result, true);
  check(80);
  c.setExpanded(true);
  assert.ok(c.render(80).map(plain).includes("строка"));
  c.setExpanded(false);
  check(80);
  c.updateResult({ content: [{ type: "text", text: "aborted" }], isError: true }, false);
  assert.doesNotMatch(c.render(80).join(""), /строка|漢字/);
}
const expanded = (id, result) => {
  const c = new ToolExecutionComponent("bash", id, { command: "printf example", timeout: 2 }, { outputPad: 1, showImages: false },
    extension.toolRenderers[0]("bash", () => undefined), ui, "/tmp");
  c.markExecutionStarted();
  c.setExpanded(true);
  c.updateResult(result, true);
  return c;
};
const text = value => ({ content: [{ type: "text", text: value }] });
const log = Array.from({ length: 850 }, (_, i) => `\x1b[32m${i}\x1b[0m building package with colored output`).join("\n");
const changing = expanded("changing", text(""));
changing.setExpanded(false);
if (!process.argv[2]) {
  now += 249;
  changing.updateResult(text("first data"), true);
  assert.doesNotMatch(changing.render(112).map(plain).join(""), /first data/);
  now++;
  for (const tick of timers) tick();
  assert.ok(changing.render(112).map(plain).includes("first data"));
} else now += 601;
const token = "ab!09~".repeat(8192);
for (const [source, cleaned = source] of [
  [token], [token + "\nend"], [token + "\n1\n2\n3\n4\n5"], ["a".repeat(90)], ["b".repeat(91)],
  ["\x1b[32m" + token + "\x1b[0m\x1b[2J", token], ["one two  three ".repeat(90)],
  ["abc\tdef\n\n" + "界e\u0301👨‍👦".repeat(100)], ["я".repeat(500) + "\n" + token + "\nend"],
]) {
  changing.updateResult(text(source), true);
  for (const width of [20, 112]) {
    changing.render(width);
    if (process.argv[2] && !changing.rendererState.bashTail) continue;
    const reference = wrapTextWithAnsi(cleaned, width - 2);
    assert.deepEqual(changing.rendererState.bashTail.rows, reference.length > 5
      ? [...reference.slice(-4), `… ${reference.length - 4} earlier lines`] : reference);
  }
}
for (const [label, open, source] of [["48 KiB token", false, token], ["850 colored lines", true, log]]) {
  changing.setExpanded(open);
  const times = [];
  for (let i = 0; i < 46; i++) {
    const start = performance.now();
    changing.updateResult(text(source + i), true);
    changing.render(112);
    if (i >= 5) times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  console.log(`Changing ${label}: median ${times[20].toFixed(3)} ms, p95 ${times[38].toFixed(3)} ms (n=41)`);
}
changing.updateResult(text("done"), false);
const cards = Array.from({ length: 4 }, (_, i) => expanded(`log-${i}`, text(log)));
const first = cards.map(c => c.render(112));
const bodies = cards.map(c => c.resultRendererComponent.render(112));
const samples = [];
for (let i = 0; i < 46; i++) {
  now += 120;
  const start = performance.now();
  for (const callback of timers) callback();
  const frames = cards.map(c => c.render(112));
  if (i >= 5) samples.push(performance.now() - start);
  for (const [j, frame] of frames.entries()) {
    assert.deepEqual(frame.slice(-bodies[j].length), bodies[j]);
    if (!process.argv[2]) assert.ok(cards[j].resultRendererComponent.render(112) === bodies[j], "ticks reuse body rows");
  }
}
assert.notDeepEqual(cards[0].render(112), first[0], "the header still animates");
samples.sort((a, b) => a - b);
console.log(`4 expanded Bash × 850 colored lines: median ${samples[20].toFixed(3)} ms, p95 ${samples[38].toFixed(3)} ms (n=41)`);
for (const c of cards) c.updateResult(text(log), false);

const result = text("\x1b[31mred\x1b[0m\t界\x1b[2J\x1b]0;unsafe\x07\n" + "long line ".repeat(12));
const c = expanded("changes", result);
const body = (width = 80) => c.resultRendererComponent.render(width);
function checkBody(previous, width = 80, partial = true) {
  const fresh = extension.toolRenderers[0]("bash", () => undefined).renderResult(result,
    { expanded: true, isPartial: partial }, themes.theme,
    { state: {}, outputPad: c.outputPad, args: c.args, isError: Boolean(result.isError) });
  const rows = body(width);
  assert.deepEqual(rows, fresh.render(width));
  assert.notStrictEqual(rows, previous);
  assert.doesNotMatch(rows.join(""), /\x1b\[2J|\x1b\]|\x07/);
  return rows;
}
let rows = checkBody();
assert.match(rows.join(""), /\x1b\[31mred/);
rows = checkBody(rows, 20);
rows = checkBody(rows);
c.setOutputPad(3);
rows = checkBody(rows);
result.content[0].text = result.content[0].text.replace("red", "new");
c.updateResult(result, true);
rows = checkBody(rows);
result.content.push({ type: "text", text: "late stderr" });
c.updateResult(result, true);
rows = checkBody(rows);
for (const mode of ["truecolor", "256color"]) {
  const path = fileURLToPath(new URL("../themes/solarized-light.json", import.meta.url));
  themes.setThemeInstance(themes.loadThemeFromPath(path, mode));
  c.invalidate();
  rows = checkBody(rows);
}
c.setExpanded(false);
assert.equal(c.rendererState.bashLayout, undefined);
c.setExpanded(true);
rows = checkBody(rows);
c.updateResult(structuredClone(result), false);
if (!process.argv[2]) assert.strictEqual(body(), rows, "matching success reuses the last layout");
assert.equal(c.rendererState.bashLayout, undefined);
for (const message of [undefined, "exit code: 9", "aborted", "Command timed out after 2 seconds", "late success"]) {
  result.isError = false;
  c.updateResult(result, true);
  rows = body();
  result.isError = message !== "late success";
  if (message !== undefined) result.content = text(message).content;
  c.updateResult(result, false);
  checkBody(rows, 80, false);
  assert.equal(c.rendererState.bashLayout, undefined);
}
await emit("agent_end");
mock.restoreAll();
