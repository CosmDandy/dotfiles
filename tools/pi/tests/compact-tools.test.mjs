import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mock } from "node:test";

const agentDir = join(homedir(), ".pi", "agent");
const modules = process.env.PI_TEST_MODULES ?? join(agentDir, "install", "releases",
  readFileSync(join(agentDir, "install", "current-version"), "utf8").trim(), "node_modules");
const load = path => import(pathToFileURL(join(modules, path)).href);
const { loadExtensions } = await load("@earendil-works/pi-coding-agent/dist/core/extensions/loader.js");
const { ToolExecutionComponent } = await load("@earendil-works/pi-coding-agent/dist/modes/interactive/components/tool-execution.js");
const themes = await load("@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js");
const { mixColors, rgbColor, ScrollView, Text, visibleWidth, wrapTextWithAnsi, setCapabilityOverrides } = await load("@earendil-works/pi-tui/dist/index.js");
const { generateDiffString, generateUnifiedPatch } = await load("@earendil-works/pi-coding-agent/dist/core/tools/edit-diff.js");
const { createEditToolDefinition } = await load("@earendil-works/pi-coding-agent/dist/core/tools/edit.js");
setCapabilityOverrides({ trueColor: true });
themes.initTheme("dark", false);
const extensionPath = fileURLToPath(new URL("../extensions/compact-tools.ts", import.meta.url));
const { createEventBus } = await load("@earendil-works/pi-coding-agent/dist/core/event-bus.js");
const events = createEventBus();
const loaded = await loadExtensions([extensionPath], "/tmp", events);
assert.deepEqual(loaded.errors, []);
const extension = loaded.extensions[0];
assert.equal(extension.tools.size, 0, "rendering must not replace tool execution");
const resolve = extension.toolRenderers[0];

let sessionEntries = [];
const ctx = { mode: "tui", cwd: "/tmp", ui: {
  setWidget(key, factory, options) {
    assert.equal(key, "dotfiles:subagent-chat-redraw");
    assert.equal(options.placement, "belowEditor");
    assert.deepEqual(factory({ motionClock, requestRender() { redraws++; } }).render(100), []);
  },
}, sessionManager: {
  getEntries: () => sessionEntries, getBranch: () => sessionEntries,
  getSessionId: () => "test-session", getSessionFile: () => undefined,
} };
const timers = new Set();
let now = 0, redraws = 0;
let onRedraw;
mock.method(Date, "now", () => now);
const motionClock = {
  request: tick => timers.add(tick),
  cancel: tick => timers.delete(tick),
  setHidden(hidden) { if (hidden) timers.clear(); },
};
function advance(ms) {
  now += ms;
  for (const tick of [...timers.values()]) tick();
}
async function emit(type, event = {}) {
  let result;
  for (const handler of extension.handlers.get(type) ?? []) {
    result = await handler({ type, ...event }, ctx) ?? result;
  }
  return result;
}
const darkMetadata = { fg: rgbColor(70, 93, 101), dim: false };
const argumentStyle = theme => ({ fg: theme.appearance === "dark" ? rgbColor(88, 110, 117) : theme.colors.dim });
const metadataStyle = theme => theme.appearance === "light"
  ? { fg: mixColors(theme.colors.borderMuted, rgbColor(255, 249, 234), 0.20, "srgb"), dim: true }
  : darkMetadata;
