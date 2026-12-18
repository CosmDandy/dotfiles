import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

const { PI_TEST_MODULES, PI_TEST_SUBAGENTS } = process.env;
assert.ok(PI_TEST_MODULES && PI_TEST_SUBAGENTS, "set PI_TEST_MODULES and PI_TEST_SUBAGENTS to the Nix-built module directories");
const parentURL = pathToFileURL(join(PI_TEST_MODULES, "test.mjs")).href;
registerHooks({ resolve(specifier, context, next) {
  return next(specifier, specifier.startsWith("@earendil-works/") ? { ...context, parentURL } : context);
} });
const { visibleWidth } = await import("@earendil-works/pi-tui");
const pkg = join(PI_TEST_SUBAGENTS, "pi-subagents", "bundle");
const { SubagentFleetStatus } = await import(pathToFileURL(join(pkg, "chunk-ZWGOHOGI.js")));
const themes = await import(pathToFileURL(join(PI_TEST_MODULES, "@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js")));

const started = 52_000;
const model = "openai-codex/gpt-6.2-astra";
const step = (workflowKey, agent, status, usage = {}, thinking = "xhigh") => ({
  workflowKey, agent, status, startedAt: started, model, thinking, tokens: usage,
});
const linked = (index, agent, total, window) => ({
  asyncId: `child-${index}`, mode: "single", workflowKey: `lane-${index}`, parentWorkflowRunId: "workflow", status: "running",
  startedAt: started, steps: [step(`lane-${index}`, agent, "running", { total, window })],
});
const stateWith = (workflow, children) => ({
  foregroundControls: new Map(),
  asyncJobs: new Map([workflow, ...children].map(job => [job.asyncId, job])),
});
const workflowWith = steps => ({ asyncId: "workflow", mode: "workflow", status: "running", startedAt: -355_000, steps });
const plain = lines => lines.map(stripVTControlCharacters);

function fixture(t, state, options, sessionManager) {
  let now = 100_000;
  const timers = new Map();
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setInterval", (tick, ms) => {
    const handle = { unref() {} };
    timers.set(handle, { tick, ms });
    return handle;
  });
  t.mock.method(globalThis, "clearInterval", handle => timers.delete(handle));
  let widget, onKey, redraws = 0;
  const inspected = [];
  const roster = new SubagentFleetStatus(state, id => { inspected.push(id); }, options);
  const tui = { terminal: { rows: 39 }, requestRender() { redraws++; }, focusedComponent: {
    render() {}, invalidate() {}, handleInput() {}, getText() {}, setText() {},
  } };
  let theme;
  const mount = factory => factory?.(tui, theme);
  let factory;
  const ui = {
    onTerminalInput(handler) { onKey = handler; return () => { onKey = undefined; }; },
    getEditorText() { return ""; },
    setWidget(_key, next) { widget?.dispose?.(); factory = next; widget = mount(next); },
  };
  function setTheme(appearance) {
    theme = themes.loadThemeFromPath(fileURLToPath(new URL(`../themes/solarized-${appearance}.json`, import.meta.url)), "truecolor");
    widget = mount(factory);
    return theme;
  }
  setTheme("dark");
  roster.setContext({ hasUI: true, ui, sessionManager });
  t.after(() => roster.dispose());
  return { roster, timers, inspected, setTheme, tui, key: data => onKey(data), frame: width => widget.render(width),
    advance(ms) { now += ms; }, redraws: () => redraws };
}

test("FleetView highlights only blocking requests until reply", t => {
  const job = linked(1, "basic", 500, 300);
  job.steps[0].startedAt = 91_000;
  const state = stateWith(workflowWith(job.steps), [job]);
  const request = { runId: job.asyncId, agent: "basic", childIndex: 0, expectsReply: true };
  state.fleetRequests = new Map([["req", request]]);
  const f = fixture(t, state);
  assert.match(plain(f.frame(120))[0], /1 active agent · 1 waiting/);
  f.key("\x1b[B");
  const frame = () => plain(f.frame(120)).join("\n");
  assert.match(frame(), /\? basic/);
  assert.doesNotMatch(frame(), /9s/);
  state.fleetRequests.clear();
  f.roster.refresh();
  assert.match(frame(), /● basic/);
  assert.doesNotMatch(frame(), /\? basic/);
  state.fleetRequests.set("update", { ...request, expectsReply: false });
  f.advance(1000);
  f.roster.refresh();
  assert.match(frame(), /● basic.*10s/);
  job.steps[0].activityState = "active_long_running";
  f.roster.refresh();
  assert.match(frame(), /● basic/);
  job.steps[0].activityState = "needs_attention";
  f.roster.refresh();
  assert.match(frame(), /! basic/);
  state.fleetRequests.set("reply", request);
  f.roster.refresh();
  assert.match(frame(), /[?] basic/);
});

