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
const { visibleWidth, rgbColor, mixColors } = await import("@earendil-works/pi-tui");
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

function fixture(t, state, options) {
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
  const tui = { requestRender() { redraws++; }, focusedComponent: {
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
  roster.setContext({ hasUI: true, ui });
  t.after(() => roster.dispose());
  return { roster, timers, inspected, setTheme, key: data => onKey(data), frame: width => widget.render(width),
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
});

test("FleetView groups completed workflow steps and lays out actual child tokens on wide and narrow terminals", t => {
  const children = [linked(1, "skeptic", 28_700, 25_700), linked(2, "performance-audit", 19_600, 13_900), linked(3, "skeptic", 40_800, 38_100)];
  const workflow = workflowWith([...children.map(child => child.steps[0]), ...Array.from({ length: 3 }, (_, i) => step(`done-${i}`, `old-${i}`, "complete"))]);
  const f = fixture(t, stateWith(workflow, children));
  assert.equal(f.frame(160).length, 1, "the collapsed footer is still a one-row summary");
  assert.deepEqual(f.key("\x1b[B"), { consume: true });
  for (const appearance of ["dark", "light"]) {
    const theme = f.setTheme(appearance);
    const frame = f.frame(160);
    const rows = plain(frame);
    assert.match(rows[3], /workflow · 3\/6 done · 3 active +7m 35s$/);
    assert.match(rows[4], /● skeptic #1 +· Astra xhigh +48s · 25\.7k window · 28\.7k spent$/);
    assert.match(rows[5], /● performance-audit · Astra xhigh +48s · 13\.9k window · 19\.6k spent$/);
    assert.match(rows[6], /● skeptic #2 +· Astra xhigh +48s · 38\.1k window · 40\.8k spent$/);
    assert.equal(rows[4].indexOf("Astra"), rows[5].indexOf("Astra"));
    assert.equal(rows[5].length, rows[6].length);
    assert.match(rows[7], /^ +… 3 completed steps$/);
    assert.doesNotMatch(rows.join("\n"), /checklist|old-[0-9]|bottleneck|usage on child rows|more rows|openai-codex/);
    const quietStyle = appearance === "light"
      ? { fg: mixColors(theme.colors.borderMuted, rgbColor(255, 249, 234), 0.20, "srgb"), dim: true }
      : { fg: rgbColor(89, 102, 106) };
    assert.ok(frame[7].includes(theme.style("… 3 completed steps", quietStyle)));
    assert.ok(frame[4].includes(theme.style("48s · 25.7k window · 28.7k spent", quietStyle)));
    assert.ok(frame.every(line => visibleWidth(line) <= 96));
    const narrow = plain(f.frame(45)).join("\n");
    assert.doesNotMatch(narrow, /window/);
    assert.match(narrow, /skeptic #1 +48s · 28\.7k spent/);
    assert.match(narrow, /workflow · 3\/6 done · 3 active +7m 35s/);
    for (const width of [1, 2, 12, 26, 45, 65, 100]) {
      assert.ok(f.frame(width).every(line => visibleWidth(line) <= width));
    }
  }
  const pulse = [...f.timers.values()].find(({ ms }) => ms < 500);
  assert.ok(pulse, "animation is independent of the status refresh");
  const first = f.frame(100)[4];
  const redraws = f.redraws();
  f.advance(400);
  pulse.tick();
  assert.ok(f.redraws() > redraws);
  assert.notEqual(f.frame(100)[4], first);
  assert.equal(plain(f.frame(100))[4], stripVTControlCharacters(first));
  f.key("\x1b");
  assert.equal(f.frame(100).length, 1);
  assert.ok([...f.timers.values()].every(({ ms }) => ms >= 500), "closing the roster stops the pulse");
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
  f.key("j");
  assert.equal(f.roster.selectedKey, "async:child-1:0");
  for (let i = 0; i < 10; i++) f.key("j");
  const bottom = plain(f.frame(100)).join("\n");
  assert.match(bottom, /↑ \d+ more rows/);
  assert.match(bottom, /bottleneck · failed · auditor/);
  assert.match(bottom, /… 1 completed step$/);
  assert.doesNotMatch(bottom, /↓ \d+ more rows/);
  f.key("k");
  assert.match(plain(f.frame(100)).join("\n"), /↓ 1 more row/);
  assert.deepEqual(f.key("\r"), { consume: true });
  await Promise.resolve();
  assert.deepEqual(f.inspected, ["async:child-1:0"]);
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