const failureStyle = theme => ({ fg: mixColors(theme.colors.toolOutput, theme.colors.error, 0.58, "srgb") });
const successStyle = theme => ({ fg: mixColors(theme.colors.success, rgbColor(0, 0, 0), theme.appearance === "dark" ? 0.12 : 0.25, "srgb") });
const plain = text => text.replace(/\x1b\[[0-9;]*m/g, "");
const boldText = line => [...line.matchAll(/\x1b\[1m(.*?)(?:\x1b\[(?:0|22)?m|$)/g)]
  .map(([, span]) => plain(span)).join("");
const rows = (component, width = 100) => component.render(width).map(plain).filter(Boolean);
const body = component => rows(component).join("\n");
function tool(name, args, id = name, cwd = "/tmp") {
  const renderers = resolve(name, () => undefined);
  return new ToolExecutionComponent(name, id, args, { outputPad: 1, showImages: false }, renderers,
    { requestRender() { redraws++; onRedraw?.(); } }, cwd);
}
function finish(component, text, isError = false, details, durationMs) {
  component.updateResult({ content: [{ type: "text", text }], details, isError, durationMs }, false);
}
try {
  await emit("session_start");
  await emit("agent_start");
  for (const appearance of ["dark", "light"]) {
    const path = fileURLToPath(new URL("../themes/solarized-" + appearance + ".json", import.meta.url));
    const theme = themes.loadThemeFromPath(path, "truecolor");
    themes.setThemeInstance(theme);
    const run = async (name, args, id, result = {}, isError = false, output = "done") => {
      const card = tool(name, args, id);
      card.setArgsComplete();
      await emit("tool_execution_start", { toolName: name, toolCallId: id, args });
      card.markExecutionStarted();
      card.render(100);
      await emit("tool_execution_end", { toolName: name, toolCallId: id, result, isError });
      finish(card, output, isError, result, 15_000);
      return card;
    };
    const wave = await run("bash", { command: "pause 1234567890123456789" }, "wave");
    const failed = await run("bash", { command: "false" }, "failed", {}, true);
    const comparison = await run("bash", { command: "git diff --no-index a b" }, "diff",
      { shellOutcome: { kind: "exit", exitCode: 1 } }, true, "diff --git a/a b/b\n--- a/a\n+++ b/b");
    const cancelled = await run("bash", { command: "sleep 99" }, "cancelled", { shellOutcome: { kind: "cancelled" } }, true);
    const read = await run("read", { path: "test.txt" }, "read-glow");
    const cm = await run("codemode", { code: "privateScript()" }, "cm-glow", { calls: [
      { name: "read", id: "bad", status: "error", args: '{"path":"test.txt"}' },
    ] });
    assert.equal(timers.size, 1, "all finishing tools share the running clock");
    const frame = card => card.render(100).join("");
    const sample = () => [wave, failed, comparison, cancelled, read, cm].map(frame);
    const first = sample();
    const crest = line => {
      const levels = [...line.split("shell        ")[1].matchAll(/\x1b\[38;2;(\d+);\d+;\d+m([\w ]+)/g)]
        .flatMap(([, red, text]) => Array(text.length).fill(Number(red))).slice(0, 25);
      return levels.indexOf(appearance === "light" ? Math.min(...levels) : Math.max(...levels));
    };
    const before = redraws;
    advance(60);
    assert.equal(redraws, before + 1);
    const peak = sample();
    advance(120);
    const valley = sample();
    assert.ok(crest(first[0]) < crest(peak[0]) && crest(peak[0]) < crest(valley[0]), "the crest coasts to the edge");
    advance(120);
    const second = sample();
    advance(180);
    const warm = sample();
    advance(480);
    const cooler = sample();
    advance(540);
    assert.equal(timers.size, 0, "last glow frame retires the clock");
    const cold = sample();
    for (const rows of [first, peak, valley, second, warm, cooler]) assert.deepEqual(rows.map(plain), cold.map(plain));
    assert.ok(!first[0].includes(theme.style("15.0 s", metadataStyle(theme))));
    assert.ok(warm[0].includes(theme.style("15.0 s", metadataStyle(theme))));
    for (const i of [0, 4, 5]) {
      assert.notEqual(warm[i], cooler[i]);
      assert.notEqual(cooler[i], cold[i]);
    }
    const flash = appearance === "light" ? rgbColor(179, 28, 35) : rgbColor(255, 67, 60);
    assert.ok(peak[1].includes(theme.style("shell        ", { fg: flash })));
    for (const [i, label] of [[0, "shell"], [5, "codemode"]]) {
      for (const rows of [first, warm, cooler]) {
        const prefix = rows[i].split(/ {2,}/)[0];
        assert.equal(plain(prefix).trim(), label);
        assert.doesNotMatch(prefix, /\x1b\[2m/, "the active label is never faint");
      }
      assert.ok(cold[i].includes(theme.style(label.padEnd(13), metadataStyle(theme))));
    }
    const red = theme.style("shell        ", failureStyle(theme));
    assert.ok(cold[1].includes(red) && valley[1].includes(red));
    assert.ok(!peak[1].includes(red) && !second[1].includes(red));
    assert.notEqual(peak[1], second[1]);
    assert.equal(warm[1], cold[1]);
    assert.match(plain(cold[2]), /Differences/);
    assert.match(plain(cold[3]), /Cancelled/);
    assert.equal(first[3], cold[3], "cancellation does not signal success");
    assert.ok(!cold[2].includes(red) && !cold[3].includes(red));
    assert.doesNotMatch(plain(first[5]), /privateScript/);
    const failedRead = theme.style("read", { ...failureStyle(theme), bold: true });
    assert.ok(cold[5].includes(failedRead) && !peak[5].includes(failedRead));
    wave.invalidate();
    assert.deepEqual(sample(), cold);
    assert.equal(timers.size, 0);
    for (const error of [false, true]) {
      const id = "expanded-" + error;
      const job = tool("bash", { command: "sleep 10" }, id);
      job.setArgsComplete();
      job.markExecutionStarted();
      job.render(100);
      job.setExpanded(true);
      advance(210);
      await emit("tool_execution_end", { toolName: "bash", toolCallId: id, result: {}, isError: error });
      finish(job, "done", error, {}, 400);
      advance(60);
      const lit = job.render(100);
      advance(120);
      const next = job.render(100);
      advance(120);
      const last = job.render(100);
      advance(1200);
      const rest = job.render(100);
      assert.notEqual(lit[1], next[1]);
      assert.notEqual(last[1], next[1]);
      assert.deepEqual(lit.map(plain), rest.map(plain));
      assert.deepEqual(lit.slice(2), rest.slice(2));
      assert.equal(timers.size, 0);
    }
    const history = tool("bash", { command: "git --no-pager status --short" }, "restored");
    finish(history, "one\ntwo\nthree\nfour\nfive\nsix\nseven\n\x1b[38;5;300mextra\x1b[0m");
    const closed = history.render(80);
    assert.equal(timers.size, 0, "history does not replay a completion");
    history.setExpanded(true, true);
    const initial = history.render(80);
    advance(210);
    assert.deepEqual(initial.map(plain), history.render(80).map(plain));
    assert.notDeepEqual(initial, history.render(80));
    history.setExpanded(true);
    const sibling = tool("bash", { command: "pwd" }, "sibling");
    finish(sibling, "directory");
    sibling.render(80);
    sibling.setExpanded(true);
    const dimSibling = sibling.render(80);
    const dim = history.render(80);
    advance(40);
    const rising = history.render(80);
    advance(170);
    const shown = history.render(80);
    assert.notDeepEqual(dimSibling, sibling.render(80), "Ctrl+O lights each opened block");
    assert.deepEqual(dim.map(plain), shown.map(plain));
    assert.deepEqual(rising.map(plain), shown.map(plain));
    const top = dim.findIndex(row => row.includes("one"));
    const bottom = dim.findIndex(row => row.includes("seven"));
    assert.notEqual(dim[top], rising[top]);
    assert.equal(dim[bottom], rising[bottom]);
    assert.notEqual(rising[bottom], shown[bottom]);
    assert.equal(timers.size, 0);
    history.setExpanded(false);
    assert.deepEqual(history.render(80), closed);
    history.setExpanded(true);
    advance(40);
    history.setExpanded(false);
    assert.equal(timers.size, 0, "closing cancels the reveal");
    const hidden = await run("bash", { command: "pwd" }, "hidden");
    events.emit("dotfiles:pane-hidden", true);
    assert.equal(timers.size, 0);
    const still = frame(hidden);
    events.emit("dotfiles:pane-hidden", false);
    advance(120);
    assert.equal(frame(hidden), still);
  }
  now = 0;
  themes.initTheme("dark", false);
  const { VimTranscript } = await load("@earendil-works/pi-coding-agent/dist/modes/interactive/vim-transcript.js");
  for (const width of [40, 100]) {
    const chat = new VimTranscript(() => viewport, () => 0, () => {}, () => {}, assert.fail);
    const viewport = new ScrollView(chat);
    const first = tool("bash", { command: "git status -sb" }, "before-group");
    finish(first, "clean");
    const batch = tool("codemode", { code: "await run()" }, "anchored");
    const calls = ["pwd", "git --no-pager status -s", "git diff --stat"].map((command, i) => ({
      name: "bash", id: "anchored/" + (i + 1), args: JSON.stringify({ command }),
      status: i === 1 ? "error" : "ok", error: i === 1 ? "bad revision" : undefined,
    }));
    const reads = [1, 21].map(offset => ({ name: "read", id: "read/" + offset, status: "ok",
      args: JSON.stringify({ path: "file.ts", offset, limit: 20 }) }));
    finish(batch, "shared output", false, { calls: [...reads, ...calls] }, 15_000);
    chat.addChild(new Text("before\n".repeat(16), 0, 0));
    chat.addChild(first);
    chat.addChild(batch);
    chat.addChild(new Text("after\n".repeat(20), 0, 0));
    const draw = async () => {
      const lines = chat.render(width).map(plain);
      viewport.updateLayout(lines.length, 16, () => {});
      await Promise.resolve();
      return lines;
    };
    const click = (lines, y, x) => assert.ok(chat.handleMouse({ type: "click", button: "left", x, y,
      screenX: x, screenY: y - viewport.scrollTop, width, height: lines.length })?.handled);
    const initial = await draw();
    const row = initial.findIndex(line => line.includes("Failed"));
    assert.match(initial[row - 4], /git status -sb/);
    assert.equal(initial[row - 3], "");
    assert.match(initial[row - 2], /×5 +read file\.ts:1-40 ×2/);
    assert.match(initial[row - 1], / +pwd/);
    viewport.scrollTo(row - 5, { disableFollow: true });
    click(initial, row - 2, 2);
    const folded = await draw();
    assert.match(folded[row - 2], width === 40 ? /×5 +2 read, 3 … +1 failed/ : /×5 +2 read, 3 shell +1 failed/);
    assert.doesNotMatch(folded.join("\n"), /git diff/);
    click(folded, row - 2, 2);
    assert.deepEqual(await draw(), initial);
    click(initial, row, 16);
    const single = await draw();
    assert.deepEqual(single.slice(0, row), initial.slice(0, row));
    assert.match(single[viewport.scrollTop + 5], /git --no-pager/);
    assert.match(single.join("\n"), /bad revision[\s\S]*git diff --stat/);
    assert.doesNotMatch(single.join("\n"), /shared output/);
    click(single, viewport.scrollTop + 5, 16);
    const full = await draw();
    assert.match(full.join("\n"), /await run[\s\S]*shared output/);
    click(full, full.findIndex(line => line.includes("--no-pager")), 16);
    assert.deepEqual(await draw(), initial);
    assert.equal(row - viewport.scrollTop, 5);
  }
  for (const [via, start, output, height, expected] of [
    ["click", 0, 30, 16, 0], ["click", 4, 30, 16, 4], ["right", 7, 30, 16, 7], ["enter", 6, 2, 16, 6],
    ["click", 15, 30, 16, 10], ["right", 15, 1, 16, 13], ["enter", 3, 30, 4, 0], ["group", 5, 30, 16, 5],
  ]) {
    let offset = 3;
    const width = 48;
    const chat = new VimTranscript(() => viewport, () => offset, () => {}, () => {}, assert.fail);
    const viewport = new ScrollView(chat);
    const grouped = via === "group";
    const header = grouped ? "first.txt" : "status --short";
    const card = grouped ? tool("read", { path: header }, "first")
      : tool("bash", { command: "git --no-pager " + header }, "open-" + via);
    finish(card, Array.from({ length: output }, (_, i) => "output-" + i).join("\n"));
    chat.addChild(new Text("before\n".repeat(20) + "before", 0, 0));
    chat.addChild(card);
    if (grouped) {
      const next = tool("read", { path: "next.txt" }, "next");
      finish(next, "other result");
      chat.addChild(next);
      card.groupOpen = true;
    }
    chat.addChild(new Text("after\n".repeat(25) + "after", 0, 0));
    const draw = async () => {
      const lines = chat.render(width).map(plain);
      viewport.updateLayout(offset + lines.length, height, () => {});
      await Promise.resolve();
      return lines.findIndex(line => line.includes(header)) + offset - viewport.scrollTop;
    };
    if (!grouped && via !== "click") {
      await draw();
      assert.ok(chat.enter());
      chat.focused = true;
    }
    const initial = await draw();
    viewport.scrollTo(viewport.scrollTop + initial - start, { disableFollow: true });
    assert.equal(await draw(), start);
    const open = async row => {
      if (grouped || via === "click") {
        const y = row + viewport.scrollTop - offset;
        assert.ok(chat.handleMouse({ type: "click", button: "left", x: 2, y, screenX: 2, screenY: row,
          width, height: chat.render(width).length })?.handled);
      } else chat.handleInput(via === "right" ? "\x1b[C" : "\r");
      if (via === "right" && !card.commandOnly) offset += 2;
      return draw();
    };
    if (!grouped && via !== "enter") {
      assert.equal(await open(start), start, via + " keeps the command in place");
      assert.ok(card.commandOnly);
    }
    const final = await open(start);
    assert.ok(card.isExpanded && !card.commandOnly);
    assert.equal(final, expected, via + " only moves enough to reveal the start");
    assert.equal(await draw(), final);
    assert.equal(viewport.isFollowingEnd, false);
    if (grouped || via === "click") await open(final);
    else chat.handleInput("\x1b[D");
    assert.equal(card.isExpanded, false);
    assert.equal(await draw(), start, via + " returns the header to its original row");
    if (via === "click" && start === 15) {
      await open(start);
      await open(start);
      viewport.scrollBy(2);
      viewport.scrollBy(-2);
      assert.equal(await open(final), final, "scrolling away and back cancels the return");
    }
  }
  const transcript = new VimTranscript(() => undefined, () => 0, () => {}, () => {}, assert.fail);
  const readGroup = ["one", "two", "three"].map(path => {
    const c = tool("read", { path }, path);
    finish(c, "result-" + path);
    transcript.addChild(c);
    return c;
  });
  assert.deepEqual(rows(transcript), [" read ×3"]);
  assert.equal(boldText(transcript.render(100).find(line => plain(line))), "");
  const clickGroup = () => transcript.handleMouse({ type: "click", button: "left", x: 2, y: 1, screenX: 2, screenY: 1, width: 100, height: 2 });
  assert.equal(clickGroup().handled, true);
  assert.match(body(transcript), /^ read ×3.*one.*two.*three/s);
  clickGroup();
  assert.deepEqual(rows(transcript), [" read ×3"]);
  for (const c of readGroup) c.setExpanded(true);
  assert.match(body(transcript), /result-one.*result-two.*result-three/s);
  for (const c of readGroup) c.setExpanded(false);
  finish(readGroup[1], "denied", true);
  assert.match(body(transcript), /one.*denied.*three/s);
  finish(readGroup[1], "output", false, undefined, 10_000);
  assert.match(body(transcript), /one.*10\.0 s.*three/s);
  transcript.clear();
  const scripts = ["first", "second"].map(id => {
    const c = tool("codemode", { code: id }, id);
    finish(c, "result", false, { calls: [] });
    transcript.addChild(c);
    return c;
  });
  assert.deepEqual(rows(transcript), Array(2).fill(" codemode     No tool calls"));
  const reads = Array.from({ length: 9 }, (_, i) => ({ id: "first/" + (i + 1), name: "read", status: "ok", args: JSON.stringify({ path: "item-" + i }) }));
  finish(scripts[0], "result", false, { calls: reads });
  finish(scripts[1], "result", false, { calls: [{ id: "second/2", name: "bash", status: "ok", args: '{"command":"pwd"}' }] });
  const readRows = [" codemode ×9  read item-* ×9"];
  assert.deepEqual(rows(transcript), [...readRows, " codemode     pwd"]);
  finish(scripts[1], "result", false, { calls: [{ ...reads[0], id: "second/1" }, { id: "second/2", name: "bash", status: "ok", args: '{"command":"fixture"}' }] });
  const groupRows = [...readRows, " codemode ×2  read item-0", "              fixture"];
  assert.deepEqual(rows(transcript), groupRows);
  assert.deepEqual(transcript.render(100).map(plain), ["", ...readRows, "", ...groupRows.slice(readRows.length)]);
  const groupLine = transcript.render(100).find(line => plain(line));
  assert.equal(boldText(groupLine), "");
  assert.ok(groupLine.includes(themes.theme.style("codemode ×9  ", darkMetadata)));
  assert.equal(clickGroup().handled, true);
  assert.deepEqual(rows(transcript), [" codemode ×9  9 read", ...groupRows.slice(readRows.length)]);
  assert.ok(rows(transcript, 22).every(line => visibleWidth(line) <= 22));
  rows(transcript);
  clickGroup();
  assert.deepEqual(rows(transcript), groupRows);
  finish(scripts[1], "result", false, { calls: [{ id: "second/1", name: "read", status: "error", args: "{}" }] });
  assert.doesNotMatch(body(transcript), /codemode ×2/);
  for (const [name, args, title] of [
    ["subagent", { action: "guide", options: { topic: "tool-reference" } }, "subagent guide"],
    ["subagent", { action: "status", id: "run-id" }, "subagent status"],
    ["subagent_supervisor", { action: "reply", replyTo: "request-id", message: "secret" }, "subagent supervisor reply"],
    ["contact_supervisor", { reason: "need_decision", message: "secret" }, "contact supervisor need decision"],
    ["subagent_launch", { key: "review", workflowRunId: "run-id" }, "subagent launch review"],
    ["rename_session", { title: "sample" }, "rename session sample"],
    ["bg_wait", { id: "run-id" }, "bg wait"],
    ["bg_wait", { all: true }, "bg wait all"],
  ]) {
    const item = tool(name, args);
    finish(item, "Some options and actions are disabled\nGuide details", false, { mode: "management", results: [] });
    assert.deepEqual(rows(item), [" " + title]);
    assert.ok(rows(item, 18).every(line => visibleWidth(line) <= 18));
    item.setExpanded(true);
    assert.ok(body(item).includes(Object.keys(args)[0]) && body(item).includes("Guide details"));
  }
  const failedAdmin = tool("subagent", { action: "stop" });
  finish(failedAdmin, "No matching agent", true, { mode: "management", results: [] });
  assert.match(body(failedAdmin), /subagent stop.*No matching agent/s);

  const progress = tool("agent_progress", { group: "hidden-group" });
  const doneItem = { state: "done", outcome: "Run tests", evidence: "29 passed" };
  const activeItem = { state: "active", outcome: "Inspect changes", nextCheck: "Review patch" };
  const reports = [
    { label: "Check delegation", plan: { items: [doneItem] } },
    { label: "Review", plan: { items: [doneItem, activeItem] } },
    { label: "Publish", plan: { items: [activeItem], blocker: "Need approval", decision: { question: "Push?", alternative: "Keep local" } } },
  ];
  finish(progress, "raw [hidden-group]", false, { reports });
  assert.deepEqual(rows(progress), [" agent progress", "   ? 0/1 Publish · Push?", "   ● 1/2 Review · Inspect changes", "   ✓ 1/1 Check delegation"]);
  progress.setExpanded(true);
  assert.match(body(progress), /Blocked: Need approval.*Alternative: Keep local.*Evidence: 29 passed.*Next: Review patch/s);
  assert.doesNotMatch(body(progress), /hidden-group|raw|agent_progress/);
  assert.ok(rows(progress, 22).every(row => visibleWidth(row) <= 22));
  const crowdedProgress = tool("agent_progress", {}, "progress-many");
  finish(crowdedProgress, "raw", false, { reports: [...Array(9).fill(reports[0]), reports[2]] });
  assert.match(rows(crowdedProgress)[1], /Push/);
  assert.match(rows(crowdedProgress).at(-1), /2 more/);
  const emptyProgress = tool("agent_progress", {});
  finish(emptyProgress, "empty", false, { reports: [] });
  assert.match(body(emptyProgress), /No progress reported/);
  advance(210);
  assert.equal(timers.size, 0, "opening a folded group leaves no idle timer");
  now = 0;
  const agents = tool("subagent", { tasks: [
    { agent: "scout", model: "openai-codex/gpt-6.2-sol:medium" },
    { agent: "reviewer", model: "openai-codex/gpt-6.2-astra:xhigh" },
  ] });
  agents.markExecutionStarted();
  assert.deepEqual(rows(agents), [
    " subagents · scout, reviewer",
    "   ◌ scout    · Sol medium · fresh",
    "   ◌ reviewer · Astra xhigh · fresh",
  ]);
  assert.ok(agents.render(100).some(line => line.includes(themes.theme.fg("muted", "◌"))));
  const settled = { agent: "scout", index: 0, exitCode: 0, context: "fresh", model: "openai-codex/gpt-6.2-sol:medium",
    progress: { status: "completed", tokens: 6200, durationMs: 2300 } };
  agents.updateResult({ content: [{ type: "text", text: "RAW STDOUT" }], details: { results: [settled, {
    agent: "reviewer", index: 1, context: "fork", model: "openai-codex/gpt-6.2-astra", thinking: "xhigh",
    progress: { status: "running", tokens: 8420, durationMs: 1300, currentTool: "bash",
      currentToolArgs: JSON.stringify({ command: "rg -n needle tools/pi\npwd\ngit status" }) },
  }] } }, true);
  const liveAgentRows = rows(agents);
  assert.equal(liveAgentRows[0], " subagents · scout, reviewer");
  assert.match(liveAgentRows[1], /^ {5}scout {4}· Sol medium · fresh · 6\.2k tok$/);
  assert.match(liveAgentRows[2], /^ {3}● reviewer · Astra xhigh · fork · 8\.4k tok$/);
  assert.match(liveAgentRows[3], /^ {5}└ rg -n needle tools\/pi/);
  assert.doesNotMatch(body(agents), /RAW STDOUT|✓|✗|to expand/);
  const livePainted = agents.render(100).filter(line => plain(line));
  const success = themes.theme.style("scout", successStyle(themes.theme));
  assert.ok(livePainted[0].includes(success), "the header shows the finished child while its sibling runs");
  assert.ok(livePainted[1].includes(success), "the finished child's row uses the same color");
  const compactAgentRows = body(agents);
  agents.setExpanded(true);
  assert.equal(body(agents), compactAgentRows);
  assert.equal(visibleWidth("◌"), 1);
  assert.equal(visibleWidth("●"), 1);
  assert.equal(timers.size, 1, "the dot uses the shared clock");
  const beforeDotTick = redraws;
  for (const tick of timers.values()) tick();
  assert.equal(redraws, beforeDotTick + 1, "the dot requests a TUI redraw without a tool or footer event");
  for (const appearance of ["dark", "light"]) {
    now = 0;
    const themePath = fileURLToPath(new URL(`../themes/solarized-${appearance}.json`, import.meta.url));
    const theme = themes.loadThemeFromPath(themePath, "truecolor");
    themes.setThemeInstance(theme);
    const files = ["read", "grep", "find", "ls", "edit", "write"];
    const palette = tool("codemode", { code: "run()" }, "palette");
    const calls = files.map(name => ({ name, id: name, status: "ok", args: '{"path":"file.ts"}' }));
    finish(palette, "done", false, { calls: [calls[0], ...calls] });
    const nested = palette.render(100).filter(line => plain(line));
    for (const [i, name] of files.entries()) {
      const change = name === "edit" || name === "write";
      const fg = change ? appearance === "dark" ? rgbColor(181, 137, 0) : rgbColor(150, 110, 0)
        : appearance === "dark" ? rgbColor(88, 110, 117) : rgbColor(131, 148, 150);
      const label = theme.style(name, { fg, bold: change });
      const chat = new VimTranscript(() => undefined, () => 0, () => {}, () => {}, assert.fail);
      for (const file of ["file.ts", "other.ts"]) {
        const card = tool(name, { path: file }, name + file);
        finish(card, "done");
        assert.ok(card.render(100).join("").includes(label), appearance + " " + name);
        chat.addChild(card);
      }
      assert.ok(chat.render(100).join("").includes(label), appearance + " grouped " + name);
      assert.ok(nested[i].includes(label + theme.style(" file.ts", argumentStyle(theme))), appearance + " nested " + name);
      assert.equal(boldText(nested[i]), change ? name : "");
    }
    const livePalette = tool("codemode", { code: "run()" }, "live-palette");
    livePalette.markExecutionStarted();
    livePalette.updateResult({ content: [], details: { calls: calls.map(call => ({ ...call, status: "running" })) } }, true);
    livePalette.setExpanded(true);
    now = 800;
    for (const tick of timers.values()) tick();
    for (const name of ["edit", "write"]) {
      const line = livePalette.render(100).find(row => plain(row).includes(name + " file.ts"));
      const [, red, green, blue] = line.match(/\x1b\[38;2;(\d+);(\d+);(\d+)m/);
      assert.ok(+red > +green && +green > +blue, appearance + " running " + name);
    }
    finish(livePalette, "done");
    now = 0;
    agents.invalidate();
    const [, scout, reviewer, command] = agents.render(100).filter(line => plain(line));
    const metadata = metadataStyle(theme);
    assert.ok(command.includes(theme.fg("toolTitle", theme.bold("rg"))
      + theme.style(" -n needle tools/pi ; pwd", argumentStyle(theme))), `${appearance}: command preview uses the full Bash chain`);
    assert.ok(command.endsWith(theme.style(" · +1 step", metadata)), `${appearance}: the hidden step count stays subdued and last`);
    assert.doesNotMatch(plain(reviewer), /\d+ s$/);
    const dot = theme.style(" · ", metadata);
    const medium = theme.style("medium", { fg: mixColors(theme.colors.muted, theme.colors.thinkingLow, .35, "srgb") });
    const xhigh = theme.style("xhigh", { fg: mixColors(theme.colors.muted, theme.colors.error, .35, "srgb") });
    assert.ok(scout.includes(dot + theme.fg("muted", "Sol") + " " + medium
      + dot + theme.fg("toolTitle", "fresh") + dot + theme.style("6.2k tok", metadataStyle(theme))), appearance);
    assert.ok(reviewer.includes(dot + theme.fg("muted", "Astra") + " " + xhigh
      + dot + theme.fg("muted", "fork") + dot + theme.style("8.4k tok", metadataStyle(theme))), appearance);
    const dimDot = mixColors(theme.colors.toolPendingBg, theme.colors.accent, .16, "srgb");
    const halfDot = mixColors(dimDot, theme.colors.error, .5, "srgb");
    const offset = (1 - 0.382) * 5600;
    const dotColors = [[0, dimDot], [1400, halfDot], [2800, theme.colors.error], [4200, halfDot], [5600, dimDot]];
    for (const [at, fg] of dotColors) {
      now = offset + at;
      for (const tick of timers.values()) tick();
      const [title, settledRow, runningRow] = agents.render(100).filter(line => plain(line));
      assert.match(plain(runningRow), /^ {3}● reviewer · Astra xhigh · fork · 8\.4k tok/);
      assert.ok(runningRow.includes(theme.style("●", { fg })), `${appearance}: pulse at ${at} ms`);
      assert.doesNotMatch(plain(title + settledRow), /[●◌]/);
    }
    themes.setThemeInstance(themes.loadThemeFromPath(themePath, "256color"));
    agents.invalidate();
    const colorFrames = new Set();
    for (now = 0; now < 5600; now += 40) {
      const runningRow = agents.render(100).filter(line => plain(line))[2];
      const ansi = runningRow.match(/\x1b\[38;5;\d+m●/u);
      assert.ok(ansi, `${appearance}: the running dot uses the terminal palette`);
      colorFrames.add(ansi[0]);
    }
    assert.ok(colorFrames.size >= 4, `${appearance}: the pulse survives 256-color quantization`);
  }
  themes.initTheme("dark", false);
  agents.invalidate();
  now = 0;
  assert.ok(rows(agents, 20).every(row => visibleWidth(row) <= 20));
  finish(agents, "RAW STDOUT", true, { results: [settled, {
    agent: "reviewer", index: 1, exitCode: 1, usage: { input: 8100, output: 580 }, error: "verification failed\nstack trace",
  }] }, 15_000);
  advance(600);
  agents.setOutputPad(2);
  assert.match(rows(agents)[0], /^ {2}subagents · /);
  agents.setOutputPad(1);
  const completed = tool("subagent", { agent: "scout" }, "completed-agent");
  finish(completed, "", false, { results: [settled] }, 2300);
  const timingReference = tool("bash", { command: ":" }, "agent-timing-reference");
  finish(timingReference, "", false, undefined, 15_000);
  for (const appearance of ["dark", "light"]) {
    const themePath = fileURLToPath(new URL(`../themes/solarized-${appearance}.json`, import.meta.url));
    themes.setThemeInstance(themes.loadThemeFromPath(themePath, "truecolor"));
    agents.invalidate();
    completed.invalidate();
    timingReference.invalidate();
    const [summary] = rows(agents);
    assert.equal(rows(agents).length, 1);
    assert.match(summary, /^ subagents · scout 6\.2k tok, reviewer 8\.7k tok — verification failed +15 s {3}$/);
    assert.match(rows(completed)[0], /^ subagents · scout 6\.2k tok$/);
    assert.equal(visibleWidth(summary), visibleWidth(rows(timingReference)[0]));
    assert.equal(visibleWidth(summary), 100);
    for (const width of [1, 8, 16, 20, 40, 100]) {
      assert.ok(rows(agents, width).every(line => visibleWidth(line) <= width));
    }
    const painted = agents.render(100).join("\n");
    assert.ok(painted.includes(themes.theme.fg("toolTitle", themes.theme.bold("subagents"))));
    const timingStyle = metadataStyle(themes.theme);
    for (const label of ["15 s", "6.2k tok", "8.7k tok"]) {
      assert.ok(painted.includes(themes.theme.style(label, timingStyle)), `${appearance}: mute ${label}`);
    }
    assert.ok(timingReference.render(100).join("\n").includes(themes.theme.style("15.0 s", timingStyle)));
    const red = { fg: appearance === "light" ? rgbColor(170, 81, 82) : rgbColor(183, 91, 90) };
    const green = { fg: appearance === "light" ? rgbColor(100, 115, 0) : rgbColor(117, 135, 0) };
    assert.ok(painted.includes(themes.theme.style("scout", green)));
    assert.ok(painted.includes(themes.theme.style("reviewer", red)));
    assert.ok(painted.includes(themes.theme.style(" — verification failed", red)));
    assert.ok(completed.render(100).join("\n").includes(themes.theme.style("scout", green)));
  }
  themes.initTheme("dark", false);
  assert.equal(timers.size, 0, "finished cards release their animation timer");

  const earlyRun = "00000000-0000-0000-0000-000000000003";
  const early = tool("subagent", { agent: "basic", label: "Verify output", task: "test" });
  early.markExecutionStarted();
  events.emit("subagent:async-complete", { runId: earlyRun, state: "failed", durationMs: 2000, error: "synthetic failure",
    results: [{ agent: "basic", tokens: 22, status: "failed" }] });
  finish(early, "detached message", false, { asyncId: earlyRun, mode: "single" });
  assert.match(body(early), /^ subagents · Verify output · basic 22 tok — synthetic failure$/m);
  assert.doesNotMatch(body(early), /detached message/);
  assert.ok(rows(early, 20).every(row => visibleWidth(row) <= 20));
  advance(600);
  assert.equal(timers.size, 0, "completion before receipt settles rather than restarting animation");

  const tasks = Array.from({ length: 10 }, (_, i) => ({ agent: "basic", task: `Check case ${i + 1}` }));
  const crowdedAgents = tool("subagent", { tasks }, "crowded-agents");
  crowdedAgents.markExecutionStarted();
  crowdedAgents.updateResult({ content: [], details: { results: tasks.map((task, index) => ({ ...task, index,
    sessionName: index === 8 ? "basic: Verify router" : undefined, status: index < 8 ? "completed" : "running",
  })) } }, true);
  assert.match(rows(crowdedAgents)[1], /● Verify router · basic/);
  assert.match(rows(crowdedAgents)[2], /● Check case 10 +· basic/);
  assert.match(rows(crowdedAgents).at(-1), /… 2 more · \/agents/);
  finish(crowdedAgents, "");
  const titled = tool("subagent", { agent: "basic", task: "Audit router", label: "Verify routes" }, "titled-agent");
  titled.markExecutionStarted();
  assert.match(rows(titled)[1], /Verify routes · basic/);
  finish(titled, "", false, { results: [{ agent: "basic", sessionName: "basic: Verify routes" }] });
  assert.match(rows(titled)[0], /Verify routes · basic/);

  const wideNames = tool("subagent", { tasks: [
    { agent: "審査員", model: "Sol" }, { agent: "agent", model: "Astra" },
  ] }, "wide-agent-names");
  wideNames.markExecutionStarted();
  assert.deepEqual(rows(wideNames).slice(1), ["   ◌ 審査員 · Sol · fresh", "   ◌ agent  · Astra · fresh"]);
  finish(wideNames, "");
  advance(600);
  const read = tool("read", { path: "src/app.ts", offset: 2, limit: 30 });
  assert.equal(rows(read).length, 1);
  assert.match(body(read), /^ *read src\/app.ts:2-31$/);
  assert.ok(read.render(100).join("\n").includes(themes.theme.style("src/app.ts", argumentStyle(themes.theme)) + themes.theme.style(":2-31", darkMetadata)));
  assert.doesNotMatch(body(read), /[├│]/);
  assert.equal(timers.size, 0, "read argument streaming must not start a timer");
  read.markExecutionStarted();
  assert.match(body(read), /^ *read/);
  assert.equal(timers.size, 1);
  const old = read.render(100).join("\n");
  assert.match(old, /\x1b\[38;/, "running pulse colors the title text");
  assert.doesNotMatch(old, /\x1b\[48;/, "running pulse does not paint a background strip");
  advance(34);
  assert.notEqual(read.render(100).join("\n"), old, "a compact sweep advances before the old 120 ms boundary");
  advance(206);
  const animated = read.render(100).join("\n");
  assert.notEqual(animated, old, "pulse must animate without new tool output");
  assert.equal(plain(animated), plain(old), "animation does not add characters or cells");
  for (const frame of [old, animated]) {
    assert.equal(boldText(frame.split("\n").find(line => plain(line))), "", "read stays quiet during the pulse");
  }
  assert.ok(animated.includes(themes.theme.style(":2-31", darkMetadata)), "read range stays quiet during animation");
  assert.ok(redraws > 0);
  events.emit("dotfiles:pane-hidden", true);
  const beforeHidden = redraws;
  for (let i = 0; i < 8; i++) for (const tick of timers.values()) tick();
  assert.equal(redraws, beforeHidden);
  assert.equal(timers.size, 0, "hiding a pane cancels motion completely");
  events.emit("dotfiles:pane-hidden", false);
  assert.ok(redraws > beforeHidden, "reveal refreshes the current phase");
  const shortPulse = tool("bash", { command: "pause 1" }, "pulse-short");
  const longPulse = tool("bash", { command: "printx 'a much longer command header for comparison'" }, "pulse-long");
  shortPulse.markExecutionStarted();
  longPulse.markExecutionStarted();
  const pulseFrame = component => component.render(100).find(line => plain(line)).trimEnd();
  const prompt = themes.theme.style("shell        ", darkMetadata);
  const pulseRange = (frame, marker = prompt) => {
    const red = [...frame.replace(marker, "").matchAll(/\x1b\[38;2;(\d+);\d+;\d+m/g)].map(match => Number(match[1]));
    return Math.max(...red) - Math.min(...red);
  };
  const shortStart = pulseFrame(shortPulse), longStart = pulseFrame(longPulse);
  assert.ok(pulseRange(shortStart) >= 20 && pulseRange(shortStart) < 35, "a short command animates without outshining prose");
  assert.ok(pulseRange(shortStart) > pulseRange(longStart), "long commands use a softer gradient");
  now += 480;
  for (const tick of timers.values()) tick();
  assert.notEqual(pulseFrame(shortPulse), shortStart, "the short sweep crosses the text in under a second");
  for (const frame of [shortStart, pulseFrame(shortPulse)]) assert.ok(frame.includes(prompt));
  assert.equal(plain(pulseFrame(shortPulse)), plain(shortStart));
  now += 480;
  for (const tick of timers.values()) tick();
  assert.equal(pulseFrame(shortPulse), shortStart, "a short command completes a full cycle in 960 ms");
  assert.notEqual(pulseFrame(longPulse), longStart, "a long command has a longer cycle");
  finish(shortPulse, "");
  finish(longPulse, "");

  {
    const shell = tool("bash", {}, "generating-shell");
    const code = tool("codemode", {}, "generating-code");
    assert.equal(body(shell).trim(), "shell");
    shell.updateArgs({ command: "printf 'hello" });
    assert.match(body(shell), /^ shell +printf 'hello$/);
    shell.updateArgs({ command: "git st" });
    code.updateArgs({ code: "const secret =" });
    assert.match(body(shell), /^ shell +git st$/);
    assert.match(body(code), /^ codemode +Preparing {3}$/);
    shell.updateArgs({ command: "git --no-pager status -sb", timeout: 5, hidden: "secret" });
    code.updateArgs({ code: "const secret = 'never show this';" });
    const start = [pulseFrame(shell), pulseFrame(code)];
    assert.match(plain(start[0]), /^ shell +git status -sb$/);
    assert.match(plain(start[1]), /^ codemode +Preparing$/);
    assert.equal(timers.size, 1);
    now += 10_320;
    for (const tick of timers.values()) tick();
    const generated = [pulseFrame(shell), pulseFrame(code)];
    assert.deepEqual(generated.map(plain), start.map(plain));
    for (const i of [0, 1]) assert.notEqual(generated[i], start[i]);
    shell.setArgsComplete();
    code.setArgsComplete();
    assert.deepEqual([pulseFrame(shell), pulseFrame(code)], generated);
    shell.markExecutionStarted();
    code.markExecutionStarted();
    assert.equal(pulseFrame(shell), generated[0]);
    assert.equal(pulseFrame(code).split(/ {2,}/)[0], generated[1].split(/ {2,}/)[0]);
    assert.match(body(code), /^ codemode +Running {3}$/);
    shell.updateResult({ content: [{ type: "text", text: "delayed tail" }] }, true);
    assert.doesNotMatch(body(shell), /delayed tail|limit|\d+\.\d s/);
    now += 250;
    for (const tick of timers.values()) tick();
    assert.match(body(shell), /delayed tail/);
    finish(shell, "");
    finish(code, "");
  }

  const dotColors = line => {
    const colors = [];
    let foreground;
    for (const [part] of line.matchAll(/\x1b\[(?:38;[\d;]+|0|39)?m|·/g)) {
      if (part === "·") colors.push(foreground);
      else foreground = part.startsWith("\x1b[38;") ? part : undefined;
    }
    return colors;
  };
  for (const appearance of ["dark", "light"]) {
    themes.initTheme(appearance, false);
    const command = "cd tools/pi; pause 30";
    const direct = tool("bash", { command }, `separator-bash-${appearance}`);
    direct.setArgsComplete();
    direct.markExecutionStarted();
    const id = `separator-codemode-${appearance}`;
    const codemode = tool("codemode", { code: "text(1);" }, id);
    codemode.markExecutionStarted();
    const calls = [command, "pause 40"].map((command, index) => ({
      name: "bash", id: `${id}/${index}`, args: JSON.stringify({ command }), status: "running",
    }));
    codemode.updateResult({ content: [], details: { calls } }, true);
    now += 720;
    for (const expanded of [false, true]) {
      direct.setExpanded(expanded);
      codemode.setExpanded(expanded);
      now += 160;
      const frames = Array.from({ length: 16 }, () => {
        now += 120;
        for (const tick of timers.values()) tick();
        return [direct.render(100).find(line => /^ +shell /.test(plain(line))),
          ...codemode.render(100).filter(line => plain(line).trim()).slice(0, 3)];
      });
      assert.deepEqual(frames[0].map(line => dotColors(line).length), expanded ? [1, 0, 1, 1] : [1, 0, 0, 0]);
      for (const [index, first] of frames[0].entries()) {
        const lines = frames.map(frame => frame[index]);
        const label = `${appearance}, ${expanded ? "expanded" : "collapsed"}: ${plain(first).trim()}`;
        const colors = dotColors(first);
        assert.ok(colors.every(Boolean), label);
        for (const line of lines) assert.deepEqual(dotColors(line), colors, `${label} keeps its separator colors`);
        assert.ok(new Set(lines).size > 1, `${label} still animates`);
      }
    }
    finish(codemode, "");
    finish(direct, "");
  }
  themes.initTheme("dark", false);

  const bash = tool("bash", { command: "npm test\necho done" });
  bash.setArgsComplete();
  bash.markExecutionStarted();
  assert.equal(rows(bash).length, 1, "a running command has a collapsed header");
  assert.match(body(bash), /^ shell +npm test ; echo done/);
  assert.doesNotMatch(body(bash), /bash/);
  bash.setExpanded(true);
  advance(210);
  assert.equal(timers.size, 1, "parallel visible tools share one timer");
  assert.ok(bash.render(100).join("").includes(themes.highlightCode("echo done", "bash")[0]));
  finish(read, "const answer = 42;");
  assert.match(body(read), /^ *read/);
  assert.equal(rows(read).length, 1);
  assert.doesNotMatch(body(read), /const answer/);
  assert.doesNotMatch(read.render(100).join(""), /[✓✕○]|\x1b\[48;/);
  assert.equal(timers.size, 1, "the other tool is still running");
  bash.updateResult({ content: [{ type: "text", text: "still running" }], details: undefined }, true);
  assert.match(body(bash), /^ *npm test/);
  assert.match(body(bash), /still running/);
  bash.setExpanded(false);
  assert.doesNotMatch(body(bash), /still running/, "manual expansion bypasses the live preview delay");
  finish(bash, "log line 1\nFAIL: expected 200, received 500", true);
  assert.equal(timers.size, 0);
  {
    const shell = tool("bash", {}, "partial-secret");
    const code = tool("codemode", {}, "partial-script");
    code.setExpanded(true);
    code.updateArgs({ code: "secret".repeat(10_000) });
    assert.doesNotMatch(body(code), /secret/);
    for (const command of ["export TOKEN=secret", "TOKEN=secret", "curl -H 'Authorization: secret", "curl -H 'Authorization: secret' https://example.com",
      "set -e\nmysql -psecret -h ", "cd repo && ./runner --key secret", "python3 -c 'print(secret", "bash -c 'echo secret",
      "docker run -e TOKEN=secret app", "kubectl --token secret get pods", "cat <<EOF\n" + "secret".repeat(10_000)]) {
      shell.updateArgs({ command });
      for (const expanded of [false, true]) {
        shell.setExpanded(expanded);
        assert.doesNotMatch(body(shell), /secret/);
      }
    }
    events.emit("dotfiles:pane-hidden", true);
    const before = redraws;
    for (const tick of timers.values()) tick();
    assert.equal(redraws, before);
    events.emit("dotfiles:pane-hidden", false);
    finish(shell, "");
    finish(code, "");
    assert.equal(timers.size, 0, "ending during generation releases the shared timer");
  }
  assert.match(body(bash), /^ shell +npm test ; echo done/);
  const failedPreview = bash.render(100).join("");
  const failedStyle = failureStyle(themes.theme);
  assert.doesNotMatch(failedPreview, /\x1b\[48;/);
  assert.ok(failedPreview.includes(themes.theme.style("Failed", failedStyle)));
  assert.ok(failedPreview.includes(themes.theme.fg("toolTitle", themes.theme.bold("npm"))));
  assert.ok(failedPreview.includes(themes.theme.style(" test ; echo done", argumentStyle(themes.theme))));
  assert.doesNotMatch(body(bash), /FAIL:|log line|bash/);
  assert.match(body(bash), /Failed/);
  const bashClick = bash.handleMouse({ type: "click", button: "left", x: 5, y: 1, width: 100, height: 3 });
  assert.equal(bashClick?.handled, true);
  now += 210;
  assert.match(body(bash), /^ *npm test/);
  assert.match(body(bash), /^ {2}echo done/m);
  assert.ok(bash.render(100).join("").includes(themes.highlightCode("npm test", "bash")[0]));
  assert.doesNotMatch(body(bash), /log line 1|FAIL:/);
  assert.equal(bash.commandOnly, true);
  bash.handleMouse({ type: "click", button: "left", x: 5, y: 1, width: 100, height: 3 });
  assert.equal(bash.commandOnly, false);
  now += 210;
  for (const commandLine of ["npm test", "echo done"]) {
    assert.ok(bash.render(100).join("").includes(themes.theme.style(commandLine, failedStyle)));
  }
  assert.match(body(bash), /log line 1/);
  assert.match(body(bash), /FAIL: expected 200/);
  assert.match(body(bash), /npm test[\s\S]*echo done/);
  assert.match(bash.render(100).map(plain).join("\n"), /echo done[^\n]*\n *\n {2}log line 1/);
  assert.ok(bash.render(100)[1].startsWith("\x1b[48;2;10;51;62m"));
  assert.doesNotMatch(body(bash), /[▸▾]/);
  bash.setExpanded(false);
  assert.equal(rows(bash).length, 1);
  assert.equal(bash.render(100).join(""), failedPreview);
  assert.doesNotMatch(body(bash), /FAIL/);

  // Exercise Pi's own MouseRegion wrapper, not a simulated expansion callback.
  const click = read.handleMouse({ type: "click", button: "left", x: 5, y: 1, width: 100, height: 3 });
  assert.equal(click?.handled, true);
  assert.match(body(read), /const answer = 42/);
  assert.ok(read.render(100).join("").includes(themes.highlightCode("const answer = 42;", "typescript")[0]));
  assert.doesNotMatch(body(read), /"offset"/);
  assert.doesNotMatch(body(read), /[├│]/);
  read.setExpanded(false);

  const edit = tool("edit", { path: "src/app.ts", edits: [{ oldText: "old", newText: "new" }] });
  const editDiff = ["-1 const count = 1;", "+1 const count = 2;", " 2 // context", "+3 // small addition", " 4 // context",
    ...Array.from({ length: 12 }, (_, i) => `+${i + 5} // line ${i + 5}`)].join("\n");
  finish(edit, "Applied", false, { diff: editDiff }, 10_000);
  await Promise.resolve();
  assert.match(rows(edit)[0], /10\.0 s · \+14 −1 {3}$/);
  assert.deepEqual(rows(edit).slice(1), [
    "  1  - const count = 1;", "  1  + const count = 2;", "  3  + // small addition", "  … 1 hidden block",
  ]);
  const diffAnsi = edit.render(100).join("\n");
  assert.ok(diffAnsi.includes(themes.theme.style(" · +14 −1", darkMetadata)));
  assert.ok(diffAnsi.includes(themes.theme.style("… 1 hidden block", darkMetadata)));
  for (const [color, sign, value] of [["toolDiffAdded", "+", "2"], ["toolDiffRemoved", "-", "1"]]) {
    assert.ok(diffAnsi.includes(themes.theme.fg(color, sign) + " const count = " + themes.theme.fg(color, value) + ";"));
  }
  assert.ok(diffAnsi.includes(themes.theme.fg("toolDiffAdded", "+") + " // small addition"));
  edit.setExpanded(true);
  assert.match(body(edit), /line 16/);
  assert.doesNotMatch(body(edit), /hidden block|oldText|[├│]/);

  const inline = tool("edit", { path: "items.ts" }, "inline-edit");
  const before = ["far before", "near before 2", "near before 1", "[left, right]", "near after 1", "near after 2", "gap middle 1", "gap middle 2", "near second 2", "near second 1", "version = 1", "after second 1", "after second 2", "far after"].join("\n");
  const after = before.replace("[left, right]", "[left, center, right]").replace("version = 1", "version = 2");
  finish(inline, "Applied", false, generateDiffString(before, after));
  await Promise.resolve();
  assert.match(body(inline), /items\.ts \+1 −1 ~1/);
  assert.match(body(inline), /~ \[left, center, right\]/);
  assert.doesNotMatch(body(inline), /\[left, right\]/);
  assert.ok(inline.render(100).join("\n").includes(themes.theme.fg("toolDiffAdded", "center")));
  assert.match(body(inline), /~ \[left, center, right\]\n {2}…\n[^\n]*11 - version = 1/);
  assert.doesNotMatch(body(inline), /near |far |gap middle|after second/);
  inline.setExpanded(true);
  assert.match(body(inline), /far before[\s\S]*- \[left, right\][\s\S]*gap middle[\s\S]*far after/);
  assert.match(body(inline), /11 - version = 1[\s\S]*11 \+ version = 2/);

  const singleEdit = tool("edit", { path: "config.txt" }, "single-hunk-edit");
  const singleBefore = "far before\nnear before 2\nnear before 1\nvalue = 1\nafter\n";
  finish(singleEdit, "Applied", false, generateDiffString(singleBefore, singleBefore.replace("= 1", "= 2")));
  assert.match(body(singleEdit), /near before 2[\s\S]*near before 1[\s\S]*\+ value = 2/);
  assert.doesNotMatch(body(singleEdit), /far before|after/);

  const narrowEdit = tool("edit", { path: "wide.ts" }, "narrow-edit");
  const longChange = (i) => `界界\t${"very long ".repeat(12)}TAIL ${i}`;
  const wideBefore = `${Array.from({ length: 14 }, (_, i) => `old ${i}`).join("\n")}\nUNCHANGED\nlate = 1\n`;
  const wideAfter = `${Array.from({ length: 14 }, (_, i) => longChange(i)).join("\n")}\nUNCHANGED\nlate = 2 ${longChange(100)}\n`;
  finish(narrowEdit, "Applied", false, generateDiffString(wideBefore, wideAfter));
  assert.match(body(narrowEdit), /- late = 1\n[^\n]*\+ late = 2 界界[^\n]*…\n *… 1 hidden block$/);
  assert.doesNotMatch(body(narrowEdit), /- old /, "an oversized replacement is hidden whole");
  for (const width of [1, 2, 20, 40, 100]) {
    const compact = rows(narrowEdit, width);
    assert.ok(compact.length <= 13 && compact.every(row => visibleWidth(row) <= width));
    assert.doesNotMatch(compact.join("\n"), /TAIL|UNCHANGED/);
  }
  narrowEdit.setExpanded(true);
  assert.match(body(narrowEdit), /TAIL 13[\s\S]*UNCHANGED[\s\S]*late = 2[\s\S]*TAIL 100/);
  assert.ok(rows(narrowEdit, 20).length > 13);

  const crowdedEdit = tool("edit", { path: "crowded.txt" }, "crowded-edit");
  const crowdedText = Array.from({ length: 8 }, (_, i) => `before ${i}\nkeep ${i}\n`).join("");
  finish(crowdedEdit, "Applied", false, generateDiffString(crowdedText, crowdedText.replaceAll("before", "after")));
  assert.deepEqual(rows(crowdedEdit).slice(1).map(row => row.trim().replace(/^\d+ +/, "")), [
    ...Array.from({ length: 5 }, (_, i) => [`- before ${i}`, `+ after ${i}`]).flat(),
    "… 3 hidden blocks",
  ]);
  const exactFit = crowdedText.split("\n").slice(0, 12).join("\n") + "\n";
  finish(crowdedEdit, "Applied", false, generateDiffString(exactFit, exactFit.replaceAll("before", "after")));
  assert.equal(rows(crowdedEdit).length, 13, "twelve diff rows fit when there are no hidden blocks");
  assert.doesNotMatch(body(crowdedEdit), /…|keep /);

  const clustered = tool("edit", { path: "near-and-far.ts" }, "clustered-edit");
  const changedLines = new Set([7, 11, 20, 23]);
  const clusteredText = sign => Array.from({ length: 24 }, (_, i) => changedLines.has(i + 1) ? `${sign} ${i + 1}` : `keep ${i + 1}`).join("\n");
  finish(clustered, "Applied", false, generateDiffString(clusteredText("old"), clusteredText("new")));
  assert.deepEqual(rows(clustered).slice(1).map(row => row.trim().replace(/ +/g, " ")), [
    "7 - old 7", "7 + new 7", "11 - old 11", "11 + new 11", "…",
    "20 - old 20", "20 + new 20", "23 - old 23", "23 + new 23",
  ]);
  if (spawnSync("delta", ["--version"]).status === 0) for (const appearance of ["dark", "light"]) {
    themes.initTheme(appearance, false);
    const [removed, added] = appearance === "light"
      ? [["48;2;242;223;206", "48;2;230;180;154"], ["48;2;231;236;207", "48;2;206;221;158"]]
      : [["48;2;57;38;32", "48;2;101;55;42"], ["48;2;36;51;33", "48;2;64;87;42"]];
    const deltaEdit = tool("edit", { path: "version.txt" }, "delta-edit");
    const oldText = 'far before\nmore before\nnear before 2\nnear before 1\nversion = "5.6.1"\nnear after 1\nnear after 2\nmore after\nfar after\n';
    const newText = oldText.replace("5.6.1", "6.2").replace("near after 1\n", "near after 1\nextra | line\n");
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("delta did not request a redraw")), 4_000);
      onRedraw = () => {
        if (!deltaEdit.render(100).some(line => line.includes(`\x1b[${added[1]}m`))) return;
        clearTimeout(timeout);
        onRedraw = undefined;
        resolve();
      };
      finish(deltaEdit, "Applied", false, {
        ...generateDiffString(oldText, newText), patch: generateUnifiedPatch("version.txt", oldText, newText),
        scopeLabels: { "-5": "first()", "+5": "first()", "+7": "second()" },
      });
    });
    const deltaAnsi = deltaEdit.render(100).join("\n");
    const deltaRows = deltaEdit.render(100).filter(line => line.includes("version ="));
    assert.equal(deltaRows.length, 2);
    const [removedText, addedText] = appearance === "light" ? ["115;61;36", "68;88;18"] : ["198;158;137", "166;181;139"];
    for (const [line, colors, fg] of [[deltaRows[0], removed, removedText], [deltaRows[1], added, addedText]]) {
      assert.ok(line.includes(`\x1b[${colors[0]};38;2;${fg}m`), "changed text uses the expected foreground and background");
      assert.ok(line.includes(`\x1b[${colors[1]}m`), "intraline emphasis keeps its stronger background");
    }
    const [red, green] = appearance === "light" ? ["150;46;36", "66;91;22"] : ["239;155;139", "172;202;121"];
    for (const [line, bg, fg] of [[deltaRows[0], removed[0], red], [deltaRows[1], added[0], green]]) {
      assert.ok(line.includes(`\x1b[38;2;${fg}m`) && line.includes(`\x1b[${bg}m5  `), "changed number uses the row background and a distinct foreground");
    }
    const quiet = appearance === "light"
      ? { fg: mixColors(themes.theme.colors.borderMuted, rgbColor(255, 249, 234), 0.20, "srgb"), dim: true }
      : darkMetadata;
    assert.ok(deltaAnsi.includes(themes.theme.style("… second()", quiet)));
    assert.doesNotMatch(deltaAnsi, /\x1b\[[0-9]*K/, "delta must not erase terminal cells");
    assert.match(body(deltaEdit), /^ {2}5 {2}- version = "5\.6\.1"/m);
    assert.match(body(deltaEdit), /^ {2}5 {2}\+ version = "6\.2"/m);
    assert.match(body(deltaEdit), /↳ first\(\)[\s\S]*\+ version = "6\.2"\n {2}… second\(\)\n {2}7 {2}\+ extra \| line/);
    assert.doesNotMatch(body(deltaEdit), /\bdelta\b|@@|---|before|after/);
    assert.doesNotMatch(rows(deltaEdit)[0], /[▸▾]/);
    deltaEdit.setExpanded(true);
    assert.match(body(deltaEdit), /far before[\s\S]*far after/);
    const expandedDeltaRows = deltaEdit.render(100).filter(line => line.includes("version ="));
    assert.deepEqual(expandedDeltaRows.map(line => plain(line).trimEnd()), deltaRows.map(line => plain(line).trimEnd()));
    assert.ok(expandedDeltaRows[0].includes(`\x1b[${removed[1]}m`));
    assert.ok(expandedDeltaRows[1].includes(`\x1b[${added[1]}m`));
    deltaEdit.setExpanded(false);
    assert.equal(deltaEdit.render(100).join("\n"), deltaAnsi, "collapsing reuses the cached delta preview");
  }
  themes.initTheme("dark", false);
  if (spawnSync("nvim", ["--version"]).status === 0) {
    const workspace = mkdtempSync(join(tmpdir(), "pi-edit-scopes-"));
    const baseEdit = createEditToolDefinition(workspace);
    try {
      async function applyEdit(path, source, edits, concurrentWrite) {
        const input = { path, edits };
        const target = join(workspace, path);
        writeFileSync(target, source);
        await emit("tool_call", { toolName: "edit", toolCallId: path, input: { ...input, path: target } });
        const result = await baseEdit.execute(path, input);
        if (concurrentWrite) writeFileSync(target, concurrentWrite);
        const enriched = await emit("tool_result", { toolName: "edit", toolCallId: path, input, ...result });
        if (enriched) assert.equal(enriched.details.diff, result.details.diff);
        const card = tool("edit", { path }, path, workspace);
        finish(card, result.content[0].text, false, { diff: result.details.diff, scopeLabels: enriched?.details.scopeLabels });
        return { result, enriched, card };
      }
      const fillers = Array.from({ length: 12 }, (_, i) => `  -- filler ${i + 1}`).join("\n");
      const source = `local function outer()\n  local function inner()\n${fillers}\n    return 'old'\n  end\n  return inner()\nend\n\nlocal function cleanup()\n  local value = 42\n  return true\nend\n`;
      const edits = [{ oldText: "return 'old'", newText: "return 'new'" }, { oldText: "  local value = 42\n", newText: "" }];
      const { result, enriched, card } = await applyEdit("example.lua", source, edits);
      assert.deepEqual(Object.values(enriched?.details.scopeLabels ?? {}), ["inner()", "inner()", "cleanup()"]);
      assert.match(body(card), /↳ inner\(\)[\s\S]*\+ .*return 'new'\n {2}… cleanup\(\)\n[^\n]*- .*local value = 42/);
      assert.doesNotMatch(body(card), /outer\(\)|filler/);
      writeFileSync(join(workspace, "example.lua"), "local function other() end\n");
      const reopened = tool("edit", { path: "example.lua" }, "reopened-edit", workspace);
      finish(reopened, result.content[0].text, false, { ...enriched.details, patch: undefined });
      assert.match(body(reopened), /↳ inner\(\)[\s\S]*… cleanup\(\)/);
      assert.doesNotMatch(body(reopened), /other\(\)/);
      const changed = source.replace("return 'old'", "return 'new'").replace("  local value = 42\n", "");
      const stale = await applyEdit("stale.lua", source, edits, changed.replace("function outer", "function other"));
      assert.equal(stale.enriched, undefined, "a concurrent write outside the hunk must not lend its scope to the edit");
      const markdown = await applyEdit("notes.md", `# Main\n\n## Scope\n\n\`\`\`md\n# Not a heading\n\`\`\`\n\n${"Filler\n\n".repeat(10)}Old prose.\n`, [{ oldText: "Old prose.", newText: "New prose." }]);
      assert.match(body(markdown.card), /↳ Scope\n[\s\S]*\+ New prose\./);
      assert.doesNotMatch(body(markdown.card), /Not a heading|Filler/);
      const tsAvailable = spawnSync("nvim", ["--headless", "-u", "NONE", "-i", "NONE",
        '+lua if not vim.treesitter.language.add("typescript") then vim.cmd("cquit") end', "+qa!"]).status === 0;
      if (tsAvailable) {
        const typed = `export const render = (count: number): number => {\n${"  // Filler\n".repeat(12)}  return count * 2;\n};\n`;
        const ts = await applyEdit("render.ts", typed, [{ oldText: "count * 2", newText: "count * 3" }]);
        assert.match(body(ts.card), /↳ render\(\)\n[\s\S]*\+ .*return count \* 3/);
      }
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }
  const fixture = mkdtempSync(join(tmpdir(), "pi-file-scope-"));
  try {
    const project = join(fixture, "project");
    const subdir = join(project, "src");
    mkdirSync(subdir, { recursive: true });
    writeFileSync(join(project, ".git"), "gitdir: ../worktree-meta\n");
    symlinkSync(fixture, join(subdir, "scratch"), "dir");
    const projectRead = tool("read", { path: "../tmp/local.ts" }, "project-read", subdir);
    finish(projectRead, "code");
    assert.ok(projectRead.render(100).join("").includes(themes.theme.style("tmp/local.ts", argumentStyle(themes.theme))));
    assert.doesNotMatch(body(projectRead), /\[tmp\]/, "a project inside the system temp directory still wins");
    const paths = ["read", "edit", "write"].map(name => ({ name, id: name, status: "ok", args: JSON.stringify({ path: join(subdir, "local.ts") }) }));
    for (const call of paths) {
      const file = tool(call.name, JSON.parse(call.args), "abs-" + call.name, subdir);
      finish(file, "done");
      assert.match(body(file), / src\/local\.ts/);
      file.setExpanded(true);
      assert.ok(rows(file, 200)[0].includes(join(subdir, "local.ts")));
    }
    const nestedFiles = tool("codemode", { code: "run()" }, "files", subdir);
    const outside = join(fixture, "project-other", "local.ts");
    finish(nestedFiles, "done", false, { calls: [...paths, { ...paths[0], args: JSON.stringify({ path: outside }) }] });
    assert.deepEqual(rows(nestedFiles, 200), [" codemode ×4  read src/local.ts", "              edit src/local.ts",
      "              write src/local.ts", "              read " + outside]);
    const relativeFile = tool("read", { path: "src/local.ts" }, "rel-read", subdir);
    finish(relativeFile, "done");
    assert.match(body(relativeFile), / src\/src\/local\.ts/);
    finish(nestedFiles, "done", false, { calls: [paths[0], { ...paths[0], args: '{"path":"src/local.ts"}' }] });
    assert.deepEqual(rows(nestedFiles), [" codemode ×2  read src/local.ts", "              read src/src/local.ts"]);
    finish(nestedFiles, "done", false, { calls: [paths[0], paths[0]] });
    assert.deepEqual(rows(nestedFiles), [" codemode ×2  read src/local.ts ×2"]);
    nestedFiles.setExpanded(true);
    assert.equal(rows(nestedFiles, 200).filter(line => line.includes(join(subdir, "local.ts"))).length, 2);
    const tempEdit = tool("edit", { path: "scratch/new.ts" }, "temp-edit", subdir);
    finish(tempEdit, "Applied", false, { diff: "+1 const temporary = true;" });
    await Promise.resolve();
    const quietTitle = themes.theme.style("edit", { fg: rgbColor(181, 137, 0), bold: true });
    assert.ok(tempEdit.render(100).join("").includes(quietTitle));
    assert.ok(tempEdit.render(100).join("").includes(themes.theme.style("[tmp] scratch/new.ts", argumentStyle(themes.theme))));
    assert.doesNotMatch(body(tempEdit), /const temporary/);
    tempEdit.setExpanded(true);
    assert.ok(tempEdit.render(100).join("").includes(quietTitle));
    assert.match(body(tempEdit), /const temporary/);
    tempEdit.setExpanded(false);
    finish(tempEdit, "permission denied", true);
    assert.match(body(tempEdit), /permission denied/);
    const failed = tempEdit.render(100).join("");
    assert.ok(failed.includes(themes.theme.style("edit", { ...failureStyle(themes.theme), bold: true })));
    assert.ok(failed.includes(themes.theme.style("permission denied", failureStyle(themes.theme))));
    const externalWrite = tool("write", { path: "~/.example.conf" }, "external-write", subdir);
    finish(externalWrite, "Written");
    assert.ok(externalWrite.render(100).join("").includes(themes.theme.style("[external] ~/.example.conf", argumentStyle(themes.theme))));
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
  const write = tool("write", { path: "new.ts", content: "line one\nline two" });
  finish(write, "Written");
  assert.equal(rows(write).length, 1);
  assert.equal(boldText(write.render(100).find(line => plain(line))), "write");
  write.setExpanded(true);
  assert.match(body(write), /line one/);
  assert.doesNotMatch(body(write), /^ +\d+ (?:\+ )?line one/m);
  const grep = tool("grep", { path: "src", pattern: "needle" });
  finish(grep, "a.ts:1: needle\na.ts-2- context\nb.ts:3: needle", false, undefined, 10_000);
  const find = tool("find", { pattern: "*.ts" });
  finish(find, "a.ts\nb.ts\n\n[limit reached]", false, { resultLimitReached: 2 });
  const ls = tool("ls", { path: "src" });
  finish(ls, "(empty directory)");
  const mcp = tool("mcp__docs__search", { query: "日本語 😀" });
  finish(mcp, '{"results":["first","second"]}');
  await Promise.resolve();
  assert.match(body(grep), /grep needle · src +10\.0 s · 2 matches {3}$/);
  assert.ok(grep.render(100).join("").includes(themes.theme.style(" · 2 matches", darkMetadata)));
  assert.doesNotMatch(body(grep), /context/);
  grep.setExpanded(true);
  assert.match(body(grep), /a\.ts-2- context/);
  assert.ok(grep.render(100).join("").includes(themes.theme.fg("toolOutput", "needle")));
  const paths = tool("find", { pattern: "*.ts" }, "paths");
  finish(paths, "src/file.ts");
  paths.setExpanded(true);
  assert.ok(paths.render(100).join("").includes(themes.theme.fg("toolOutput", "file.ts")));
  const folders = tool("ls", {}, "folders");
  finish(folders, "src/\nREADME");
  folders.setExpanded(true);
  assert.ok(folders.render(100).join("").includes(themes.theme.fg("accent", "src/")));
  assert.match(body(find), /find \*\.ts · \. · 2 files \(limited\)/);
  assert.match(body(ls), /ls src · 0 entries/);
  const precise = tool("grep", { path: "/tmp/src", pattern: "foo(", literal: true, glob: "*.ts", ignoreCase: true, context: 2 });
  finish(precise, "No matches found");
  const limited = tool("ls", { path: "/tmp/src", limit: 3 });
  finish(limited, "a\nb");
  const missingDir = tool("find", { pattern: "*.ts", path: "missing" });
  finish(missingDir, "Path not found", true);
  await Promise.resolve();
  assert.match(body(precise), /grep foo\( · src · \*\.ts · literal · ignore case · context 2 · 0 matches/);
  assert.match(body(limited), /ls src · limit 3 · 2 entries/);
  assert.match(body(missingDir), /find .*Failed.*\n.*Path not found/);
  precise.setExpanded(true);
  assert.match(rows(precise, 36).join(" "), /\/tmp\/src.*literal.*No matches found/);
  assert.match(body(mcp), /^ *search · docs · 2 results/);
  assert.doesNotMatch(body(mcp), /日本語|first/);
  mcp.setExpanded(true);
  assert.match(body(mcp), /日本語 😀/);
  assert.match(body(mcp), /first/);
  const knowledge = tool("mcp__knowledge__search", { text: "Cloud lab" }, "knowledge-search");
  const hits = { results: [
    { title: "Lab notes", heading: "Lab notes > Setup > Local", snippet: "> **[First] line**\n```sh\n`Second line`\n```\nThird line" },
    { title: "Other note", snippet: "Another match" },
  ] };
  finish(knowledge, JSON.stringify({ result: JSON.stringify(hits) }), false, undefined, 340);
  await Promise.resolve();
  assert.match(body(knowledge), /search · knowledge "Cloud lab" +2 results {3}$/);
  assert.doesNotMatch(body(knowledge), /Lab notes/);
  knowledge.setExpanded(true);
  const expandedSearch = knowledge.render(100).map(line => plain(line).trimEnd()).join("\n");
  assert.match(expandedSearch, /\n {2}1\. Lab notes\n {5}Section: Setup → Local\n {5}First line\n {5}Second line\n\n {2}2\. Other note\n {5}Another match/);
  assert.doesNotMatch(expandedSearch, /Third line|"results"|\*\*|`|\[First\]/);
  const noHits = tool("mcp__knowledge__search", { text: "absent" }, "knowledge-empty");
  finish(noHits, '{"results":[]}');
  await Promise.resolve();
  assert.match(body(noHits), /0 results/);
  noHits.setExpanded(true);
  assert.match(body(noHits), /No results/);
  const note = tool("mcp__knowledge__read", { path: "folder/Cloud notes.md", heading: "Setup" }, "knowledge-read");
  finish(note, JSON.stringify({ text: "## Setup\n\nSome **bold** text." }), false, undefined, 120);
  await Promise.resolve();
  assert.match(body(note), /read · knowledge Cloud notes › Setup$/);
  note.setExpanded(true);
  assert.match(body(note), /Some bold text\./);
  assert.doesNotMatch(body(note), /"text"|\*\*bold\*\*/);
  for (const [action, created] of [["propose_note", true], ["propose_edit", false]]) {
    const args = { topic: "devpod", body: "## Policy\n\nUse **pinned** images.", ...(created ? { title: "DevPod policy", parent: ["Dotfiles"] } : { path: "Ops/DevPod policy.md", reason: "Match runtime" }) };
    const component = tool(`mcp__knowledge__${action}`, args);
    assert.match(body(component), /knowledge DevPod policy/);
    const pr = { pr: "https://github.com/org/vault/pull/42", path: "Ops/DevPod policy.md", new_pr: created, branch: "knowledge/devpod" };
    if (created) component.updateResult({ content: [{ type: "text", text: JSON.stringify(pr) }], structuredContent: { result: JSON.stringify(pr) }, isError: false, durationMs: 250 }, false);
    else finish(component, JSON.stringify(pr), false, undefined, 250);
    await Promise.resolve();
    assert.match(body(component), new RegExp(`${created ? "Opened" : "Updated"} PR #42 {3}$`));
    assert.doesNotMatch(body(component), /pinned|https:|new_pr/);
    component.setExpanded(true);
    assert.match(body(component), /Note: Ops\/DevPod policy\.md/);
    assert.match(body(component), /Pull request: https:\/\/github.com\/org\/vault\/pull\/42/);
    assert.match(body(component), created ? /Parent: Dotfiles/ : /Reason: Match runtime/);
    assert.match(body(component), /Use pinned images/);
    assert.doesNotMatch(body(component), /new_pr|\*\*pinned\*\*/);
    assert.ok(component.render(20).every(line => visibleWidth(line) <= 20));
  }
  for (const [action, payload, count, detail] of [
    ["propose_edit", { state: "staged", path: "N.md", heading: "VM", pr: "ignored", new_pr: true }, "Draft staged", "Section: VM"],
    ["propose_note", { state: "staged", path: "N.md", topic: "vm" }, "Draft staged", "Topic: vm"],
    ["propose_note", { state: "withdrawn", path: "N.md" }, "Draft withdrawn", "Note: N.md"],
    ["propose_edit", { state: "unchanged", path: "N.md" }, "No change", "Note: N.md"],
    ["propose_edit", { state: "conflict", error: "stale revision" }, "Conflict", "Reason: stale revision"],
    ["propose_note", { state: "disabled", error: "no token" }, "Writing disabled", "Reason: no token"],
    ["resolve_target", { source: "review", path: "N.md", heading: "VM" }, "Open review", "Note: N.md"],
    ["resolve_target", { source: "published", path: "N.md", heading: "VM", can_create_child: true, body: "" }, "Eligible for first fact", "Section: VM"],
    ["stage_section", { error: "stale revision" }, "Not applied", "Reason: stale revision"],
    ["status", { notes: 1, drafts: [{ topic: "vm", state: "publishing", failure: "review closed" }] }, "delivery delayed", "vm: review closed"],
    ["status", { notes: 7, unresolved_links: 2, parent_cycles: [] }, "7 notes", "Unresolved links: 2"],
    ["related", { parents: [], children: [{ path: "Notes/child.md" }], links_out: [], backlinks: [] }, "1 relation", "Children: Notes/child.md"],
    ["list_proposals", [{ topic: "devpod", pr: "https://github.com/org/vault/pull/42" }], "1 open PR", "devpod: https://github.com/org/vault/pull/42"],
  ]) {
    const component = tool(`mcp__knowledge__${action}`, {});
    finish(component, JSON.stringify({ result: JSON.stringify(payload) }));
    await Promise.resolve();
    assert.ok(body(component).includes(count));
    component.setExpanded(true);
    assert.ok(body(component).includes(detail));
    if (action.startsWith("propose_")) assert.doesNotMatch(body(component), /Opened PR|Updated PR|Pull request:|ignored/);
  }
  for (const [name, args, data, details, summary, expanded] of [
    ["tool_search", { query: "docs" }, undefined, { loaded: ["lookup"] }, "1 tool", "lookup"],
    ["list_mcp_resources", {}, { resources: [], errors: [{ server: "docs", error: "offline" }] }, {}, "0 resources · 1 failed", "docs: offline"],
    ["list_mcp_resource_templates", { server: "docs" }, { resourceTemplates: [{ server: "docs", name: "Guide", uriTemplate: "doc://{id}" }], nextCursor: "next" }, {}, "1 template", "Next cursor: next"],
    ["read_mcp_resource", { server: "docs", uri: "doc://42" }, { contents: [{ text: "Guide contents" }] }, {}, "1 part", "Guide contents"],
  ]) {
    const c = tool(name, args);
    c.updateResult({ content: [{ type: "text", text: name === "tool_search" ? "lookup" : name === "read_mcp_resource" ? "Guide contents" : JSON.stringify(data) }], details, structuredContent: data, durationMs: 50 }, false);
    await Promise.resolve();
    assert.ok(body(c).includes(summary));
    c.setExpanded(true);
    assert.ok(body(c).includes(expanded));
    assert.ok(c.render(18).every(row => visibleWidth(row) <= 18));
  }
  const failedProposal = tool("mcp__knowledge__propose_note", { title: "Missing" });
  finish(failedProposal, "Permission denied", true);
  assert.match(body(failedProposal), /Permission denied/);
  assert.doesNotMatch(body(failedProposal), /Opened PR|Updated PR/);
  const unknownProposal = tool("mcp__knowledge__propose_edit", { path: "Notes/X.md" });
  finish(unknownProposal, "Unrecognized server response");
  unknownProposal.setExpanded(true);
  assert.match(body(unknownProposal), /Unrecognized server response/);
  const exa = tool("mcp__exa__web_search_exa", { query: "Pi docs" }, "exa-search");
  finish(exa, "Title: Pi docs\nURL: https://pi.dev/\nPublished: N/A\nHighlights:\nOverview\n---\n\nTitle: Packages\nURL: https://pi.dev/packages\nHighlights:\nDetails");
  await Promise.resolve();
  assert.match(body(exa), /search · exa "Pi docs" +2 results/);
  exa.setExpanded(true);
  assert.match(body(exa), /1\. Pi docs[\s\S]*https:\/\/pi\.dev\/[\s\S]*Overview[\s\S]*2\. Packages[\s\S]*Details/);
  assert.ok(exa.render(20).every(line => visibleWidth(line) <= 20));
  assert.doesNotMatch(body(exa), /Published: N\/A/);
  const opaque = tool("mcp__exa__web_search_exa", { query: "opaque" }, "exa-opaque");
  finish(opaque, "Warning: truncated output");
  await Promise.resolve();
  assert.doesNotMatch(body(opaque), /Done|results/);
  opaque.setExpanded(true);
  assert.match(body(opaque), /Warning: truncated output/);
  const fetched = tool("mcp__exa__web_fetch_exa", { urls: ["https://pi.dev/"] }, "exa-fetch");
  finish(fetched, "# Pi\n\nA **coding agent**.");
  assert.match(body(fetched), /fetch · exa https:\/\/pi\.dev\//);
  fetched.setExpanded(true);
  assert.match(body(fetched), /A coding agent\./);
  const writeFixture = mkdtempSync(join(tmpdir(), "pi-write-preview-"));
  try {
    const existing = join(writeFixture, "old.txt");
    const fresh = join(writeFixture, "new.txt");
    writeFileSync(existing, "old");
    for (const [path, status] of [[existing, "Overwritten"], [fresh, "New file"]]) {
      await emit("tool_call", { toolName: "write", toolCallId: path, input: { path, content: "written" } });
      const call = tool("write", { path, content: "written" }, path, writeFixture);
      finish(call, "Written");
      assert.match(body(call), new RegExp(`· ${status}`));
      assert.equal(rows(call).length, 1, "write stays collapsed without a numbered preview");
    }
  } finally {
    rmSync(writeFixture, { recursive: true, force: true });
  }
  const longPath = `hidden-root/${"deep-日本語-directory/".repeat(5)}target.ts`;
  for (const name of ["read", "edit", "write"]) {
    const args = name === "read" ? { path: longPath, offset: 12, limit: 8 } : { path: longPath };
    const call = tool(name, args, `${name}-long-path`);
    const tail = name === "read" ? "target.ts:12-19" : "target.ts";
    finish(call, "done");
    for (const width of [35, 60, 100]) {
      const [header, ...rest] = rows(call, width);
      assert.equal(rest.length, 0);
      assert.match(header, new RegExp(`^ *${name} …`));
      assert.ok(visibleWidth(header) <= Math.floor(width * 0.7));
      assert.ok(header.includes(tail));
      assert.doesNotMatch(header, /hidden-root/);
    }
    if (name === "read") assert.match(rows(call, 25)[0], /target\.ts$/, "hide the range before clipping the file name");
    call.setExpanded(true);
    assert.ok(rows(call, 200)[0].includes(longPath + (name === "read" ? ":12-19" : "")));
    assert.ok(rows(call, 35).length > 1, "expanded paths wrap instead of being cut off");
  }
  assert.match(body(tool("read", { path: "a.ts", offset: 15 }, "read-offset")), /a\.ts:15$/);
  assert.match(body(tool("read", { path: "a.ts", limit: 4 }, "read-limit")), /a\.ts:1-4$/);
  assert.match(body(tool("read", { path: "a.ts" }, "read-all")), /a\.ts$/);
  const unknown = tool("custom", { query: `START ${"long ".repeat(21)}END` });
  assert.match(body(unknown), /^ *custom START.*\.\.\.$/);
  assert.doesNotMatch(body(unknown), /END/);
  assert.ok(visibleWidth(body(unknown)) <= 70);
  const partialArgs = tool("read", {});
  partialArgs.updateArgs({ path: "file.ts" });
  assert.match(body(partialArgs), /file.ts/);
  const scriptLine = `text('${"long script ".repeat(6)}TAIL');`;
  const outputLine = "script result " + "y".repeat(70);
  const code = tool("codemode", { code: `${scriptLine}\ntext('second line');` });
  code.updateResult({ content: [{ type: "text", text: "Script completed\nWall time 1.25 seconds\nOutput:\n" },
    { type: "text", text: outputLine }], details: { calls: [] }, durationMs: 1250 }, false);
  assert.equal(rows(code).length, 1);
  assert.match(body(code), /^ codemode +No tool calls$/);
  assert.doesNotMatch(body(code), /TAIL|second line|script result/);
  assert.ok(rows(code, 24).every(row => visibleWidth(row) <= 24));
  code.setExpanded(true);
  assert.match(body(code), /TAIL[\s\S]*second line[\s\S]*script result/);
  assert.doesNotMatch(body(code), /Wall time|Output:/);
  for (const width of [1, 2, 24, 55, 100]) {
    const expanded = rows(code, width);
    assert.equal(visibleWidth(expanded[0]), width, "the expanded header paints the full width");
    assert.ok(expanded.every(row => visibleWidth(row) <= width), `expanded Codemode fits at ${width} columns`);
  }
  assert.ok(rows(code).some(row => row.trim() === scriptLine), "expanded script uses columns beyond the compact width");
  assert.ok(rows(code).some(row => row.trim() === outputLine), "expanded output uses columns beyond the compact width");

  const trace = tool("codemode", { code: 'const calls = await Promise.allSettled([]);' }, "codemode-trace");
  const child = (name, args, status, details) => ({ id: "codemode-trace/?", name, args, status, ...details });
  const nestedRead = child("read", JSON.stringify({ path: "src/app.ts", offset: 2, limit: 30 }), "ok", { durationMs: 18 });
  const nestedBash = child("bash", JSON.stringify({ command: 'printf "hello"\n\x1b[2Jsleep 2' }), "running");
  const nestedSearch = child("mcp__knowledge__search", JSON.stringify({ text: "Find deployment docs" }), "running");
  const nestedEdit = child("edit", '{"path":"src/settings.ts","edits":[{"oldText":"SECRET_OLD_TEXT...', "ok", { durationMs: 10 });
  const nestedFailure = child("codex_web_search", '{"query":"Long query with \\"quotes\\" and a cut escape \\u0...', "error", { durationMs: 10_000, error: "Search failed" });
  const cancelled = child("bash", '{"command":"sleep 99"}', "cancelled");
  const missing = child("read", JSON.stringify({ path: "deep/nested/".repeat(6) + "missing.json" }), "error");
  assert.match(body(trace), /^ codemode +Preparing {3}$/);
  trace.markExecutionStarted();
  assert.match(body(trace), /^ codemode +Running {3}$/);
  trace.updateResult({ content: [], details: { calls: [nestedRead, nestedBash, nestedSearch, nestedEdit] } }, true);
  assert.equal(rows(trace).length, 1);
  assert.match(body(trace), /1 read, 1 shell, 1 search · knowledge, 1 edit/);
  assert.doesNotMatch(body(trace), /const calls|src\/app/);
  trace.setExpanded(true);
  assert.match(body(trace), /read src\/app\.ts:2-31[\s\S]*printf "hello"[\s\S]*sleep 2[\s\S]*search · knowledge Find deployment docs[\s\S]*edit src\/settings\.ts[\s\S]*const calls/);
  assert.doesNotMatch(body(trace), /SECRET_OLD_TEXT|\x1b\[2J/);
  trace.setExpanded(false);
  now += 599;
  for (const tick of timers.values()) tick();
  assert.equal(rows(trace).length, 1, "fast calls must not flash child rows");
  now++;
  for (const tick of timers.values()) tick();
  const childFrame = prefix => trace.render(100).find(line => plain(line).includes(prefix));
  const runningChild = childFrame('printf');
  assert.ok(runningChild && !childFrame('read src/app.ts'), "only running children appear after the delay");
  assert.equal(boldText(runningChild), "printf");
  assert.equal(boldText(childFrame('search · knowledge Find')), "search · knowledge");
  now += 240;
  for (const tick of timers.values()) tick();
  assert.notEqual(childFrame('printf'), runningChild);
  assert.equal(plain(childFrame('printf')), plain(runningChild));
  assert.ok(!childFrame('read src/app.ts'));
  const shortShell = { ...nestedBash, status: "ok", durationMs: 900 };
  trace.updateResult({ content: [], details: { calls: [nestedRead, shortShell, nestedSearch, nestedEdit] } }, true);
  assert.match(body(trace), /search · knowledge/);
  assert.doesNotMatch(body(trace), /printf/, "a short successful shell disappears while the script is still running");
  trace.updateResult({
    content: [{ type: "text", text: "Script completed\nWall time 10.5 seconds\nOutput:\n" }, { type: "text", text: "script answer" }],
    details: { calls: [nestedRead, shortShell, nestedEdit, nestedFailure, cancelled] }, durationMs: 10_500,
  });
  assert.equal(rows(trace)[0], " codemode ×5  read src/app.ts:2-31");
  assert.ok(childFrame("search · codex").includes(themes.theme.style("Failed", failedStyle)));
  assert.equal(rows(trace).length, 5);
  assert.match(rows(trace, 38)[3], /Failed/);
  assert.match(rows(trace)[4], /sleep 99 +Cancelled {3}$/);
  assert.doesNotMatch(body(trace), /[✓✗⊘]|1 failed|1 cancelled/);
  assert.doesNotMatch(body(trace), /script answer|Search failed|const calls/);
  trace.setExpanded(true);
  now += 210;
  assert.ok(childFrame('search · codex').includes(themes.theme.style("Failed", failedStyle)));
  assert.ok(childFrame('search · codex').includes(themes.theme.style("search · codex", { ...failedStyle, bold: true })));
  assert.match(plain(childFrame('sleep 99')), /sleep 99 +Cancelled {3}$/);
  assert.doesNotMatch(body(trace), /[✓✗⊘]/);
  assert.match(rows(trace)[0], /codemode ×5 +10\.5 s {3}$/);
  assert.match(body(trace), /read[\s\S]*printf[\s\S]*edit[\s\S]*Search failed[\s\S]*const calls[\s\S]*script answer/);
  assert.doesNotMatch(body(trace), /Wall time|Output:/);

  const lateTrace = tool("codemode", { code: "text('late');" }, "late-trace");
  lateTrace.markExecutionStarted();
  lateTrace.updateResult({ content: [], details: { calls: [] } }, true);
  now += 710;
  for (const tick of timers.values()) tick();
  assert.equal(rows(lateTrace).length, 1);
  lateTrace.updateResult({ content: [], details: { calls: [nestedBash] } }, true);
  assert.match(body(lateTrace), /printf/, "late children appear on their first update");
  finish(lateTrace, "");

  const crowded = tool("codemode", { code: "text('crowded');" }, "crowded-trace");
  crowded.markExecutionStarted();
  const crowdedCalls = [nestedFailure, ...Array.from({ length: 10 }, (_, i) => ({ ...nestedRead, status: "running", args: JSON.stringify({ path: "file-" + i }) })), nestedBash];
  crowded.updateResult({ content: [], details: { calls: crowdedCalls } }, true);
  assert.match(body(crowded), /1 failed/);
  assert.equal(rows(crowded).length, 1);
  now += 720;
  for (const tick of timers.values()) tick();
  assert.equal(rows(crowded).length, 10, "header, eight running children and an overflow hint");
  assert.match(body(crowded), /read file-7[\s\S]*3 more calls/);
  assert.doesNotMatch(body(crowded), /Long query/);
  crowded.setExpanded(true);
  assert.equal(body(crowded).match(/read file-/g)?.length, 10);
  assert.doesNotMatch(body(crowded), /more calls/);
  crowded.setExpanded(false);
  finish(crowded, "done", false, { calls: [missing] });
  assert.match(rows(crowded, 55)[0], /missing.json +Failed {3}$/);
  finish(crowded, "done", false, { calls: [missing, ...Array.from({ length: 9 }, (_, i) => ({
    ...nestedBash, args: JSON.stringify({ command: `printf shell-${i}` }), status: "ok", durationMs: 10_000,
  }))] });
  assert.equal(rows(crowded).length, 10);
  assert.match(rows(crowded)[0], /codemode ×10 +read .*missing.json +Failed {3}$/);
  assert.match(rows(crowded)[9], /printf shell-8 +10\.0 s {3}$/);

  const fast = tool("codemode", { code: "const value = 1;" }, "codemode-fast");
  fast.markExecutionStarted();
  finish(fast, "hidden output", false, { calls: [shortShell, { ...nestedBash, status: "ok" }, nestedRead] }, 950);
  const compact = [' codemode ×3  printf "hello" ; sleep 2', '              printf "hello" ; sleep 2', '              read src/app.ts:2-31'];
  assert.deepEqual(rows(fast), compact);
  const clickRow = (item, y, x = 20) => item.handleMouse({ type: "click", button: "left", x, y, width: 100, height: item.render(100).length });
  {
    const loadedBatch = await loadExtensions([fileURLToPath(new URL("../extensions/bash-batch.ts", import.meta.url))], "/tmp", events);
    assert.deepEqual(loadedBatch.errors, []);
    const batch = loadedBatch.extensions[0].tools.get("bash_batch").definition;
    const args = { commands: [{ command: "pwd" }, { command: "git status -sb" }] };
    const card = tool("bash_batch", args, "batch");
    assert.match(body(card), /shell +Preparing/);
    card.markExecutionStarted();
    const updates = [];
    const result = await batch.execute("batch", args, undefined, update => updates.push(update), {
      async executeTool(name, { command }) {
        assert.equal(name, "bash");
        const isError = command !== "pwd";
        return { isError, durationMs: 12000, result: {
          details: { shellOutcome: isError ? { kind: "timeout" } : { kind: "exit", exitCode: 0 } },
          content: [{ type: "text", text: isError ? "deadline reached" : "ok 😀\n\n[2] fake" }],
        } };
      },
    });
    card.updateResult(updates[0], true);
    assert.match(body(card), /shell ×2 +2 running/);
    advance(720);
    card.updateResult(updates[1], true);
    assert.match(body(card), /1 running[\s\S]*git status/);
    assert.doesNotMatch(body(card), /pwd/);
    card.updateResult(result, false);
    assert.match(body(card), /shell ×2 +pwd +12\.0 s.*\n +git status -sb +Timed out/);
    assert.doesNotMatch(body(card), /deadline|fake|codemode|Failed/);
    assert.match(rows(card, 45)[0], /sh ×2 +pwd/);
    assert.equal(clickRow(card, 1, 2)?.handled, true);
    assert.match(body(card), /shell ×2 +1 failed/);
    clickRow(card, 1, 2);
    clickRow(card, 2);
    assert.match(body(card), /deadline reached/);
    assert.doesNotMatch(body(card), /fake/);
    clickRow(card, 2);
    assert.match(body(card), /pwd[\s\S]*ok 😀[\s\S]*fake[\s\S]*git status[\s\S]*deadline reached/);
    assert.doesNotMatch(body(card), /Script|\[1\] exit|codemode/);
    for (const width of [12, 38, 80]) assert.ok(card.render(width).every(line => visibleWidth(line) <= width));
    card.setExpanded(false);
    const restored = tool("bash_batch", args, "restored-batch");
    finish(restored, "[1] exit 0\nold output\n\n[2] exit 0\nother output", false, { calls: [{ isError: false }, { isError: false }] });
    assert.match(body(restored), /shell ×2 +pwd\n +git status/);
    restored.setExpanded(true);
    assert.match(body(restored), /old output[\s\S]*other output/);
    advance(1600);
  }
  assert.equal(clickRow(fast, 2)?.handled, true);
  assert.equal(fast.commandOnly, true);
  assert.equal(rows(fast)[0], compact[0]);
  assert.match(rows(fast)[1], /printf "hello" *$/);
  assert.match(rows(fast)[2], /sleep 2 *$/);
  assert.equal(rows(fast)[3], compact[2]);
  assert.doesNotMatch(body(fast), /const value|hidden output/);
  assert.equal(clickRow(fast, 2)?.handled, true);
  assert.match(body(fast), /printf[\s\S]*sleep 2[\s\S]*read src\/app\.ts[\s\S]*const value[\s\S]*hidden output/);
  fast.setExpanded(false);
  assert.deepEqual(rows(fast), compact);
  trace.setExpanded(false);
  assert.equal(clickRow(trace, 4)?.handled, true);
  assert.match(body(trace), /search · codex[\s\S]*Search failed[\s\S]*sleep 99/);
  assert.doesNotMatch(body(trace), /const calls|script answer/);
  trace.setExpanded(false);

  const slow = tool("codemode", { code: "await task();" }, "codemode-slow");
  const nestedChain = child("bash", JSON.stringify({ command: "set -e; printf alpha; printf beta; printf gamma" }),
    "ok", { durationMs: 10_000 });
  finish(slow, "done", false, { calls: [{ ...shortShell, durationMs: 9999 }, nestedChain] }, 10_100);
  assert.equal(rows(slow).length, 2);
  assert.match(rows(slow)[0], /^ codemode ×2 +printf "hello" ; sleep 2$/);
  assert.match(rows(slow)[1], /printf alpha .*10\.0 s {3}$/);
  assert.equal(clickRow(slow, 1).handled, true);
  assert.equal(slow.commandRow, 0);
  assert.match(rows(slow)[0], /^ codemode ×2 +printf "hello" *$/);
  slow.setExpanded(true);
  assert.match(rows(slow)[0], /^ codemode ×2 +10\.1 s {3}$/);
  assert.match(body(slow), /sleep 2[\s\S]*printf gamma/);

  const page = (offset, limit, props = {}) => child("read", JSON.stringify({ path: "tools/pi/README.md", offset, limit }), "ok", props);
  const pages = Array.from({ length: 7 }, (_, i) => page(1 + i * 350, 350));
  const pageGroup = tool("codemode", { code: "await run()" }, "pages");
  const showPages = calls => finish(pageGroup, "shared output", false, { calls }, 31_500);
  showPages([...pages, nestedEdit]);
  assert.deepEqual(rows(pageGroup), [" codemode ×8  read tools/pi/README.md:1-2450 ×7", "              edit src/settings.ts"]);
  assert.match(rows(pageGroup, 40)[0], /^ cm ×8 +read .*README\.md:1-2450 ×7$/);
  for (const width of [1, 4, 12, 24, 40, 48, 80]) assert.ok(pageGroup.render(width).every(line => visibleWidth(line) <= width));
  assert.equal(clickRow(pageGroup, 1).handled, true);
  assert.equal(rows(pageGroup).length, 8);
  for (let i = 0; i < 7; i++) assert.ok(rows(pageGroup)[i].includes("README.md:" + (i * 350 + 1) + "-" + (i + 1) * 350));
  assert.doesNotMatch(body(pageGroup), /shared output|await run/);
  pageGroup.setExpanded(false);
  showPages([page(null, 50), page(180, 41), page(410, 21), { ...nestedFailure, error: "denied" }]);
  assert.match(rows(pageGroup)[0], /README\.md:1-50, 180-220, 410-430 ×3$/);
  assert.equal(clickRow(pageGroup, 2).handled, true);
  assert.match(body(pageGroup), /README\.md:1-50, 180-220, 410-430 ×3[\s\S]*denied/);
  pageGroup.setExpanded(false);
  showPages([page(1, 10), page(11, 10, { status: "error" }), page(21, 10), page(31, 10, { status: "cancelled" }),
    page(41, 10), page(51, 10, { durationMs: 12000 }), page(61, 10), nestedEdit, page(71, 10), nestedRead, page(81, 10)]);
  assert.equal(rows(pageGroup).length, 11);
  assert.match(rows(pageGroup)[1], /11-20 +Failed/);
  assert.match(rows(pageGroup)[3], /31-40 +Cancelled/);
  assert.match(rows(pageGroup)[5], /51-60 +12\.0 s/);
  const cutRead = child("read", '{"path":"tools/pi/README.md","offset":1,"lim...', "ok");
  showPages([cutRead, cutRead, page(4, 10), page(14, null)]);
  assert.equal(rows(pageGroup).length, 3);
  assert.match(rows(pageGroup)[2], /README\.md:4-… ×2$/);
  showPages([page(1, 10), page(11, 10)]);
  assert.equal(clickRow(pageGroup, 1, 2).handled, true);
  assert.match(body(pageGroup), /codemode ×2 +2 read/);
  assert.equal(clickRow(pageGroup, 1, 2).handled, true);
  assert.match(body(pageGroup), /codemode ×2 +read tools\/pi\/README.md:1-20 ×2$/);

  const numbered = (n, props = {}, directory = n % 2 ? "alpha" : "beta") => child("read",
    JSON.stringify({ path: "cache/" + directory + "/limits-" + n + ".json", offset: 1, limit: 1 }), "ok", props);
  const snapshots = Array.from({ length: 40 }, (_, i) => numbered(1001 + i));
  const failedScript = tool("codemode", { code: "privateScript()" }, "failed-script");
  const diagnostic = child("read", '{"path":"cache/diagnostic.json","limit":1}', "ok");
  finish(failedScript, "Script error:\nSyntaxError: incomplete JSON", true, { calls: [nestedEdit, diagnostic, ...snapshots] });
  const summary = rows(failedScript);
  assert.equal(summary.length, 4);
  assert.match(summary[0], /codemode ×42 +SyntaxError: incomplete JSON +Failed/);
  assert.match(summary[2], /read cache\/diagnostic\.json:1-1/);
  assert.match(summary[3], /read cache\/\{alpha,beta\}\/limits-\*\.json ×40$/);
  for (const width of [1, 8, 24, 40, 64, 80]) assert.ok(failedScript.render(width).every(line => visibleWidth(line) <= width));
  assert.equal(clickRow(failedScript, 4).handled, true);
  const opened = rows(failedScript);
  assert.equal(opened.length, 43);
  for (const [i, call] of snapshots.entries()) assert.ok(opened[3 + i].includes(JSON.parse(call.args).path + ":1-1"));
  assert.doesNotMatch(body(failedScript), /privateScript/);
  failedScript.setExpanded(false);
  assert.deepEqual(rows(failedScript), summary);
  const fileSeries = [1, 2, 3].map(n => numbered(n, {}, "alpha"));
  showPages([...fileSeries, numbered(4, { status: "error" }), ...fileSeries, numbered(5, { status: "cancelled" }),
    numbered(6, { durationMs: 12000 }), numbered(7, { cost: 1 }), ...fileSeries.slice(0, 2)]);
  assert.equal(rows(pageGroup).length, 8);
  assert.match(rows(pageGroup)[0], /read cache\/alpha\/limits-\*\.json ×3$/);
  assert.match(rows(pageGroup)[1], /limits-4\.json.*Failed/);
  assert.match(rows(pageGroup)[3], /limits-5\.json.*Cancelled/);
  assert.match(rows(pageGroup)[4], /limits-6\.json.*12\.0 s/);
  showPages([...fileSeries.slice(0, 2), numbered(3, {}, "other/alpha"), numbered(4, {}, "other/beta")]);
  assert.equal(rows(pageGroup).length, 4);

  for (const dir of [".", "..", ".cache"]) {
    const local = [1, 2, 3].map(n => child("read", JSON.stringify({ path: dir + "/item-" + n + ".json" }), "ok"));
    showPages(local);
    assert.equal(rows(pageGroup).length, 1, dir);
    assert.ok(body(pageGroup).includes("item-*.json ×3"));
    assert.equal(clickRow(pageGroup, 1).handled, true);
    for (const call of local) assert.ok(body(pageGroup).includes(JSON.parse(call.args).path));
    pageGroup.setExpanded(false);
  }

  const onlyRead = tool("codemode", { code: "await task();" }, "single-hidden-read");
  finish(onlyRead, "done", false, { calls: [nestedRead] });
  assert.deepEqual(rows(onlyRead), [" codemode     read src/app.ts:2-31"]);
  finish(onlyRead, "done", false, { calls: [nestedRead] }, 12300);
  assert.match(body(onlyRead), /read src\/app\.ts:2-31 +12\.3 s {3}$/);
  onlyRead.setExpanded(true);
  for (const name of ["codemode", "read", "mcp__knowledge__read"]) {
    const failure = tool(name, {}, "long-" + name);
    finish(failure, Array.from({ length: 13 }, (_, i) => "error-" + i).join("\n"), true);
    assert.equal(rows(failure).length, name === "codemode" ? 1 : 2);
    assert.match(rows(failure).at(-1), name === "codemode" ? /error-0 +Failed {3}$/ : /error-0$/);
    failure.setExpanded(true);
    assert.match(body(failure), /error-12/);
    assert.doesNotMatch(body(failure), /… \+/);
    const wrapped = tool(name, {}, "wrapped-" + name);
    finish(wrapped, "界".repeat(500), true);
    assert.equal(rows(wrapped, 38).length, name === "codemode" ? 1 : 2);
    assert.ok(rows(wrapped, 38).every(line => visibleWidth(line) <= (name === "codemode" ? 38 : 26)));
  }
  assert.doesNotMatch(body(onlyRead), /more call/);
  const codeError = tool("codemode", { code: 'text("test");' }, "code-error");
  finish(codeError, "\x1b[38:2::255:0:0mscript failed\x1b[0m", true);
  assert.match(body(codeError), /codemode +script failed +Failed {3}$/);
  const scriptFailure = codeError.render(100).join("");
  assert.ok(scriptFailure.includes(themes.theme.style("codemode     ", failedStyle)));
  assert.ok(scriptFailure.includes(themes.theme.style("Failed", failedStyle)));
  assert.ok(scriptFailure.includes(themes.theme.style("script failed", argumentStyle(themes.theme))));
  assert.doesNotMatch(codeError.render(100).join(""), /\x1b\[38:2/);
  codeError.setExpanded(true);
  assert.match(codeError.render(100).join(""), /\x1b\[38:2::255:0:0mscript failed/);
  const devops = tool("bash", {
    command: "kubectl --context homelab --namespace monitoring get pods --selector 'app in (grafana, prometheus)' -o wide",
  }, "devops-kube");
  const generatingKube = body(devops);
  assert.match(generatingKube, /^ shell +kubectl get pods -l /);
  devops.setArgsComplete();
  devops.markExecutionStarted();
  assert.equal(body(devops), generatingKube, "formatted shell arguments stay in place at execution");
  devops.updateResult({ content: [{ type: "text", text: "partial pod list" }] }, true);
  assert.doesNotMatch(body(devops), /partial pod list/);
  finish(devops, "pod result", false, undefined, 520);
  assert.deepEqual(rows(devops), [" shell        kubectl get pods -l 'app in (grafana, prometheus)' -o wide · homelab/monitoring"]);
  assert.match(rows(devops, 45)[0], /^ sh +kubectl get pods/);
  assert.ok(rows(devops, 45).every(row => visibleWidth(row) <= 45));
  devops.setExpanded(true, true);
  assert.match(body(devops), /--context homelab --namespace monitoring/);
  assert.doesNotMatch(body(devops), /pod result|shell ·/);
  devops.setExpanded(true);
  assert.match(body(devops), /pod result/);
  for (const [index, command] of [
    "docker compose -f compose.yaml ps", "ansible-playbook -i inventory.ini site.yml --check",
    "terraform plan -input=false", "talosctl --nodes 192.0.2.10 get members",
    "sudo journalctl --unit kubelet --since \"1 hour ago\"", "/bin/df -h\n",
    "kubectl get pods \\\n  --namespace monitoring",
  ].entries()) {
    const call = tool("bash", { command }, `devops-${index}`);
    finish(call, "output");
    assert.match(body(call), /^ shell +(?:docker|ansible-playbook|terraform|talosctl|sudo|df|kubectl) /);
    assert.doesNotMatch(body(call), /output/);
  }
  for (const [index, command] of [
    "df -h | head", "df -h; echo done", "df -h \\\n\necho done", "df -t \"$(uname)\"", "echo kubectl get pods",
  ].entries()) {
    const call = tool("bash", { command }, `ordinary-shell-${index}`);
    finish(call, "output");
    assert.doesNotMatch(body(call), /DEVOPS/);
    if (command.includes("$(")) assert.match(body(call), /^ shell +df/);
  }

  function shellCase(command, id) {
    const call = tool("bash", { command }, id);
    finish(call, "done", false, undefined, 42);
    return call;
  }
  for (const [command, expected] of [
    ["docker compose --project-name demo -f /srv/demo/compose.prod.yaml up -d --wait --wait-timeout 60 api", "docker compose -f …/compose.prod.yaml up -d --wait api · demo"],
    ["docker compose -f a.yml logs -f --tail 8 api", "docker compose -f a.yml logs -f --tail 8 api"],
    ["docker run --rm -e API_TOKEN=secret app", "docker run --rm -e … app"],
    ["docker --context lab system prune --force", "docker system prune --force · lab"],
    ["ssh -o BatchMode=yes -T web 'journalctl -u nginx --since today --no-pager'", "ssh web › journalctl -u nginx --since today"],
    ["ssh -i key host 'cd /srv && docker compose ps'", "ssh host › … && docker compose ps · cwd /srv"],
    ["ssh host bash -s <<'SH'\nrm files\nSH", "ssh host › bash -s <<'SH' · 1 line"],
    ["ssh -p 2222 user@web sudo ss -lntp", "ssh -p 2222 user@web › sudo ss -lntp"],
    ["kubectl --token secret --context staging -n pay get pods --selector app=api -o wide", "kubectl get pods -l app=api -o wide · staging/pay"],
    ["kubectl -n app logs -f nginx --tail=80", "kubectl logs -f nginx --tail=80 · app"],
    ["kubectl -n app exec pod -- git -C /srv status", "kubectl exec pod -- git -C /srv status · app"],
    ["kubectl apply -f /srv/payment/app.yaml --dry-run=server -n prod", "kubectl apply -f …/app.yaml --dry-run=server · prod"],
    ["helm upgrade --install api ./chart -n dev --dry-run", "helm upgrade --install api ./chart --dry-run · dev"],
    ["git -C repo --no-pager diff --stat -- path", "git diff --stat -- path · repo"],
    ["git diff -- --no-pager -C", "git diff -- --no-pager -C"],
    ["ansible-playbook -vv -i prod site.yml --check --diff", "ansible-playbook -i prod site.yml --check --diff"],
    ["terraform -chdir=infra plan -var-file=vars -out=tfplan -input=false", "terraform plan -var-file=vars -out=tfplan · infra"],
    ["curl -sS -m 5 -H 'Authorization: secret' https://example.com", "curl https://example.com"],
    ["nix build ./nix#pi", "nix build ./nix#pi"],
  ]) {
    const direct = shellCase(command, command);
    assert.deepEqual(rows(direct), [" shell        " + expected], command);
    const nested = tool("codemode", { code: "await run();" }, command);
    finish(nested, "hidden", false, { calls: [child("bash", JSON.stringify({ command }), "ok")] });
    assert.deepEqual(rows(nested, 140), [" codemode     " + (command.startsWith("nix ") ? "nix …" : expected)], command);
    for (const width of [1, 8, 24, 40, 80]) for (const item of [direct, nested]) {
      assert.ok(rows(item, width).every(row => visibleWidth(row) <= width), command);
      assert.doesNotMatch(rows(item, width).join(""), /secret|hidden/);
    }
  }
  for (const command of ["vmstat 1 5", "iostat -xz 1", "pidstat -dur 1", "free -h", "sudo ss -lntp", "ip -br addr", "ip route get 192.0.2.1",
    "dig +short example.org", "sudo tcpdump -ni eth0 port 53", "lsblk -f", "df -hi", "dmesg -T", "systemctl status nginx", "lsof -i :443",
    "ps aux | head", "find . -type f", "rsync -a --delete --dry-run src/ dst/", "git status --short && ssh host uptime"]) {
    const line = body(shellCase(command, command));
    assert.equal(line, " shell        " + command.replace("ssh host uptime", "ssh host › uptime"));
  }
  for (const [command, expected] of [
    ["docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' demo", "docker inspect demo"],
    ["docker ps -a --format '{{.Names}}'", "docker ps -a"],
    ["ssh -o BatchMode=yes web 'if true; then echo a; fi'", "ssh web › …"],
    ["docker run -p 80:80 --name web -e KEY=secret nginx", "docker run -p 80:80 --name web -e … nginx"],
    ["docker exec -u root -e KEY=secret web echo -e hello", "docker exec -u root -e … web echo -e hello"],
    ["git -C repo status && git -C repo diff", "git status && git diff · repo"],
    ["git status && kubectl -n prod delete pod api", "git status && kubectl delete pod api · prod"],
    ["git --no-pager log --color=never --oneline -10", "git log --oneline -10"],
    ["ansible-playbook deploy.yml --check --limit web", "ansible-playbook deploy.yml --check · web"],
  ]) assert.equal(body(shellCase(command, command)), " shell        " + expected);
  for (const flags of ["--dry-run --delete", "--delete --dry-run"]) {
    const command = "rsync -a /path/to/important/files/ prod:/data/ " + flags;
    const nested = tool("codemode", { code: "await run();" }, flags);
    finish(nested, "hidden", false, { calls: [child("bash", JSON.stringify({ command }), "ok")] });
    for (const item of [shellCase(command, command), nested]) {
      assert.ok(rows(item, 80)[0].endsWith(flags));
      assert.match(rows(item, 48)[0], /--dry-run/);
    }
  }
  const mixed = tool("codemode", { code: "await run();" }, "mixed");
  finish(mixed, "hidden", false, { calls: [child("bash", '{"command":"pwd"}', "ok"), child("bash", '{"command":"kubectl get pods...', "ok")] });
  mixed.setExpanded(true, true);
  assert.match(body(mixed), /pwd[\s\S]*kubectl get pods\.\.\./);
  assert.doesNotMatch(body(mixed), /await run|hidden/);
  const deploy = shellCase("cd /srv/demo && docker compose -f compose.yaml config -q && docker compose -f compose.yaml up -d api", "deploy");
  assert.match(rows(deploy, 80)[0], /&& docker compose .*up -d api/);
  const last = shellCase("git status && terraform validate && terraform plan && terraform apply tfplan", "last");
  assert.match(rows(last, 80)[0], /&& terraform apply tfplan/);
  assert.doesNotMatch(body(last), /git status && terraform apply/);
  const pair = tool("codemode", { code: "await both()" }, "pair");
  finish(pair, "result", false, { calls: ["git status", "docker compose ps"].map(command => child("bash", JSON.stringify({ command }), "ok")) });
  assert.deepEqual(rows(pair, 80), [" codemode ×2  git status", "              docker compose ps"]);
  finish(pair, "result", false, { calls: ["git status", "git diff", "kubectl rollout restart deploy/api"].map(command => child("bash", JSON.stringify({ command }), "ok")) });
  assert.match(rows(pair, 80)[2], /kubectl rollout restart deploy\/api/);
  const check = tool("codemode", { code: "await check()" }, "dry-run");
  finish(check, "result", false, { calls: [child("bash", JSON.stringify({ command: "helm upgrade --install api ./chart -f values.yaml --dry-run" }), "ok")] });
  assert.match(rows(check, 80)[0], /helm upgrade .*--dry-run$/);
  assert.match(rows(check, 61)[0], /helm upgrade .*--dry-run$/);
  const wrap = (commands, id = "wrapped", status = "ok") => {
    const item = tool("codemode", { code: "await run()" }, id);
    finish(item, "hidden output", false, { calls: commands.map((command, i) => ({
      ...child("bash", JSON.stringify({ command }), i ? "ok" : status), id: id + "/" + (i + 1),
    })) });
    return item;
  };
  for (const make of [command => shellCase(command, "direct"), command => wrap([command])]) {
    for (const [command, width, commandOnly] of [["pwd", 40, false], ["git diff --check", 80, false],
      ["git --no-pager status --short", 80, true], ["git log --oneline -10 -- src/some/long/path", 28, true]]) {
      for (const vim of [false, true]) {
        const card = make(command);
        const chat = new VimTranscript(() => viewport, () => 0, () => {}, () => {}, assert.fail);
        const viewport = new ScrollView(chat);
        chat.addChild(card);
        const height = chat.render(width).length;
        if (vim) {
          assert.ok(chat.enter());
          chat.focused = true;
          chat.render(width);
          chat.handleInput("\x1b[C");
        } else assert.ok(chat.handleMouse({ type: "click", button: "left", x: 2, y: 1, screenX: 2, screenY: 1, width, height })?.handled);
        assert.ok(card.isExpanded);
        assert.equal(card.commandOnly, commandOnly, command + (vim ? " (Vim)" : " (click)"));
        const lines = rows(chat, width).join("\n");
        if (commandOnly) assert.doesNotMatch(lines, /hidden output|await run/);
        else assert.match(lines, /hidden output|result|output|done/);
      }
    }
  }
  const series = ["pwd", "git diff --check", "ls -l", "ssh web uptime", "rg hi src", "git status -sb", "node tools/pi/tests/compact-tools.test.mjs"];
  const cards = series.map((command, i) => wrap([command], "series-" + i));
  transcript.clear();
  for (const card of cards) transcript.addChild(card);
  for (const width of [40, 48, 63, 64, 100]) {
    const lines = rows(transcript, width);
    assert.equal(lines.length, series.length);
    assert.deepEqual(lines.slice(0, 6), series.slice(0, 6).map(command => (width < 64 ? " cm     " : " codemode     ") + command.replace("web uptime", "web › uptime")));
    assert.match(lines.at(-1), /compact-tools\.test\.mjs$/);
    assert.ok(transcript.render(width).find(line => plain(line).includes("git diff")).includes(themes.theme.fg("toolTitle", themes.theme.bold("git"))));
  }
  cards[3].setExpanded(true, true);
  assert.match(body(transcript), /ssh web uptime/);
  cards[3].setExpanded(false);
  assert.equal(rows(transcript, 40).length, 7);
  transcript.clear();
  for (const width of [1, 8, 24, 36, 40, 48, 63, 64, 80]) {
    assert.ok(rows(cards[6], width).every(line => visibleWidth(line) <= width));
  }
  assert.deepEqual(rows(wrap(["git status --short", "git diff --check", "pwd"]), 40), [" cm ×3  git status --short", "        git diff --check", "        pwd"]);
  const safeGroup = wrap(["ssh -i SECRET_KEY web uptime", "export TOKEN=SECRET; ssh host hostname", "git diff --check", "pwd"]);
  assert.doesNotMatch(body(safeGroup), /SECRET|TOKEN/);
  assert.equal(clickRow(safeGroup, 1, 2).handled, true);
  assert.deepEqual(rows(safeGroup, 40), [" cm ×4  4 shell"]);
  const timedFile = wrap(["node --test tools/pi/tests/vim-transcript.test.mjs"], "phone-file", "error");
  assert.match(rows(timedFile, 48)[0], /node --test …\/vim-.*\.mjs +Failed/);
  const mask = "umask 077; uv run --offline --no-project -m py_compile /tmp/job/snapshot.py && uv run --offline --no-project /tmp/job/snapshot.py --check";
  for (const item of [shellCase(mask, "umask"), wrap([mask, "pwd"])]) {
    assert.match(rows(item, 80)[0], /uv run .*snapshot\.py --check/);
    assert.doesNotMatch(rows(item, 80)[0], /umask|--offline/);
    item.setExpanded(true, true);
    assert.match(body(item), /umask 077/);
  }
  for (const command of ["umask 077", "umask -S; git status", "umask 888; pwd", "umask 077 || pwd", "umask 077 >log; pwd"]) {
    assert.match(body(shellCase(command, command)), /^ shell +umask /);
  }
  const staged = "cd repo && git add -- tools/pi/COMPACT-TOOLS.md tools/pi/README.md tools/pi/extensions/compact-tools.ts";
  for (const item of [shellCase(staged, "stage"), wrap([staged, "git status -sb"])]) {
    for (const width of [32, 40, 64, 80, 140, 180]) {
      const line = rows(item, width)[0];
      assert.match(line, /… && git add --/);
      assert.doesNotMatch(line, /guarded|· [?]/);
      assert.ok(visibleWidth(line) <= width);
    }
    item.setExpanded(true, true);
    assert.ok(rows(item, 200).some(line => line.includes(staged)));
  }
  const dryPush = "cd repo && git push --dry-run origin main";
  for (const item of [shellCase(dryPush, "dry-push"), wrap([dryPush])]) {
    assert.match(rows(item, 28)[0], /git .*--dry-run/);
    assert.match(rows(item, 48)[0], /… && git push --dry-run/);
  }
  const inventory = "cd ansible && export MODE=test && ansible-playbook -i inventory/cloud.yml playbooks/monitoring/victoria-metrics.yml --syntax-check";
  const format = "terraform fmt -check -diff terraform/live/base/terraform.tfvars terraform/live/base/main.tf && git diff --check";
  for (const [command, match] of [[inventory, /ansible-playbook .*victoria-metrics\.yml --syntax-check/], [format, /terraform fmt -check -diff .*terraform\.tfvars/]]) {
    for (const item of [shellCase(command, command), wrap([command, "pwd", "ls"])]) {
      assert.match(rows(item, 80)[0], match);
      assert.match(rows(item, 48)[0], command === inventory ? /--syntax-check/ : /-check/);
    }
  }
  const rsync = "rsync --dry-run --ignore-existing -vi -e 'ssh -o BatchMode=yes -o ConnectTimeout=5 -T' /mnt/data/audit.pdf /mnt/data/summary.pdf operator@192.0.2.9:Downloads/";
  for (const item of [shellCase(rsync, "copy"), wrap([rsync + " && sha256sum /mnt/data/audit.pdf", "pwd"])]) {
    assert.match(rows(item, 80)[0], /rsync --dry-run .*audit\.pdf … .*192\.0\.2\.9:Downloads\//);
    assert.doesNotMatch(rows(item, 80)[0], /BatchMode|ConnectTimeout/);
    assert.match(rows(item, 48)[0], /--dry-run/);
    item.setExpanded(true, true);
    assert.match(body(item), /--ignore-existing -vi -e 'ssh -o BatchMode=yes/);
  }
  const machines = "ssh -o BatchMode=yes -o ConnectTimeout=5 -T -o UserKnownHostsFile=$(mktemp) operator@192.0.2.12 'hostname; qm list | awk \"NR>1 {print \\$1}\"; pct list | cut -c1-70'";
  const batch = wrap(Array(6).fill(machines));
  assert.match(rows(batch, 80)[0], /ssh operator@192\.0\.2\.12 › hostname ; qm list \| … ; pct list \| …/);
  assert.doesNotMatch(body(batch), /mktemp|SECRET|BatchMode/);
  const wrapper = "key=$(mktemp) && (trap 'rm -f \"$key\"' EXIT; timeout 7 ssh-add -L | awk '/SECRET/ {print}' > \"$key\"; test -s \"$key\" && ";
  const remote = "ssh -o BatchMode=yes -o ConnectTimeout=5 -T -i \"$key\" ops@192.0.2.12 'python3 -' <<'PY'\nprint('PRIVATE')\nPY\n";
  const pinned = "export MODE=test\n(d=$(mktemp -d) || exit 1; trap 'rm -f -- \"$d/file\"; rmdir -- \"$d\"' EXIT; printf '%s\\n' 'SECRET DATA' > \"$d/file\"; ";
  const trapText = pinned.replace("rmdir", 'echo "$(mktemp) && ("; rmdir');
  assert.match(body(wrap([trapText + "ssh web uptime)"])), /… \|\| exit 1; ssh web › uptime/);
  for (const command of [wrapper + remote + ")", pinned + remote + ")", "(" + remote + ")"]) {
    for (const item of [shellCase(command, command), wrap([command, "git status"])]) {
      assert.match(rows(item, 80)[0], /ssh ops@192\.0\.2\.12 › python3 - <<'PY'/);
      if (command.startsWith(pinned)) assert.match(rows(item, 80)[0], /… \|\| exit 1; ssh /);
      if (command.startsWith(wrapper)) assert.match(rows(item, 80)[0], /… && ssh /);
      assert.doesNotMatch(body(item), /mktemp|SECRET|PRIVATE|trap|BatchMode/);
      item.setExpanded(true, true);
      assert.match(body(item), /PRIVATE/);
    }
  }
  const ansible = wrapper + 'ANSIBLE_SSH_ARGS="-o BatchMode=yes -i $key" ansible-playbook -i cloud.yml playbooks/vpn-flow.yml --check --diff --limit lab)';
  assert.match(rows(wrap([wrapper + remote + ")", ansible, "git status"]), 80)[1], /ansible-playbook .*vpn-flow.yml --check --diff/);
  for (const command of ["ssh -o UserKnownHostsFile=$(unknown) web uptime", wrapper + "printf 'ssh host uptime')", wrapper + remote + "rm other)", "printf '%s' 'ssh host uptime'", "(ssh web uptime) || echo failed"]) {
    assert.doesNotMatch(body(wrap([command])), /ssh [^ ]+ ›/);
  }
  for (const command of ["(ssh web 'hostname; PASSWORD=HIDDEN git status')", "(ssh web 'python3 -c \"print(123456)\"')",
    wrapper + "ssh -i SECRET_KEY -B eth0 web hostname)", "ssh web 'hostname; export PASSWORD=HIDDEN; uptime'",
    "(ssh web 'sudo /usr/bin/awk \"HIDDEN\"')", "(ssh web 'node -p \"HIDDEN\"')",
    "(ssh -o 'RemoteCommand=echo HIDDEN' web)", wrapper + "ssh web 'bash -lc \"echo HIDDEN\"')"]) {
    for (const item of [shellCase(command, command), wrap([command])]) {
      assert.doesNotMatch(rows(item, 200)[0], /HIDDEN|123456|SECRET_KEY/);
      item.setExpanded(true, true);
      assert.match(body(item), /HIDDEN|123456|SECRET_KEY/);
    }
  }
  for (const flag of ["-G", "-N", "-O check", "-W web:22"]) {
    assert.doesNotMatch(body(wrap(["(ssh " + flag + " web uptime)"])), /›|uptime/);
  }
  const background = "ssh -i SECRET_KEY web uptime & wait";
  for (const item of [shellCase(background, "background"), wrap([background])]) {
    assert.match(rows(item, 120)[0], /ssh …$/);
    item.setExpanded(true, true);
    assert.match(body(item), /SECRET_KEY/);
  }
  assert.doesNotMatch(body(wrap(["cd dir && python3 -c 'HIDDEN' && diff <(sort file) other"])), /HIDDEN/);
  const inspect = "set -o pipefail; ssh -o BatchMode=yes -i SECRET_KEY web 'hostname; uptime' | { head -n 1; jq .; }";
  assert.match(rows(wrap([inspect]), 80)[0], /ssh web › hostname ; uptime \| …/);
  const sshRedirect = "cd dir && umask 077 && ssh -i SECRET_KEY web 'hostname' > out && diff -u <(sort out) expected";
  assert.match(rows(wrap([sshRedirect]), 80)[0], /… && ssh web › … && …/);
  const retry = wrapper.split("test -s")[0] + 'if ! test -s "$key"; then ssh-add -L | awk \'/HIDDEN/\' > "$key"; fi; ssh -i "$key" web uptime;)';
  assert.match(rows(wrap([retry]), 80)[0], /ssh web › uptime/);
  const compressed = "rsync -avz -e 'ssh -o BatchMode=yes' /var/lib/data/source/ ops@host:/mnt/data/destination/";
  for (const width of [72, 80]) assert.match(rows(wrap([compressed]), width)[0], /rsync -avz .*\/source\/ .*host:.*\/destination\//);
  for (const [command, flag] of [["ansible-playbook verylongpath/everything-in-production.yml -CD", "-CD"],
    ["terraform fmt -diff -recursive -list=false -check=true .", "-check=true"], ["tofu fmt -recursive -diff -check=false .", "-check=false"]]) {
    for (const item of [shellCase(command, command), wrap([command])]) assert.ok(rows(item, 48)[0].includes(flag));
  }
  const firstFile = wrap(["node tools/pi/tests/compact-tools.test.mjs", "node --check /tmp/other.mjs && node /tmp/other.mjs"]);
  assert.match(rows(firstFile, 80)[0], /node .*\/compact-tools.test\.mjs/);
  const testBeforeDiff = wrap(["node tools/pi/tests/compact-tools.test.mjs", "git diff --check"]);
  assert.match(rows(testBeforeDiff, 40)[0], /compact-tools\.test\.mjs/);
  assert.match(rows(testBeforeDiff, 80)[0], /compact-tools\.test\.mjs/);
  const failedSetup = wrap(["cd /tmp && mkdir a && for f in *; do echo ok; done", "git status"], "failed-setup", "error");
  assert.match(rows(failedSetup, 48)[0], /mkdir a && … .*Failed/);
  const failedVersion = wrap(['cd /tmp && export BIN=runner && "$BIN" --version && node --test tools/pi/tests/example.test.mjs', "git status"], "failed-version", "error");
  assert.match(rows(failedVersion, 80)[0], /"\$BIN" --version .*Failed/);
  const failedChecks = "cd src && ruff format files/relay.py tests/test_relay.py && ruff check files/relay.py tests/test_relay.py && uv run --offline --no-project -B -m unittest discover -s tests";
  const mixedResult = wrap([failedChecks, inventory], "mixed-result", "error");
  assert.match(rows(mixedResult, 80)[0], /ruff format … && … && uv run … .*Failed/);
  assert.match(rows(mixedResult)[1], /ansible-playbook/);
  mixedResult.setExpanded(true, true);
  assert.match(body(mixedResult), /ruff format[\s\S]*uv run[\s\S]*ansible-playbook/);
  const failedLast = tool("codemode", { code: "run()" }, "failed-last");
  finish(failedLast, "done", false, { calls: [child("bash", JSON.stringify({ command: "git push" }), "ok"), child("bash", JSON.stringify({ command: "terraform validate" }), "error")] });
  assert.equal(rows(failedLast, 80)[0], " codemode ×2  git push");
  assert.match(rows(failedLast, 80)[1], /^ +terraform validate +Failed {3}$/);
  const unknownCommand = wrap(["unknown-command", "git push"], "unknown-failure", "error");
  assert.match(rows(unknownCommand)[0], /unknown-command +Failed {3}$/);
  assert.match(rows(unknownCommand)[1], /git push$/);
  const prologue = "cd /tmp/project && export TEST_BIN=/long/test/path MODE='local test' && ";
  const script = "node tools/pi/tests/compact-tools.test.mjs";
  const wrapped = wrap([prologue + script, "git status", "git diff", "pwd"], "failed-preview", "error");
  for (const width of [80, 100]) {
    assert.match(rows(wrapped, width)[0], /^ codemode ×4 +… && node .*\/compact-tools.test.mjs .*Failed {3}$/);
    assert.doesNotMatch(rows(wrapped, width)[0], /export|TEST_BIN|cd |hidden output/);
  }
  assert.match(rows(wrapped, 48)[0], /node .*compact.*Failed/);
  wrapped.setExpanded(true, true);
  assert.ok(rows(wrapped, 160).some(line => line.includes(prologue + script)));
  assert.doesNotMatch(body(wrapped), /hidden output/);
  for (const command of ["curl -H <<'END' 'Authorization: Bearer DEMO' https://example.test\nbody\nEND",
    "<<'END' curl -H 'Authorization: Bearer DEMO' https://example.test\nbody\nEND",
    'cd /tmp && export TOKEN=/example/very/long/secret/path/to/DEMO_VALUE && echo "$TOKEN"']) {
    for (const item of [shellCase(command, command), wrap([command])]) {
      assert.doesNotMatch(body(item), /DEMO|Authorization|body/);
      assert.match(body(item), /curl https:\/\/example.test <<'END' · 1 line|echo "\$TOKEN"/);
      item.setExpanded(true, true);
      assert.match(body(item), /DEMO/);
    }
  }
  const cycle = prologue + "node --check /tmp/tmpdir/commands.mjs && node /tmp/tmpdir/commands.mjs";
  assert.match(rows(wrap([cycle, "pwd", "ls"], "check-file", "error"), 80)[0], /node --check …\/commands.mjs .*Failed/);
  for (const prefix of [prologue, "export TEST=1; ", "env TEST=1 ", "set -o pipefail; FOO=bar; export TEST=1 && "]) {
    const call = shellCase(prefix + "CACHE=1 " + script, prefix);
    assert.match(body(call), prefix.endsWith("&& ") ? /^ shell +… && node .*compact-tools.test.mjs/ : /^ shell +node .*compact-tools.test.mjs/);
    assert.doesNotMatch(body(call), /TEST|CACHE/);
  }
  for (const command of ["cd /tmp", "export MODE=test", "export -p && pwd", "env -i foo=bar node index.js", "export MODE=test || echo failed", "export MODE=test >log && pwd", "cd /tmp && pwd || exit 1"]) {
    assert.ok(body(shellCase(command, command)).slice(14).startsWith(command.split(" ")[0] + " "), command);
  }
  const searchFile = "cd /very/long/working/directory && rg -n 'rendererState|groupCalls' tools/pi/patches/vim-transcript.patch | tail -20; pwd";
  const findFile = wrap([searchFile, "pwd"]);
  assert.match(rows(findFile, 80)[0], /… && rg -n 'renderer.*…' …\/vim-transcript.patch/);
  assert.doesNotMatch(body(findFile), /guarded|cwd|&& pwd/);
  assert.doesNotMatch([...findFile.rendererState.trace.commands.values()][0].steps[0].brief, /\x1b/);
  const manyFiles = wrap([prologue + "node --test --test-concurrency=1 tools/pi/tests/vim-transcript.test.mjs tools/pi/tests/which-key.test.mjs", "ls", "pwd"]);
  assert.match(rows(manyFiles, 80)[0], /node --test …\/vim-transcript.test.mjs …/);
  const manyPatterns = wrap(["cd /tmp && rg -n -F -e 'rendererState' -e 'status' tools/pi/tests/compact-tools.test.mjs | head; pwd", "ls", "pwd"]);
  assert.match(rows(manyPatterns, 80)[0], /… && rg -n -F -e 'rendererS…' … …\/compact-tools.test.mjs/);
  assert.match(body(shellCase("cd /tmp && git diff --stat HEAD main -- tools/pi; pwd", "mixed-dir")), /… && git diff --stat HEAD main -- tools\/pi ; pwd/);
  for (const flag of ["-i", "-v"]) {
    const search = shellCase(`rg abcdefghijklmnop ${flag} path/to/file.js`, flag);
    assert.ok(rows(search, 36)[0].includes(` ${flag} …/file.js`));
  }
  const redirect = shellCase("rg abcdefghijklmnop path/to/file.js > out.log", "redirect");
  assert.doesNotMatch(rows(redirect, 44)[0], /… out.log/);
  assert.match(body(redirect), /path\/to\/file.js > out.log/);
  const complex = wrap(['git status -sb && git log -3 --oneline && printf "%s" "$(date)"']);
  assert.match(body(complex), /^ codemode +git status -sb && …$/);
  assert.equal(complex.rendererState.foldConsecutive, false);
  const mixedSetup = wrap(['cd /tmp && echo "$(date)"', 'cd /project && git status --short; pwd']);
  assert.equal(rows(mixedSetup)[0], " codemode ×2  … && echo …");
  assert.equal(body(wrap(["cd '/tmp/demo dir' && runner --key SECRET"])), " codemode     … && runner …");
  assert.equal(body(wrap(["cd repo; runner --key SECRET"])), " codemode     … ; runner …");
  assert.equal(body(wrap(["cd repo && ./runner --key SECRET"])), " codemode     … && ./runner …");
  for (const tail of [";", ">out", "| other"]) assert.equal(body(wrap(["cd repo && runner" + tail])), " codemode     … && runner …");
  assert.doesNotMatch(body(wrap(["cd repo && export KEY=SECRET && runner"])), /SECRET/);
  assert.doesNotMatch(body(wrap(['cd "$(pwd)" && runner SECRET'])), /runner|SECRET/);
  assert.match(rows(mixedSetup)[1], /… && git status --short/);
  assert.doesNotMatch(body(wrap(["echo 'git status && foo' \"$(date)\""])), /status && …/);
  const setupShell = shellCase("set -euo pipefail\ncd tools/pi\ngit status --short", "shell-setup");
  assert.match(body(setupShell), /^ shell +git status --short · cwd tools\/pi$/);
  assert.doesNotMatch(body(setupShell), /set -|cd tools/);
  setupShell.setExpanded(true);
  assert.match(body(setupShell), /set -euo pipefail[\s\S]*cd tools\/pi[\s\S]*git status --short/);

  const longDir = "/var/folders/" + "directory/".repeat(22) + "pi-smoke";
  const envShell = shellCase('PI_TEST_ROOT="' + longDir + '" uv run - < "' + longDir + '/smoke.py"', "shell-env");
  assert.match(body(envShell), /uv run - < "…\/.*smoke\.py" · env/);
  assert.doesNotMatch(body(envShell), /PI_TEST_ROOT|directory\/directory\/directory/);
  const guarded = shellCase('dir="' + longDir + '"; test -f "$dir/smoke.py" && rm -r -- "$dir" && test ! -e "$dir"', "shell-guarded");
  assert.match(body(guarded), /rm -r -- "…\/.*pi-smoke"/);
  assert.match(body(guarded), /^ shell +… && rm /);
  assert.doesNotMatch(body(guarded), /test -f|dir=/);
  const fallback = shellCase("test -f target && mv target saved || echo missing", "shell-boolean-fallback");
  assert.match(body(fallback), /test -f target && mv target saved · \+1 step$/);
  assert.doesNotMatch(body(fallback), /guarded/);
  const conditionalCwd = shellCase("test -d subdir && cd subdir; pwd", "shell-conditional-cwd");
  assert.match(body(conditionalCwd), /test -d subdir && cd subdir · \+1/);
  assert.doesNotMatch(body(conditionalCwd), /guarded|cwd subdir/);
  assert.match(body(shellCase("set -- arg; printf '%s' \"$1\"", "shell-set-args")), /shell +set -- arg ; printf/);

  const badgeChain = shellCase("cd src; git status --short && git diff --stat", "badge-chain");
  assert.deepEqual(rows(badgeChain, 60), [" sh     git status --short && git diff --stat · cwd src"]);
  const longChain = shellCase("git status --short && git worktree list && git branch && git tag && git diff && git log && git show", "long-chain");
  assert.deepEqual(rows(longChain, 72), [" shell        git status --short · +6 steps"]);
  longChain.setExpanded(true);
  assert.match(body(longChain), /git\s+show/);
  const chain = shellCase("git status; git diff; git log; git branch", "shell-chain");
  assert.match(body(chain), /git status ; git diff · \+2 steps$/);
  assert.doesNotMatch(body(chain), /git log|git branch|[✓✗]/);
  finish(chain, "done", false, undefined, 10_000);
  assert.match(body(chain), /git diff · \+2 steps +10\.0 s {3}$/);
  const pipeline = shellCase("rg -n needle src |\n head -n 5", "shell-pipe");
  assert.match(body(pipeline), /rg -n needle src \| head -n 5/);
  assert.doesNotMatch(body(pipeline), /match lines/);
  assert.match(body(shellCase("first |& second; third", "shell-stderr-pipe")), /first \|& second · \+1/);
  assert.match(body(shellCase("first || second", "shell-or")), /first \|\| second/);
  assert.match(body(shellCase("printf '%s' 'x && y | z ; q' | head", "shell-quoted")), /'x && y \| z ; q' \| head/);
  assert.match(body(shellCase("show \\#not-comment | head # comment", "shell-comment")), /show \\#not-comment \| head/);

  const viaStdin = (check, source) => "node --input-type=module " + (check ? "--check " : "") + "- <<'JS'\n" + source + "\nJS";
  const sources = ["const privateName = 1;\nvoid privateName;", "console.log(42);"];
  const checked = viaStdin(true, sources[0]);
  const run = viaStdin(false, sources[0]);
  const twice = wrap([checked, run]);
  for (const width of [80, 100, 160]) {
    const header = rows(twice, width).join("\n");
    assert.match(header, /node --input-type=module --check - <<'JS' · 2 lines\n +node --input-type=module - <<'JS' · 2 lines/);
    assert.doesNotMatch(header, /heredoc|privateName|&&|\+1 call/);
  }
  assert.match(body(shellCase(run, "stdin")), /node --input-type=module - <<'JS' · 2 lines$/);
  assert.match(rows(wrap([checked, run], "failed-check", "error"), 200)[0], /--check - <<'JS' · 2 lines +Failed {3}$/);
  assert.match(rows(wrap([viaStdin(true, "void 1;"), viaStdin(false, "void 2;")]), 200).join("\n"), /--check - <<'JS' · 1 line\n +node .*<<'JS' · 1 line/);
  assert.match(rows(wrap([checked, viaStdin(false, sources[1])]), 200).join("\n"), /--check - <<'JS' · 2 lines\n +node .*<<'JS' · 1 line/);
  const checkOnly = checked.replace("--check -", "--check  -");
  assert.equal(rows(wrap([checkOnly, checkOnly]), 200).join("\n").split("<<'JS'").length, 3);
  const control = run.replace("void", "\x1b[0mvoid");
  assert.equal(rows(wrap([checked, control]), 200).join("\n").split("<<'JS'").length, 3);
  twice.setExpanded(true, true);
  assert.match(body(twice), /--check - <<'JS'[\s\S]*privateName[\s\S]*node --input-type=module - <<'JS'[\s\S]*privateName/);
  assert.doesNotMatch(body(twice), /hidden output/);
  const hdoc = shellCase("uv run - <<'PY' | head\nprint('do not render fake | head')\nPY\nprintf 'after'\n", "shell-heredoc");
  assert.match(body(hdoc), /uv run - <<'PY' \| head · 1 line · \+1 step$/);
  assert.ok(hdoc.render(100).join("\n").includes(themes.theme.style(" · +1 step", darkMetadata)));
  assert.doesNotMatch(body(hdoc), /do not render|heredoc|after/);
  hdoc.setExpanded(true);
  assert.match(body(hdoc), /<<'PY' \| head[\s\S]*print\('do not render fake \| head'\)[\s\S]*\bPY\b[\s\S]*printf 'after'/);
  assert.match(body(shellCase("node <<-'JS'\n\tA\n\tJS\ntrue", "shell-tab-heredoc")), /node <<-'JS' ; true · 1 line/);
  assert.match(body(shellCase("<<'EOF'\nstdin only\nEOF\nprintf done", "shell-heredoc-only")), /shell +<<'EOF'.*\+3 lines/);
  const fdContinuation = shellCase("printf '%s\\n' OK 2\\\n>/dev/null; printf after", "shell-fd-continuation");
  assert.match(body(fdContinuation), /2\\.*\+1 line$/);
  assert.doesNotMatch(body(fdContinuation), /2 >|printf after/);
  const nestedQuotes = shellCase('printf %s "${v:-"a|b"}" && printf done', "shell-nested-quoting");
  assert.match(body(nestedQuotes), /"a\|b"}" && printf done/);
  assert.doesNotMatch(body(nestedQuotes), /a \| b|\+1/);
  assert.match(body(shellCase("echo first | tee >(cat)", "shell-procsub")), /shell +echo first \| tee >\(cat\)/);
  assert.doesNotMatch(body(shellCase("set -e; echo ${value:-p|q}", "shell-complex-expansion")), /· setup/);
  assert.doesNotMatch(body(shellCase("set -e\nif true; then printf '%s' x; fi", "shell-unsupported")), /shell +printf|· setup/);

  const nix = shellCase("/nix/store/" + "hash-package/".repeat(7) + "bin/pi --version", "shell-nix-path");
  assert.match(body(nix), /shell +…\/.*bin\/pi --version/);
  assert.doesNotMatch(body(nix), /nix\/store|hash-package\/hash-package/);
  const relative = shellCase("cat ./" + "directory/".repeat(20) + "out.txt", "shell-relative-path");
  assert.match(body(relative), /cat …\/.*out\.txt/);
  for (const component of [envShell, guarded, chain, pipeline, hdoc, nix]) {
    for (const width of [1, 2, 8, 19, 32, 50, 70, 100]) {
      assert.ok(component.render(width).every(row => visibleWidth(row) <= width));
    }
  }

  const fullTrace = tool("codemode", { code: "await launch();" }, "full-trace");
  await emit("tool_execution_start", { toolName: "codemode", toolCallId: "full-trace" });
  fullTrace.markExecutionStarted();
  const prefix = 'TOKEN="' + "x".repeat(220) + '" ';
  const truncated = JSON.stringify({ command: prefix + "first" }).slice(0, 197) + "...";
  const fullOne = { command: prefix + "printf alpha | head" };
  const fullTwo = { command: prefix + "printf beta && wc" };
  const childResult = (id, status) => ({ name: "bash", id, args: truncated, status });
  const precedingRead = { ...nestedRead, id: "full-trace/1", args: JSON.stringify({ path: "deep/".repeat(20) + "file.ts" }) };
  const modelRow = { ...nestedRead, name: "models.classify", id: "full-trace/models.classify/1", args: "test/fixture" };
  fullTrace.updateResult({ content: [], details: { calls: [modelRow, precedingRead, childResult("full-trace/?", "running"), childResult("full-trace/?", "running")] } }, true);
  for (const [n, args] of [[3, fullTwo], [2, fullOne]]) {
    await emit("tool_execution_start", { toolName: "bash", parentToolCallId: "full-trace", toolCallId: "full-trace/" + n, args });
  }
  now += 720;
  for (const tick of timers.values()) tick();
  assert.match(body(fullTrace), /printf alpha \| head · env[\s\S]*printf beta && wc · env/);
  assert.doesNotMatch(body(fullTrace), /TOKEN|xxxxx/);
  for (const width of [1, 2, 8, 55, 100]) {
    assert.ok(fullTrace.render(width).every(row => visibleWidth(row) <= width),
      `live Codemode trace fits the screen at ${width} columns`);
  }
  assert.ok(!rows(fullTrace, 55).some(row => /read ….*file\.ts$/.test(row)));
  finish(fullTrace, "done", false, { calls: [modelRow, precedingRead, childResult("full-trace/2", "ok"), childResult("full-trace/3", "error")] }, 1900);
  assert.match(rows(fullTrace)[3], /printf beta && wc .*Failed {3}$/);
  assert.equal(rows(fullTrace).length, 4);
  fullTrace.setExpanded(true);
  assert.match(body(fullTrace), /TOKEN="x{70,}[\s\S]*printf alpha \| head[\s\S]*printf beta && wc/);

  sessionEntries = [{ type: "message", message: { role: "toolResult", toolName: "codemode", toolCallId: "restored",
    nestedCalls: { calls: [{ id: "restored/1", name: "bash", arguments: fullTwo }] } } }];
  await emit("session_start");
  await emit("agent_start");
  const restored = tool("codemode", { code: "await launch();" }, "restored");
  finish(restored, "done", false, { calls: [childResult("restored/?", "cancelled")] }, 36);
  assert.match(body(restored), /^ codemode +printf beta && wc · env +Cancelled {3}$/);
  restored.setExpanded(true);
  assert.match(body(restored), /TOKEN="x{18,}[\s\S]*printf beta && wc/);
  sessionEntries = [];

  const recoveredArgs = { command: "cd /tmp && export ROOT=" + "a".repeat(240) + " && " + script };
  sessionEntries = [{ type: "message", message: { role: "toolResult", toolName: "codemode", toolCallId: "replay",
    nestedCalls: { calls: [{ id: "replay/1", name: "bash", arguments: recoveredArgs }] } } }];
  await emit("session_start");
  await emit("agent_start");
  const replay = tool("codemode", { code: "await launch()" }, "replay");
  finish(replay, "done", false, { calls: [{ ...childResult("replay/1", "ok"), args: JSON.stringify(recoveredArgs).slice(0, 197) + "..." }] });
  assert.match(rows(replay, 80)[0], /codemode +… && node .*compact-tools.test.mjs/);
  const cut = tool("codemode", { code: "await launch()" }, "cut");
  finish(cut, "done", false, { calls: [checked, run].map((command, i) => ({ ...childResult("cut/" + (i + 1), "ok"),
    args: JSON.stringify({ command: command.replace("privateName", "x".repeat(220)) }).slice(0, 197) + "..." })) });
  assert.match(rows(cut, 200).join("\n"), /--check - <<'JS' …\n +node .*<<'JS' …/);
  assert.doesNotMatch(body(cut), /xxx|heredoc|\d+ lines/);
  cut.setExpanded(true, true);
  assert.match(body(cut), /xxx.*\.\.\./s);
  sessionEntries = [];
  for (const item of [wrapped, findFile, twice, replay, cut, complex]) {
    item.setExpanded(false);
    for (const width of [1, 8, 24, 40, 48, 80, 100, 160]) assert.ok(rows(item, width).every(line => visibleWidth(line) <= width));
  }

  const thrown = tool("codemode", { code: 'text(12); throw Error("bad input");' });
  thrown.updateResult({ content: [{ type: "text", text: "Script failed\nWall time 0.1 seconds\nOutput:\n" },
    { type: "text", text: "12\n\nScript error:\nError: bad input\nmore details" }], isError: true, details: { calls: [nestedFailure] } });
  assert.match(rows(thrown)[0], /^ codemode +Error: bad input +Failed {3}$/);
  assert.match(rows(thrown)[1], /search · codex .*Failed/);
  thrown.setExpanded(true);
  assert.match(body(thrown), /Search failed[\s\S]*12[\s\S]*more details/);

  const patchCommand = "cd /tmp/project && git diff --no-index --no-prefix -- base/" + "dir/".repeat(40) + "file b/file";
  const patchOutput = "diff --git base/file b/file\n--- base/file\n+++ b/file\n\nCommand exited with code 1";
  const shellOutcome = { kind: "exit", exitCode: 1 };
  const comparison = tool("bash", { command: patchCommand });
  finish(comparison, patchOutput, true, { shellOutcome });
  assert.match(body(comparison), /Differences/);
  assert.doesNotMatch(body(comparison), /Failed/);
  comparison.setExpanded(true);
  assert.match(body(comparison), /exit 1[\s\S]*diff --git[\s\S]*exited with code 1/);
  const patchArgs = { command: patchCommand };
  const patchCall = { ...childResult("patch/1", "error"), args: JSON.stringify(patchArgs).slice(0, 197) + "...", shellOutcome, error: patchOutput };
  sessionEntries = [{ type: "message", message: { role: "toolResult", toolName: "codemode", toolCallId: "patch",
    nestedCalls: { calls: [{ id: "patch/1", name: "bash", arguments: patchArgs }] } } }];
  await emit("session_start");
  await emit("agent_start");
  const patchTrace = tool("codemode", { code: "await compare();" }, "patch");
  finish(patchTrace, "done", false, { calls: [patchCall] });
  assert.match(body(patchTrace), /^ codemode +… && git diff --no-index/);
  assert.doesNotMatch(body(patchTrace), /failed/);
  patchTrace.setExpanded(true, true);
  assert.match(body(patchTrace), /cd \/tmp\/project && git diff/);
  assert.doesNotMatch(body(patchTrace), /diff --git|exited with code|await compare/);
  patchTrace.setExpanded(true);
  assert.match(body(patchTrace), /cd[\s\S]*≠ exit 1[\s\S]*diff --git/);
  assert.equal(patchCall.status, "error");
  assert.equal(patchCall.shellOutcome.exitCode, 1);
  sessionEntries = [];
  for (const [command, error, outcome] of [
    [patchCommand + "; false", patchOutput, shellOutcome], ["false", patchOutput, shellOutcome],
    ["git diff --no-index --line-prefix='diff --git ' --name-only a b", "diff --git b\n", shellOutcome],
    [patchCommand, "fatal: inaccessible path", shellOutcome], [patchCommand, patchOutput, { kind: "timeout", exitCode: 1 }],
    [patchCommand, patchOutput, { kind: "exit", exitCode: 2 }], [patchCommand, patchOutput, undefined],
  ]) {
    const failed = tool("codemode", { code: "await run();" }, "bad");
    finish(failed, "done", false, { calls: [{ ...patchCall, id: "bad/1", args: JSON.stringify({ command }), error, shellOutcome: outcome }] });
    assert.match(body(failed), /^ codemode +(?:(?:… && )?git diff|false)/);
    assert.ok(body(failed).trimEnd().endsWith(outcome?.kind === "timeout" ? "Timed out" : "Failed"));
  }

  const fallbackCommand = "set -e\nif true; then printf '%s' x; fi";
  const fallbackTrace = tool("codemode", { code: "await launch();" }, "fallback-trace");
  finish(fallbackTrace, "界".repeat(60), true, { calls: [{ ...childResult("fallback-trace/1", "error"),
    args: JSON.stringify({ command: fallbackCommand }) }] }, 12_000);
  assert.match(rows(fallbackTrace)[0], /12\.0 s {3}$/, "the parent timer stays at the right edge");
  assert.equal(rows(fallbackTrace).length, 2);
  assert.match(rows(fallbackTrace)[0], /界+… +Failed · 12\.0 s/);
  fallbackTrace.setExpanded(true);
  assert.equal(body(fallbackTrace).match(/界/g).length, 60);
  assert.match(body(fallbackTrace), /if true; then printf '%s' x; fi/);
  assert.doesNotMatch(body(fallbackTrace), /\+1 line/);

  const missingArgs = tool("codemode", { code: "await launch();" }, "missing-args");
  const fragment = '{"command":"set -e\\nprintf second\\nprintf \\' + "u0...";
  const failedShell = { ...childResult("missing-args/1", "error"), args: fragment };
  missingArgs.markExecutionStarted();
  missingArgs.updateResult({ content: [], details: { calls: [failedShell] } }, true);
  assert.match(body(missingArgs), /^ codemode +1 shell +1 failed {3}$/);
  finish(missingArgs, "done", false, { calls: [failedShell] }, 36);
  assert.match(body(missingArgs), /^ codemode +shell … +Failed {3}$/);
  assert.doesNotMatch(body(missingArgs), /printf second/);
  missingArgs.setExpanded(true);
  assert.match(body(missingArgs), /set -e[\s\S]*printf second[\s\S]*printf \.\.\./);

  const docker = tool("bash", { command: "docker compose up -d" }, "docker-live");
  docker.markExecutionStarted();
  docker.updateResult({ content: [{ type: "text", text: "Creating container" }] }, true);
  assert.doesNotMatch(body(docker), /Creating container/);
  now += 600;
  for (const tick of timers.values()) tick();
  assert.match(body(docker), /docker compose up -d[\s\S]*Creating container/);
  docker.updateResult({ content: [{ type: "text", text: "Creating container\nStarting container" }] }, true);
  assert.match(body(docker), /Starting container/);
  finish(docker, "Container started", false, undefined, 850);
  assert.doesNotMatch(body(docker), /Creating container|Starting container|Container started/);

  const ssh = tool("bash", {
    command: "ssh -o BatchMode=yes -o ConnectTimeout=5 -T lab.example uptime",
  }, "ssh-tail");
  ssh.setArgsComplete();
  ssh.markExecutionStarted();
  assert.match(body(ssh), /^ shell +ssh lab\.example › uptime$/);
  const sshOutput = Array.from({ length: 12 }, (_, i) => `\x1b[32mremote line ${i + 1}\x1b[0m`).join("\n");
  const sshTail = [...Array.from({ length: 9 }, (_, i) => `remote line ${i + 4}`), "… 3 earlier lines"];
  ssh.updateResult({ content: [{ type: "text", text: sshOutput }] }, true);
  assert.equal(rows(ssh).length, 1);
  now += 250;
  for (const tick of timers.values()) tick();
  assert.deepEqual(rows(ssh).slice(1).map(row => row.trim()), sshTail);
  assert.doesNotMatch(ssh.render(100).join(""), /\x1b\[32m/);
  finish(ssh, sshOutput, false, undefined, 850);
  assert.equal(rows(ssh).length, 1);
  ssh.setExpanded(true);
  assert.match(body(ssh), /lab\.example uptime/);
  assert.match(ssh.render(100).join(""), /\x1b\[32mremote line 1\x1b\[0m/);
  assert.doesNotMatch(body(ssh), /earlier lines/);
  ssh.setExpanded(false);
  assert.equal(rows(ssh).length, 1);

  const quick = tool("bash", { command: "ls" }, "quick-ls");
  quick.markExecutionStarted();
  now += 250;
  quick.updateResult({ content: [{ type: "text", text: "file.txt" }] }, true);
  assert.match(body(quick), /file\.txt/, "the first data at 250 ms is visible immediately");
  finish(quick, "file.txt", false, undefined, 250);
  assert.match(body(quick), /ls$/);
  assert.doesNotMatch(body(quick), /file\.txt/);
  for (const duration of [9_999, 10_000]) {
    const measured = tool("read", { path: "src/app.ts" }, `read-${duration}`);
    finish(measured, "file contents", false, undefined, duration);
    for (const expanded of [false, true]) {
      measured.setExpanded(expanded);
      assert.equal(body(measured).includes("10.0 s"), duration >= 10_000);
    }
  }
  const shellGrep = tool("bash", { command: "rg -n 'needle' src", timeout: 20 }, "shell-rg");
  finish(shellGrep, "a.ts:1: needle\nb.ts:3: needle", false, undefined, 10_000);
  const shellFind = tool("bash", { command: "find src -name '*.ts'" }, "shell-find");
  finish(shellFind, "src/a.ts\nsrc/b.ts", false, undefined, 32);
  const piped = tool("bash", { command: "rg -n needle src | head" }, "shell-piped");
  finish(piped, "a.ts:1: needle", false, undefined, 25);
  await Promise.resolve();
  assert.match(body(shellGrep), /rg -n 'needle' src · src · 2 match lines +10\.0 s {3}$/);
  assert.ok(shellGrep.render(100).join("").includes(themes.theme.style(" · 2 match lines", darkMetadata)));
  assert.match(body(shellFind), /src · 2 paths$/);
  assert.ok(shellGrep.render(100).join("").includes(themes.theme.style("10.0 s", darkMetadata)));
  const pending = tool("bash", { command: "job", timeout: 60 }, "pending-timeout");
  assert.doesNotMatch(body(pending), /timeout|limit|60 s/);
  pending.markExecutionStarted();
  now += 9_999;
  for (const tick of timers.values()) tick();
  assert.match(body(pending), /job$/);
  pending.setExpanded(true);
  assert.match(body(pending), /job \(timeout 60 s\)/);
  pending.setExpanded(false);
  now++;
  for (const tick of timers.values()) tick();
  assert.match(body(pending), /job +10\.0 \/ 60 s {3}$/);
  finish(pending, "done", false, undefined, 12_000);
  assert.match(body(pending), /job +12\.0 s {3}$/);
  for (const [command, ms, limit, expected] of [
    ["job", 11_999, 15, "12.0 s"], ["job", 12_000, 15, "12.0 / 15 s"],
    ["job", 10, 60, ""], ["job", 4_000, 5, "limit 5 s"],
    ["kubectl get pods", 12_000, 15, "12.0 / 15 s"], ["kubectl get pods", 12_000, 60, "12.0 s"],
  ]) {
    const call = tool("bash", { command, timeout: limit });
    finish(call, "done", false, undefined, ms);
    const title = "shell " + command;
    assert.equal(rows(call)[0].trim().replace(/ +/g, " "), [title, expected].filter(Boolean).join(" "));
    call.setExpanded(true);
    assert.ok(body(call).includes("(timeout " + limit + " s)"));
  }
  const failure = tool("bash", { command: "job", timeout: 5 });
  for (const suffix of ["", ". The shell exited with code 0 after 1 seconds, but background processes it started kept writing output until the timeout."]) {
    finish(failure, "partial output\n\nCommand timed out after 5 seconds" + suffix, true, undefined, 5_010);
    assert.match(body(failure), /job +Timed out · limit 5 s {3}$/);
    assert.match(rows(failure, 38)[0], /Timed out · limit 5 s {3}$/);
    assert.ok(failure.render(38)[1].includes(themes.theme.style("Timed out", failedStyle)));
  }
  finish(failure, "Command timed out after 5 seconds\n\nCommand exited with code 1", true, undefined, 100);
  assert.match(body(failure), /job +Failed {3}$/);
  assert.doesNotMatch(body(piped), /match lines|paths|timeout/);
  {
    const call = tool("bash", {}, "bash-stream");
    call.updateArgs({ command: "x".repeat(120) + "TAIL" });
    assert.match(body(call), /\.\.\.$/);
    assert.ok(body(call).indexOf("...") + 3 <= 70);
    assert.doesNotMatch(body(call), /TAIL/);
    call.setArgsComplete();
    call.markExecutionStarted();
    assert.match(body(call), /\.\.\.$/);
    now += 9_999;
    for (const tick of timers.values()) tick();
    assert.match(body(call), /\.\.\.$/);
    now++;
    for (const tick of timers.values()) tick();
    assert.match(body(call), /\.\.\. +10\.0 s {3}$/);
    finish(call, "done", false, undefined, 10_250);
    assert.match(body(call), /\.\.\. +10\.3 s {3}$/);
  }
  const runningCode = tool("codemode", { code: "await task();" }, "codemode-timing");
  runningCode.markExecutionStarted();
  now += 9_999;
  for (const tick of timers.values()) tick();
  assert.match(body(runningCode), /^ codemode +Running {3}$/);
  now++;
  for (const tick of timers.values()) tick();
  assert.match(body(runningCode), /^ codemode +Running · 10\.0 s {3}$/);
  finish(runningCode, "done", false, { calls: [] }, 10_250);
  assert.match(body(runningCode), /^ codemode +No tool calls +10\.3 s {3}$/);
  const long = tool("bash", { command: `printf '%s' '${"very long command ".repeat(8)}TAIL'`, timeout: 30 }, "shell-long");
  long.markExecutionStarted();
  const runningHeader = long.render(100).join("\n");
  assert.ok(new Set(runningHeader.match(/\x1b\[38;2;[\d;]+m/g)).size > 4, "long command has a fine-grained foreground gradient");
  assert.doesNotMatch(runningHeader, /\x1b\[48;/);
  finish(long, "done", false, undefined, 10_340);
  const header = rows(long, 100)[0];
  assert.match(header, /\.\.\. +10\.3 s {3}$/);
  assert.equal(visibleWidth(header), 100);
  assert.ok(visibleWidth(header.slice(0, header.indexOf("..."))) + 3 <= 70);
  long.setExpanded(true);
  for (const width of [40, 100]) {
    const expanded = rows(long, width).map(row => row.trimEnd());
    const text = expanded.join("\n");
    assert.equal(text.match(/printf/g)?.length, 1, "the wrapped command is not repeated");
    assert.equal(text.match(/very\s+long/g)?.length, 8, "the full command remains visible");
    assert.match(text, /TAIL'[ \n]+\(timeout 30 s\)[ \n]+10\.3 s[ \n]+done$/);
  }
  const timed = tool("bash", { command: "echo 12345678901234567890", timeout: 30 }, "timed-expanded");
  finish(timed, "done", false, undefined, 10_340);
  timed.setExpanded(true);
  assert.match(rows(timed, 80)[0], /echo \d+ \(timeout 30 s\) +10\.3 s {3}$/);
  const narrowTimed = rows(timed, 45).map(row => row.trim()).filter(Boolean);
  assert.equal(narrowTimed.length, 3);
  assert.equal(narrowTimed[0], "echo 12345678901234567890 (timeout 30 s)");
  assert.equal(narrowTimed[1], "10.3 s");
  assert.equal(narrowTimed[2], "done");
  const unsafe = tool("bash", { command: "echo \x1b[31mred\x1b[0m\x07" });
  finish(unsafe, "output\x1b[2J\x07");
  unsafe.setExpanded(true);
  assert.doesNotMatch(unsafe.render(100).join(""), /\x07|\x1b\[2J/);
  const image = tool("read", { path: "picture.png" });
  image.updateResult({ content: [{ type: "image", mimeType: "image/png", data: "" }], isError: false }, false);
  image.setExpanded(true);
  assert.match(body(image), /image: image\/png/);

  const redColumns = line => {
    let red;
    return line.split(/(\x1b\[[\d;]*m)/).flatMap(part => {
      if (!part.startsWith("\x1b")) return Array(visibleWidth(part)).fill(red);
      const fg = /^\x1b\[38;2;(\d+);/.exec(part);
      if (fg) red = Number(fg[1]);
      else if (/^\x1b\[(?:0|39)?m$/.test(part)) red = undefined;
      return [];
    });
  };
  const codemodePulseRanges = {};
  for (const appearance of ["light", "dark"]) {
    themes.initTheme(appearance, false);
    const pulse = tool("codemode", { code: 'text("pulse contrast");' }, `pulse-${appearance}`);
    pulse.markExecutionStarted();
    const marker = themes.theme.style("Running", metadataStyle(themes.theme));
    const wave = redColumns(pulseFrame(pulse).replace(marker, "").trim()).filter(value => value !== undefined);
    const amplitude = wave[0] - wave.at(-1);
    assert.ok(appearance === "light" ? amplitude < 0 : amplitude > 0);
    for (const [name, args] of [["bash", { command: "pause 10" }], ["read", { path: "foo" }], ["edit", { path: "foo" }]]) {
      const card = tool(name, args, name + appearance);
      card.markExecutionStarted();
      const cells = redColumns(pulseFrame(card)).slice(-8);
      assert.equal(cells[0] - cells[3], amplitude, name + " and Codemode use the same sweep at equal widths");
      finish(card, "");
    }
    codemodePulseRanges[appearance] = pulseRange(pulseFrame(pulse), marker);
    finish(pulse, "");

    const id = `wide-pulse-${appearance}`;
    const command = `printf '%s' '${"abcdefgh界".repeat(55)}'`;
    const wide = tool("codemode", { code: `await tools.bash({ command: ${JSON.stringify(command)} });` }, id);
    await emit("tool_execution_start", { toolName: "codemode", toolCallId: id });
    await emit("tool_execution_start", { toolName: "bash", toolCallId: `${id}/1`, parentToolCallId: id, args: { command } });
    const child = { name: "bash", id: `${id}/1`, args: JSON.stringify({ command }).slice(0, 197) + "...", status: "running" };
    const started = now;
    wide.markExecutionStarted();
    wide.updateResult({ content: [], details: { calls: [child] } }, true);
    const width = 160;
    const at = elapsed => {
      now = started + elapsed;
      for (const tick of timers.values()) tick();
      return wide.render(width);
    };
    assert.ok(at(720).every(line => visibleWidth(line) <= width), "collapsed animation fits the screen");
    wide.setExpanded(true);
    const first = at(1600);
    const next = at(1640);
    const firstCall = first.findIndex(line => plain(line).startsWith("  printf"));
    const script = first.findIndex(line => plain(line).trim() === "Script");
    assert.ok(firstCall >= 0 && script - firstCall > 3, "the long child command wraps across several rows");
    assert.equal(boldText(first[firstCall]), "printf");
    const crest = line => {
      const separatorColumn = plain(line).indexOf(" · ");
      const colors = redColumns(line.split("…")[0].trimEnd()).map((value, column) => separatorColumn >= 0 && column === separatorColumn + 1 ? undefined : value).slice(2);
      const animated = colors.filter(value => value !== undefined);
      const low = Math.min(...animated), high = Math.max(...animated);
      assert.ok(high > low, "the row has a visible gradient");
      const bright = colors.flatMap((red, column) => (appearance === "dark" ? red >= (low + high) / 2 : red <= (low + high) / 2) ? [column] : []);
      return { center: (bright[0] + bright.at(-1)) / 2, width: bright.length };
    };
    const a = crest(first[firstCall]), b = crest(next[firstCall]);
    assert.ok(Math.abs(a.center - crest(first[firstCall + 1]).center) <= 2, "the crest is aligned on wrapped rows");
    assert.ok(a.width >= 32 && a.width <= 60, "the wide view has a broad but distinct crest");
    assert.ok(b.center > a.center && b.center - a.center <= 4, "the crest advances a few columns per 40 ms frame");
    assert.equal(timers.size, 1, "the expanded view uses the shared clock");
    assert.deepEqual(next.map(plain), first.map(plain), "animation does not reflow the command");
    assert.deepEqual(next.slice(script), first.slice(script), "syntax highlighting and the script background stay still");
    assert.ok(next.every(line => visibleWidth(line) <= width));
    for (const resized of [24, 80, 240]) {
      assert.ok(wide.render(resized).every(line => visibleWidth(line) <= resized), "live wrapping fits after resize");
    }
    wide.setExpanded(false);
    assert.ok(at(1680).every(line => visibleWidth(line) <= width), "collapsing a running script keeps the status on screen");
    assert.equal(timers.size, 1, "collapsing keeps the same clock");
    wide.setExpanded(true);
    finish(wide, "done", false, { calls: [{ ...child, status: "ok" }] });
    const settled = at(1890);
    assert.deepEqual(at(1930), settled, "the expanded animation stops after completion");

    const failedStyle = failureStyle(themes.theme);
    const contrast = appearance === "dark" ? rgbColor(255, 255, 255) : rgbColor(0, 0, 0);
    const revealed = word => themes.theme.style(word, { fg: mixColors(themes.theme.colors.text, contrast, 0.32, "srgb") });
    const git = "git --no-pager status --short";
    for (const card of [shellCase(git, "flags"), wrap([git])]) {
      assert.doesNotMatch(body(card), /--no-pager/);
      for (const only of [true, false]) {
        card.setExpanded(true, only);
        now += 210;
        const command = card.render(80).find(line => plain(line).includes("--no-pager"));
        assert.ok(command.includes(revealed("--no-pager")), appearance + ": reveal the omitted flag");
        assert.ok(!command.includes(revealed("--short")));
        assert.ok(plain(command).includes(git));
      }
    }
    const narrowScript = tool("codemode", { code: "await run();" });
    finish(narrowScript, "Script error:\nError: oops", true, { calls: [cancelled] }, 12_000);
    assert.match(rows(narrowScript, 50)[0], /Error: oops +Failed/);
    assert.match(rows(narrowScript, 18)[0], /Failed/);
    trace.setExpanded(false);
    assert.match(rows(trace, 18)[3], /Failed/);
    const narrowFailure = tool("bash", { command: "false" });
    finish(narrowFailure, "failure", true);
    assert.match(rows(narrowFailure, 18)[0], /Failed/);
    for (const [command, preview] of [
      ["for item in one; do\n  false\ndone", "for item in one; do"],
      ["kubectl get pods", " get pods"],
    ]) {
      const call = tool("bash", { command });
      finish(call, "command failed", true);
      const collapsed = call.render(100).join("\n");
      assert.ok(collapsed.includes(themes.theme.style(preview, argumentStyle(themes.theme))), `${appearance}: muted command preview`);
      assert.doesNotMatch(collapsed, /\x1b\[48;/);
      call.setExpanded(true);
      now += 210;
      assert.ok(call.render(100).join("\n").includes(themes.theme.style(command.split("\n")[0], failedStyle)));
    }
    bash.setExpanded(true);
    const background = appearance === "dark" ? "\x1b[48;2;10;51;62m" : "\x1b[48;2;241;234;215m";
    assert.ok(bash.render(100)[1].startsWith(background));
    const light = appearance === "light";
    const closedStyle = light
      ? { fg: mixColors(themes.theme.colors.borderMuted, rgbColor(255, 249, 234), 0.20, "srgb"), dim: true }
      : darkMetadata;
    const openStyle = light
      ? { fg: mixColors(themes.theme.colors.borderMuted, rgbColor(241, 234, 215), 0.12, "srgb"), dim: false }
      : { fg: rgbColor(89, 102, 106), dim: false };
    slow.setExpanded(false);
    slow.invalidate();
    assert.ok(slow.render(100).join("\n").includes(themes.theme.style(' "hello" ; sleep 2', argumentStyle(themes.theme))));
    read.setExpanded(false);
    assert.ok(read.render(100).join("\n").includes(themes.theme.style(":2-31", closedStyle)));
    read.setExpanded(true);
    assert.ok(read.render(100).join("\n").includes(themes.theme.style(":2-31", openStyle)));
    knowledge.setExpanded(false);
    assert.ok(knowledge.render(100).join("\n").includes(themes.theme.style("2 results", closedStyle)));
    knowledge.setExpanded(true);
    const searchRows = knowledge.render(100).join("\n");
    assert.ok(searchRows.includes(themes.theme.style("2 results", openStyle)));
    assert.ok(searchRows.includes(themes.theme.style("Section: Setup → Local", openStyle)));
    for (const component of [read, bash, edit, write, mcp, unsafe, trace, code]) {
      component.invalidate();
      for (const expanded of [false, true]) {
        component.setExpanded(expanded);
        for (const width of [1, 2, 3, 4, 5, 8, 12, 40, 80, 100, 160]) {
          for (const line of component.render(width)) {
            assert.ok(visibleWidth(line) <= width, `${appearance}: overflow at ${width}: ${plain(line)}`);
          }
        }
      }
    }
  }
  const renderers = resolve("bash", () => undefined);
  assert.ok(codemodePulseRanges.light > codemodePulseRanges.dark, "Codemode has more pulse contrast in the light theme");
  const cacheContext = { expanded: true, isPartial: false, isError: false, outputPad: 1, state: {} };
  const result = { content: [{ type: "text", text: "Unicode output: 日本語 😀 repeated words" }] };
  const cachedCall = renderers.renderCall({ command: "printf example" }, themes.theme, cacheContext);
  const cachedResult = renderers.renderResult(result, cacheContext, themes.theme, cacheContext);
  for (const component of [cachedCall, cachedResult]) {
    const wide = component.render(80);
    assert.strictEqual(component.render(80), wide, "unchanged frames must reuse prepared lines");
    const narrow = component.render(12);
    assert.notDeepEqual(narrow, wide, "resizing must reflow the cached lines");
    assert.strictEqual(component.render(12), narrow);
    component.invalidate();
    const rebuilt = component.render(12);
    assert.notStrictEqual(rebuilt, narrow, "invalidation must discard prepared lines");
    assert.deepEqual(rebuilt, narrow);
  }
  const compactArgs = { command: "printf example" };
  const savedCall = renderers.renderCall(compactArgs, themes.theme, cacheContext).render(80);
  const savedResult = renderers.renderResult(result, cacheContext, themes.theme, cacheContext).render(80);
  const closedContext = { ...cacheContext, expanded: false };
  assert.notDeepEqual(renderers.renderCall(compactArgs, themes.theme, closedContext).render(80), savedCall);
  assert.strictEqual(renderers.renderCall(compactArgs, themes.theme, cacheContext).render(80), savedCall);
  assert.strictEqual(renderers.renderResult({ ...result }, cacheContext, themes.theme, cacheContext).render(80), savedResult);
  const changedResult = { content: [{ type: "text", text: "changed output" }] };
  assert.match(plain(renderers.renderResult(changedResult, cacheContext, themes.theme, cacheContext).render(80).join("\n")), /changed output/);
  const live = tool("bash", { command: "./checks.sh site.yml" }, "live-tail");
  const idleHeight = live.render(100).length;
  live.markExecutionStarted();
  assert.equal(live.render(100).length, idleHeight, "no space reserved before results");
  live.updateResult({ content: [] }, true);
  assert.equal(live.render(100).length, idleHeight, "an empty update adds no rows");
  now += 249;
  live.updateResult({ content: [{ type: "text", text: "first line" }] }, true);
  assert.equal(live.render(100).length, idleHeight, "short runs never flash a live tail");
  now++;
  for (const tick of timers.values()) tick();
  assert.equal(live.render(100).length, idleHeight + 1, "the tail appears even without another output update");
  assert.ok(live.render(100)[idleHeight].includes(themes.theme.style("first line", darkMetadata)));
  const mixedLog = "ascii\n".repeat(2000) + "長い行".repeat(80) + "\n\tindented\n\n1\n2\n3\n4\n5\n";
  live.updateResult({ content: [{ type: "text", text: mixedLog }] }, true);
  const reference = wrapTextWithAnsi(mixedLog.trimEnd(), 98);
  assert.deepEqual(rows(live).slice(1).map(line => line.trim()), ["2", "3", "4", "5", `… ${reference.length - 4} earlier lines`]);
  live.updateResult({ content: [{ type: "text", text: "1\n2\n3\n4\n5" }] }, true);
  assert.deepEqual(rows(live).slice(1).map(line => line.trim()), ["1", "2", "3", "4", "5"]);
  live.updateResult({ content: [{ type: "text", text: "1\n2\n3\n4\n5\n6" }] }, true);
  assert.deepEqual(rows(live).slice(1).map(line => line.trim()), ["3", "4", "5", "6", "… 2 earlier lines"]);
  live.updateResult({ content: [{ type: "text", text: "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\n\x1b[32mok: [host]\x1b[0m\x1b[2J\n" }] }, true);
  assert.deepEqual(rows(live).slice(1).map(line => line.trim()), ["line 4", "line 5", "line 6", "ok: [host]", "… 3 earlier lines"]);
  assert.doesNotMatch(live.render(100).join("\n"), /\x1b\[(?:32m|2J)/);
  live.setExpanded(true);
  assert.match(live.render(100).join("\n"), /\x1b\[32mok:/);
  assert.doesNotMatch(live.render(100).join("\n"), /\x1b\[2J/);
  live.setExpanded(false);
  live.updateResult({ content: [{ type: "text", text: "x".repeat(150) + " latest" }] }, true);
  assert.equal(live.render(20).length, idleHeight + 5, "wrapped output also fits the hint inside the cap");
  assert.match(rows(live, 20).at(-1), /earlier/);
  assert.match(body(live), /latest/);
  assert.doesNotMatch(body(live), /ok: \[host\]/);
  finish(live, "completed");
  assert.equal(live.render(100).length, idleHeight, "the live tail disappears when the call finishes");
  live.setExpanded(true);
  assert.match(body(live), /completed/);
  const late = tool("bash", { command: "sleep 1" }, "late-tail");
  late.markExecutionStarted();
  late.updateResult({ content: [] }, true);
  now += 310;
  for (const tick of timers.values()) tick();
  assert.equal(late.render(100).length, idleHeight);
  late.updateResult({ content: [{ type: "text", text: " \n\t" }] }, true);
  assert.equal(late.render(100).length, idleHeight);
  late.updateResult({ content: [{ type: "text", text: "late output" }] }, true);
  assert.match(body(late), /late output/);
  late.updateResult({ content: [{ type: "text", text: "exit code: 9" }], isError: true }, false);
  assert.doesNotMatch(body(late), /late output/);
  assert.equal(late.rendererState.bashTail, undefined);

  const cacheStream = tool("bash", { command: "printf example" }, "cache-stream");
  cacheStream.setExpanded(true);
  cacheStream.updateResult({ content: [{ type: "text", text: "intermediate result" }] }, true);
  assert.match(body(cacheStream), /intermediate result/);
  const json = '{"passed":true}';
  finish(cacheStream, json);
  assert.match(body(cacheStream), /"passed":true/);
  assert.ok(cacheStream.render(100).join("").includes(themes.theme.fg("toolOutput", json)), "bash output is not syntax-highlighted");
  assert.doesNotMatch(body(cacheStream), /intermediate result/);
  cacheStream.setExpanded(false);
  assert.equal(rows(cacheStream).length, 1, "a successful command keeps just its header");
  assert.doesNotMatch(body(cacheStream), /"passed"/);

  const preparing = tool("codemode", { code: "partial" }, "interrupted-generation");
  const interrupted = tool("bash", { command: "sleep 100" }, "interrupted");
  interrupted.setExpanded(true);
  interrupted.markExecutionStarted();
  assert.equal(timers.size, 1);
  await emit("agent_end");
  assert.equal(timers.size, 0, "abort must clean up animation");
  interrupted.invalidate();
  preparing.invalidate();
  assert.equal(timers.size, 0, "resizing an interrupted row must not restart animation");
  if (spawnSync("delta", ["--version"]).status === 0) {
    const { channel } = await import("node:diagnostics_channel");
    const launches = channel("child_process");
    const spawned = [];
    const observe = ({ process }) => process.once("spawn", () => {
      if (process.spawnfile === "delta") spawned.push(process.spawnargs.includes("--light") ? "light" : "dark");
    });
    launches.subscribe(observe);
    let viewport = { scrollTop: 0, viewportHeight: 1 };
    const chat = new VimTranscript(() => viewport, () => 3, () => {}, () => {}, assert.fail);
    const restore = (i, before = "old\n", after = "new\n") => {
      const path = "version-" + i + ".txt";
      const edit = tool("edit", { path }, path);
      chat.addChild(edit);
      chat.trackEditPreview(edit);
      finish(edit, "Applied", false, {
        ...generateDiffString(before, after), patch: generateUnifiedPatch(path, before, after),
      });
      return edit;
    };
    const waitForColor = async edit => {
      const deadline = performance.now() + 4000;
      while (!edit.rendererState.deltaView.colors && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.ok(edit.rendererState.deltaView.colors);
    };
    try {
      themes.initTheme("dark", false);
      const history = Array.from({ length: 48 }, (_, i) => restore(i));
      const first = history[0], last = history.at(-1);
      await new Promise(resolve => setImmediate(resolve));
      const height = chat.render(100).length;
      const uncolored = last.render(100).join("\n");
      chat.updatePromptFolds();
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(spawned, []);
      viewport.scrollTop = 3 + height - 1;
      chat.updatePromptFolds();
      await waitForColor(last);
      assert.equal(chat.render(100).length, height);
      assert.notEqual(last.render(100).join("\n"), uncolored);
      assert.equal(plain(last.render(100).join("\n")), plain(uncolored));
      assert.equal(viewport.scrollTop, 3 + height - 1);
      assert.deepEqual(spawned, ["dark"]);
      viewport.scrollTop = 3;
      chat.updatePromptFolds();
      themes.initTheme("light", false);
      first.invalidate();
      chat.render(100);
      chat.updatePromptFolds();
      await waitForColor(first);
      assert.deepEqual(spawned, ["dark", "light"]);
      chat.clear();
      const removed = restore(48);
      chat.render(100);
      chat.updatePromptFolds();
      chat.removeChild(removed);
      restore(49);
      chat.render(100);
      chat.updatePromptFolds();
      chat.clear();
      const fallback = restore(50);
      viewport = undefined;
      chat.render(100);
      await waitForColor(fallback);
      assert.deepEqual(spawned, ["dark", "light", "light"]);
      viewport = { scrollTop: 3, viewportHeight: 1 };
      chat.clear();
      restore(51);
      chat.render(100);
      await emit("session_start");
      chat.updatePromptFolds();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(spawned.length, 3);
      chat.clear();
      const source = Array.from({ length: 8 }, (_, i) => "const a" + i + " = 1;\n").join("");
      const changed = restore(52, source, source.replace(/^const/gm, "export const"));
      await new Promise(resolve => setImmediate(resolve));
      const preview = chat.render(100).map(plain);
      viewport.scrollTop = 3 + preview.length - 1;
      chat.updatePromptFolds();
      await waitForColor(changed);
      assert.deepEqual(chat.render(100).map(plain), preview);
      chat.clear();
      const queued = Array.from({ length: 5 }, (_, i) => restore(i + 53));
      viewport = { scrollTop: 3, viewportHeight: 40 };
      chat.render(100);
      chat.updatePromptFolds();
      viewport.scrollTop = 100;
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(spawned.length, 4);
      viewport.scrollTop = 3;
      viewport.viewportHeight = 1;
      chat.updatePromptFolds();
      await waitForColor(queued[0]);
      assert.equal(spawned.length, 5);
    } finally {
      launches.unsubscribe(observe);
      themes.initTheme("dark", false);
    }
  }
  await emit("session_shutdown");
  interrupted.invalidate();
  assert.equal(timers.size, 0, "disposed extensions must not restart animation");
  ctx.mode = "json";
  await emit("session_start");
  await emit("agent_start");
  const headless = tool("bash", { command: "true" });
  headless.setExpanded(true);
  headless.markExecutionStarted();
  assert.equal(timers.size, 0, "non-TUI modes must not start animation");
  console.log("PASS: real Pi loader/components; queued/running/success/error, spinner, parallel tools, expansion, mouse, args/output/diff, MCP, sanitization, themes, narrow widths, cleanup, non-TUI");
} finally {
  await emit("session_shutdown");
  mock.restoreAll();
}