test("FleetView groups completed workflow steps and lays out actual child tokens on wide and narrow terminals", t => {
  const children = [linked(1, "skeptic", 28_700, 25_700), linked(2, "performance-audit", 19_600, 13_900), linked(3, "skeptic", 40_800, 38_100)];
  Object.assign(children[0].steps[0], { contextLimit: 100_000, checklist: "1/3" });
  Object.assign(children[1].steps[0], { contextLimit: 200_000, checklist: "0/2" });
  const workflow = workflowWith([...children.map(child => child.steps[0]), ...Array.from({ length: 3 }, (_, i) => step(`done-${i}`, `old-${i}`, "complete"))]);
  const f = fixture(t, stateWith(workflow, children));
  assert.equal(f.frame(160).length, 1, "the collapsed footer is still a one-row summary");
  assert.deepEqual(f.key("\x1b[B"), { consume: true });
  for (const appearance of ["dark", "light"]) {
    const theme = f.setTheme(appearance);
    const frame = f.frame(160);
    const rows = plain(frame);
    assert.equal(rows.length, 4);
    assert.match(rows[0], /^  Agents  3\/6 done · 7m 35s +Progress +Model +Time +Context +Tokens *$/);
    assert.match(rows[1], /^ {6}● skeptic #1 +1\/3 +Astra xhigh +48s +26% +28\.7k$/);
    assert.match(rows[2], /^ {6}● performance-audit +0\/2 +Astra xhigh +48s +7% +19\.6k$/);
    assert.match(rows[3], /^ {6}● skeptic #2 +— +Astra xhigh +48s +— +40\.8k$/);
    assert.equal(rows[1].indexOf("Astra"), rows[0].indexOf("Model"));
    assert.equal(rows[2].length, rows[3].length);
    assert.doesNotMatch(rows.join("\n"), /checklist|old-[0-9]|bottleneck|main|workflow|inspect|more rows|openai-codex|[├└]/);
    assert.ok(frame[0].includes(theme.fg("dim", "Context")));
    assert.ok(frame[1].includes(theme.style("skeptic #1", { fg: "text", bold: true })));
    assert.ok(frame[1].includes(theme.fg("muted", "    26%")));
    const narrow = plain(f.frame(40)).join("\n");
    assert.doesNotMatch(narrow, /Progress|Time|Model|Astra|Window|Spent/);
    assert.match(narrow, /^ Agents  3\/6 +Ctx Tokens/m);
    assert.match(narrow, /^  ● skeptic #1 +26% +28\.7k/m);
    f.key("j");
    for (const width of [40, 48, 75]) {
      const phone = plain(f.frame(width));
      assert.equal(phone.length, 5);
      assert.equal(phone[2], "    Astra xhigh · 48s · 1/3 steps");
      assert.match(phone[3], /^  ● performance-audit +7% +19\.6k/);
    }
    f.key("k");
    for (const width of [1, 2, 12, 21, 26, 28, 45, 65, 76, 80, 90, 100]) {
      assert.ok(f.frame(width).every(line => visibleWidth(line) <= width));
    }
  }
  const pulse = [...f.timers.values()].find(({ ms }) => ms < 500);
  assert.ok(pulse, "animation is independent of the status refresh");
  const first = f.frame(100)[1];
  const redraws = f.redraws();
  f.advance(400);
  pulse.tick();
  assert.ok(f.redraws() > redraws);
  assert.notEqual(f.frame(100)[1], first);
  assert.equal(plain(f.frame(100))[1], stripVTControlCharacters(first));
  f.key("\x1b");
  assert.equal(f.frame(100).length, 1);
  assert.ok([...f.timers.values()].every(({ ms }) => ms >= 500), "closing the roster stops the pulse");
});

test("FleetView highlights one full row and inspects the correct concurrent workflow", async t => {
  const first = linked(1, "basic", 500, 300);
  const second = { ...linked(2, "basic", 900, 600), parentWorkflowRunId: "another" };
  second.steps[0].label = "A long task label that must be clipped";
  const another = { ...workflowWith(second.steps), asyncId: "another", startedAt: started - 1000 };
  const one = { ...workflowWith(first.steps), toolCallId: "call-1" };
  another.toolCallId = "call-2";
  const getBranch = t.mock.fn(() => [{ message: { role: "assistant", content: [
    { type: "toolCall", id: one.toolCallId, arguments: { label: "Profile Pi latency" } },
    { type: "toolCall", id: another.toolCallId, arguments: { label: "Profile dev tools" } },
  ] } }]);
  const f = fixture(t, stateWith(one, [first, another, second]), {}, { getBranch });
  assert.equal(getBranch.mock.callCount(), 0);
  f.key("\x1b[B");
  for (const appearance of ["dark", "light"]) {
    const theme = f.setTheme(appearance);
    const bg = theme.getBgAnsi("selectedBg");
    const check = (index, width = 120) => {
      const lines = f.frame(width);
      assert.deepEqual(lines.flatMap((line, i) => line.includes(bg) ? [i] : []), [index]);
      assert.equal(visibleWidth(lines[index]), Math.max(...lines.map(line => visibleWidth(line))));
      assert.doesNotMatch(plain(lines).join("\n"), />/);
      for (const part of lines[index].split("\x1b[0m")) assert.ok(part.startsWith(bg));
    };
    const rows = plain(f.frame(147));
    assert.match(rows[0], /^  Profile Pi latency  0\/1 done/);
    assert.equal(rows[2], "");
    assert.match(rows[3], /^  Profile dev tools  0\/1 done/);
    assert.match(rows[4], /A long task label that must be clipped/);
    assert.doesNotMatch(rows[4], /\(basic\)/);
    check(0);
    for (const index of [1, 3, 4]) {
      f.key("j");
      check(index);
    }
    check(4, 40);
    assert.equal(f.roster.selectedKey, "async:child-2:0");
    for (let i = 0; i < 3; i++) f.key("k");
  }
  assert.equal(getBranch.mock.callCount(), 2);
  f.key("j");
  f.key("j");
  f.key("\r");
  await Promise.resolve();
  assert.deepEqual(f.inspected, ["async:another"]);
});

test("FleetView separates terminal steps from viewport overflow and preserves the inspector key", async t => {
  const child = linked(1, "skeptic", 7800, 7000);
  const workflow = workflowWith([child.steps[0], step("closed", "finished", "complete"), step("failed", "auditor", "failed"),
    ...Array.from({ length: 4 }, (_, i) => step(`pending-${i}`, i === 0 ? "検証チーム" : `pending-${i}`, "pending"))]);
  const f = fixture(t, stateWith(workflow, [child]), { maxAgentRows: 4 });
  f.key("\x1b[B");
  const top = plain(f.frame(100)).join("\n");
  assert.match(top, /↓ \d+ more rows/);
  assert.match(top, /◌ pending-0 \(検証チーム\)/);
  assert.doesNotMatch(top, /completed step/);
  f.key("j");
  assert.equal(f.roster.selectedKey, "async:child-1:0");
  for (let i = 0; i < 10; i++) f.key("j");
  const bottom = plain(f.frame(100)).join("\n");
  assert.match(bottom, /↑ \d+ more rows/);
  assert.match(bottom, /bottleneck · failed · auditor/);
  assert.match(bottom, /Agents  1\/7 done/);
  assert.doesNotMatch(bottom, /↓ \d+ more rows/);
  f.key("k");
  assert.match(plain(f.frame(100)).join("\n"), /↓ 1 more row/);
  assert.deepEqual(f.key("\r"), { consume: true });
  await Promise.resolve();
  assert.deepEqual(f.inspected, ["async:child-1:0"]);
});

test("FleetView fits eight tasks in Rex and keeps the header visible after resize", t => {
  const children = Array.from({ length: 8 }, (_, i) => linked(i, "basic", 5000, 1234));
  children[0].steps[0].label = "調査 Session storage costs and persistence";
  const f = fixture(t, stateWith(workflowWith(children.map(child => child.steps[0])), children));
  f.key("\x1b[B");
  const frame = plain(f.frame(147));
  assert.equal(frame.length, 9);
  assert.match(frame[1], /調査 Session storage costs and persistence/);
  assert.equal(visibleWidth(frame[1]), visibleWidth(frame[8]));
  f.tui.terminal.rows = 15;
  for (let i = 0; i < 8; i++) f.key("j");
  const scrolled = plain(f.frame(80));
  assert.match(scrolled[0], /↑ .*more rows/);
  assert.match(scrolled[1], /0\/8 done .*Model/);
  assert.match(scrolled.at(-1), /basic #7/);
  f.key("\x1b");
  f.key("\x1b[B");
  f.key("k");
  assert.equal(f.frame(80).length, 1);
});

test("FleetView distinguishes failed and unresolved host gates from passed gates", t => {
  const workflow = workflowWith([step("next", "skeptic", "pending")]);
  workflow.hostSteps = ["pass", "fail", "inconclusive", undefined].map((verdict, i) => ({
    version: 1, kind: "host-step", monitorKind: "gate", id: `gate-${i}`,
    label: `${verdict ?? "missing"}-gate`, state: "done", updatedAt: started,
    ...(verdict ? { verdict } : {}),
  }));
  const f = fixture(t, stateWith(workflow, []));
  f.key("\x1b[B");
  const text = plain(f.frame(100)).join("\n");
  assert.match(text, /✗ fail-gate/);
  assert.match(text, /! inconclusive-gate/);
  assert.match(text, /! missing-gate/);
  assert.doesNotMatch(text, /\bpass-gate/);
});
