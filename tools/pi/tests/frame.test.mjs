import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import childProcess from "node:child_process";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "node:test";

process.env.COLORTERM = "truecolor";
const installedAgentDir = join(homedir(), ".pi", "agent");
const modules = process.env.PI_TEST_MODULES ?? join(installedAgentDir, "install", "releases",
  readFileSync(join(installedAgentDir, "install", "current-version"), "utf8").trim(), "node_modules");
const testHome = mkdtempSync(join(tmpdir(), "pi-frame-"));
const savedEnv = Object.fromEntries(["HOME", "TMUX", "TMUX_PANE", "PATH"].map(key => [key, process.env[key]]));
delete process.env.TMUX;
delete process.env.TMUX_PANE;
const agentDir = join(testHome, ".pi", "agent");
mkdirSync(join(agentDir, "bin"), { recursive: true });
symlinkSync(realpathSync(process.env.PI_TEST_STATUSLINE ?? join(installedAgentDir, "bin", "solarized-statusline")),
  join(agentDir, "bin", "solarized-statusline"));
process.env.HOME = testHome;
const extensionPath = fileURLToPath(new URL("../extensions/solarized-status.ts", import.meta.url));
const themesPath = fileURLToPath(new URL("../themes/", import.meta.url));
let providerScans = 0;
const readdir = fs.readdirSync;
mock.method(fs, "readdirSync", function (dir, ...args) {
  if (dir === join(agentDir, "cache", "statusline", "openai")) providerScans++;
  return readdir.call(this, dir, ...args);
});
syncBuiltinESMExports();
const load = path => import(pathToFileURL(join(modules, path)).href);
const { loadExtensions } = await load("@earendil-works/pi-coding-agent/dist/core/extensions/loader.js");
const { createEventBus } = await load("@earendil-works/pi-coding-agent/dist/core/event-bus.js");
const { CustomEditor } = await load("@earendil-works/pi-coding-agent/dist/modes/interactive/components/custom-editor.js");
const { AssistantMessageComponent } = await load("@earendil-works/pi-coding-agent/dist/modes/interactive/components/assistant-message.js");
const { UserMessageComponent } = await load("@earendil-works/pi-coding-agent/dist/modes/interactive/components/user-message.js");
const { FooterComponent } = await load("@earendil-works/pi-coding-agent/dist/modes/interactive/components/footer.js");
const { KeybindingsManager } = await load("@earendil-works/pi-coding-agent/dist/core/keybindings.js");
const themes = await load("@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js");
const { Container, Markdown, colorToRgb, mixColors, rgbColor, visibleWidth } = await load("@earendil-works/pi-tui/dist/index.js");
const { InteractiveMode } = await load("@earendil-works/pi-coding-agent/dist/modes/interactive/interactive-mode.js");
const subagentModules = process.env.PI_TEST_SUBAGENTS ?? join(installedAgentDir, "subagent-package");
const { SubagentFleetStatus } = await loadFleet();
async function loadFleet() {
  const parentURL = pathToFileURL(join(modules, "test.mjs")).href;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return next(specifier, specifier.startsWith("@earendil-works/") ? { ...context, parentURL } : context);
  } });
  try {
    return await import(pathToFileURL(join(subagentModules, "pi-subagents/bundle/chunk-ZWGOHOGI.js")).href);
  } finally {
    hooks.deregister();
  }
}
themes.initTheme("dark", false);
let now = 10_000;
let wall = 1_000_000;
mock.method(performance, "now", () => now);
mock.method(Date, "now", () => wall);
const events = createEventBus();
const loaded = await loadExtensions([extensionPath], "/tmp", events);
assert.deepEqual(loaded.errors, []);
let effort = "medium";
loaded.runtime.getThinkingLevel = () => effort;
let autoCompact = true;
loaded.runtime.getSettings = () => ({ compaction: { enabled: autoCompact } });
const messages = [];
loaded.runtime.sendMessage = message => messages.push(message);
const entries = [];
loaded.runtime.appendEntry = (customType, data) => entries.push({ type: "custom", customType, data });
const extension = loaded.extensions[0];
const markdown = "### A **heading**\n\n```sh\n### a literal comment\n```\n\n#### Another heading";
const transform = isStreaming => extension.markdownTransformer.transformer(markdown, { isStreaming, messageType: "assistant", availableWidth: 80 });
assert.equal(transform(true), markdown);
assert.equal(transform(false), "## A **heading**\n\n```sh\n### a literal comment\n```\n\n## Another heading");
const markdownScreen = stripVTControlCharacters(new Markdown(transform(false), 0, 0, themes.getMarkdownTheme()).render(80).join("\n"));
assert.match(markdownScreen, /^A heading *$/m);
assert.match(markdownScreen, /### a literal comment/);
let footer, editor, sessionName, hiddenThinkingLabel, queued = false, workingVisible = true;
const document = new Container();
const tui = { requestRender() {}, children: [document], terminal: { rows: 42, columns: 151 } };
const statuses = new Map();
const widgets = new Map();
const keybindings = KeybindingsManager.create(fileURLToPath(new URL("../", import.meta.url)));
const ctx = {
  mode: "tui", model: { provider: "openai", id: "gpt-6.1-sol", name: "GPT-6.1 SOL", contextWindow: 272000 },
  sessionManager: { getSessionId: () => "frame-test", getSessionName: () => sessionName, getBranch: () => [] },
  getContextUsage: () => ({ percent: 24, contextWindow: 272000 }),
  hasPendingMessages: () => queued,
  ui: {
    theme: themes.theme,
    setWidget(name, content) { if (content === undefined) widgets.delete(name); else widgets.set(name, content); },
    setWorkingVisible(value) { workingVisible = value; },
    setHiddenThinkingLabel(value) { hiddenThinkingLabel = value; },
    setEditorComponent(factory) {
      editor = factory?.(tui, themes.getEditorTheme(), keybindings);
      editor?.setPaddingX(0);
    },
    setFooter(factory) {
      footer?.dispose();
      footer = factory?.(tui, themes.theme, { getExtensionStatuses: () => statuses });
    },
  },
};
async function emit(type, event = {}) {
  for (const handler of extension.handlers.get(type) ?? []) await handler({ type, ...event }, ctx);
}
const plain = text => text.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b_pi:[^\x07]*\x07/g, "");
async function waitForRibbon(pattern, width = 151) {
  const deadline = new Date().getTime() + 3000;
  const ribbon = () => footer.render(width).map(plain).join("\n");
  while (!pattern.test(ribbon()) && new Date().getTime() < deadline) await delay(20);
  assert.match(ribbon(), pattern);
}
const top = (width = 151) => plain(editor.render(width)[0]);
const assistant = (overrides = {}) => ({
  role: "assistant", timestamp: wall, durationMs: 1600,
  content: [{ type: "text", text: "hello world" }],
  usage: { output: 320, reasoning: 200 }, stopReason: "stop", ...overrides,
});
const sessionFile = join(agentDir, "cache", "statusline", "sessions", `${process.pid}.json`);
const activeEdge = /^ ╭─+╮ $/;
function dividerLight(light) {
  const row = editor.render(151)[0];
  const cells = [...row.matchAll(/\x1b\[38;2;(\d+);(\d+);(\d+)m(╭?─+╮?)/g)]
    .flatMap(([, r, g, b, run]) => Array(run.length).fill(Number(r) + Number(g) + Number(b)));
  assert.equal(cells.length, 149);
  const levels = cells.map(value => (value - cells[0]) * (light ? -1 : 1));
  const peak = Math.max(0, ...levels);
  return { peak, position: levels.indexOf(peak), width: levels.filter(value => value > 0).length };
}
async function start() {
  now = 10_000;
  await emit("agent_start");
  assert.equal(existsSync(sessionFile), false);
  assert.match(top(), activeEdge);
  await emit("before_provider_request");
  assert.match(top(), activeEdge);
  await emit("message_start", { message: assistant({ timestamp: wall - 200 }) });
}
async function delta(type, at, text = "chunk") {
  now = at;
  await emit("message_update", { assistantMessageEvent: { type, delta: text } });
}
async function metrics() {
  await extension.commands.get("statusline-metrics").handler("", ctx);
  return JSON.parse(messages.at(-1).content.match(/```json\n([\s\S]*?)\n```/)[1]);
}
try {
  await emit("session_start");
  const packageDir = join(agentDir, "subagent-package", "pi-subagents");
  mkdirSync(join(packageDir, "bundle"), { recursive: true });
  mkdirSync(join(packageDir, "src", "api"), { recursive: true });
  const packageEntry = join(packageDir, "bundle", "index.js");
  writeFileSync(packageEntry, `export default function(pi) {
    pi.on("session_start", (_event, ctx) => pi.events.emit("fixture:fleet-context", ctx));
    pi.registerTool({ name: "subagent", description: "Delegate", parameters: {} });
    pi.registerCommand("subagents-fleet", { handler: (_args, ctx) => ctx.ui.notify("Fleet opened") });
    pi.registerCommand("run", { handler: (_args, ctx) => ctx.ui.notify("Agent launched") });
  }`);
  writeFileSync(join(packageDir, "src", "api", "capability-ceiling.js"), `export function registerSubagentCapabilityCeiling({ ceiling }) {
    globalThis.testCeiling = ceiling;
    return { update(value) { globalThis.testCeiling = value; }, dispose() { delete globalThis.testCeiling; } };
  }`);
  const capacitySource = JSON.stringify(new URL("../subagents/execute-capacity.mjs", import.meta.url).href);
  writeFileSync(join(packageDir, "execute-capacity.mjs"), `
    import { executeAgentLimits as select } from ${capacitySource};
    export { setExecuteLimit } from ${capacitySource};
    export const executeAgentLimits = () => select(32_839_068 * 1024, 0);
  `);
  const modes = await loadExtensions([fileURLToPath(new URL("../extensions/work-mode.ts", import.meta.url))], "/tmp", events);
  assert.deepEqual(modes.errors, []);
  const mode = modes.extensions[0];
  let fleetCtx;
  events.on("fixture:fleet-context", data => { fleetCtx = data; });
  const buildTools = ["read", "bash", "write", "edit", "codemode", "mcp__knowledge__propose_edit"];
  let activeTools = buildTools, idle = true;
  const subagent = mode.tools.get("subagent").definition;
  assert.equal(subagent.defaultActive, false);
  modes.runtime.getThinkingLevel = () => "low";
  const notifications = [];
  modes.runtime.getActiveTools = () => activeTools;
  modes.runtime.getAllTools = () => [...buildTools, "subagent", "grep", "mcp__knowledge__read", "mcp__context7__resolve_library_id", "mcp__context7__query_docs"].map(name => ({ name }));
  modes.runtime.setActiveTools = names => { activeTools = names; };
  let fleetKey;
  const widgetHost = Object.assign(Object.create(InteractiveMode.prototype), {
    ui: { ...tui, get focusedComponent() { return editor; } },
    extensionWidgetsAbove: new Map(), extensionWidgetsBelow: new Map(),
    widgetContainerAbove: new Container(), widgetContainerBelow: new Container(), whichKey: new Container(),
  });
  const modeContext = { ...ctx, hasUI: true, isIdle: () => idle, sessionManager: { ...ctx.sessionManager, getEntries: () => [] }, ui: { ...ctx.ui,
    setWidget: widgetHost.setExtensionWidget.bind(widgetHost), getEditorText: () => editor.getText(),
    onTerminalInput(handler) { fleetKey = handler; return () => { fleetKey = undefined; }; },
    setStatus: (key, value) => statuses.set(key, value), notify: text => notifications.push(text),
  } };
  async function modeEvent(type, data = {}) {
    let result;
    for (const handle of mode.handlers.get(type) ?? []) result = await handle({ type, ...data }, modeContext) ?? result;
    return result;
  }
  assert.equal(mode.shortcuts.has("shift+tab"), false);
  const bindings = KeybindingsManager.create(fileURLToPath(new URL("../", import.meta.url)));
  assert.ok(bindings.matches("\x1b[Z", "app.thinking.cycle"));
  assert.equal(mode.shortcuts.has("alt+r"), false);
  for (const name of ["execute", "work-mode", "foreman"]) assert.equal(mode.commands.has(name), false);
  assert.equal(mode.tools.has("foreman_worker"), false);
  const agentsShortcut = mode.shortcuts.get("alt+g");
  const runSubagent = () => mode.commands.get("run").handler("reviewer Check the diff", modeContext);
  await modeEvent("session_start");
  editor.setText("draft");
  assert.match(top(), /^ ╭─ A10 ─+╮ $/);
  assert.ok(editor.render(151)[0].includes(themes.theme.style("A10", { fg: rgbColor(137, 111, 112) })));
  assert.ok(editor.render(151)[0].includes(themes.theme.getFgAnsi("borderMuted") + "╭"));
  const sections = {};
  await modeEvent("before_agent_start", { systemPromptOptions: { sections } });
  assert.match(sections.collaboration, /Discussion is not authorization.*10 concurrent subagents/);
  assert.match(sections.collaboration, /Only the parent delegates/);
  assert.deepEqual(activeTools, [...buildTools, "subagent"]);
  assert.equal(globalThis.testCeiling.allowedAgents, undefined);
  assert.deepEqual(globalThis.testCeiling.allowedTools, ["read", "grep", "find", "ls", "bash", "edit", "write", "contact_supervisor", "report_progress"]);
  await mode.commands.get("agents").handler("", modeContext);
  assert.equal(notifications.pop(), "Fleet opened");
  await runSubagent();
  assert.equal(notifications.pop(), "Agent launched");
  idle = false;
  await agentsShortcut.handler(modeContext);
  assert.match(top(), /^ ╭─ A10 ─+╮ $/);
  assert.match(notifications.pop(), /Wait for the current run/);
  const agentRow = () => editor.render(151)[0];
  const normalAgent = (label, ...rgb) => themes.theme.style(label, { fg: rgbColor(...rgb) });
  assert.ok(agentRow().includes(normalAgent("A10", 137, 111, 112)));
  function checkSwitch(render, label, light = false) {
    const start = now;
    const initial = plain(render());
    const samples = [0, 39, 40, 89, 90, 129, 130, 179, 180, 240, 300].map(ms => {
      now = start + ms;
      const row = render();
      assert.equal(plain(row), initial);
      const match = row.match(new RegExp(`\\x1b\\[38;2;(\\d+);(\\d+);(\\d+)m${label}`));
      assert.ok(match, `${label} at ${ms} ms: ${JSON.stringify(row)}`);
      return (light ? -1 : 1) * match.slice(1).reduce((total, value) => total + Number(value), 0);
    });
    const [press, endPress, bright, endBright, rebound, endRebound, flash, endFlash, settle, mid, late] = samples;
    assert.deepEqual([press, bright, rebound, flash, flash], [endPress, endBright, endRebound, endFlash, settle]);
    assert.ok(press < rebound && rebound < late && late < mid && mid < flash && flash < bright);
    now = start + 350;
    assert.equal(plain(render()), initial);
  }
  idle = true;
  await agentsShortcut.handler(modeContext);
  checkSwitch(agentRow, "A50");
  assert.ok(agentRow().includes(normalAgent("A50", 173, 112, 112)));
  await agentsShortcut.handler(modeContext);
  assert.match(top(), /^ ╭─ A100 /);
  now += 60;
  await agentsShortcut.handler(modeContext);
  assert.ok(agentRow().includes(normalAgent("A100", 191, 112, 107)));
  now += 90;
  assert.match(top(), /^ ╭─ A100 /);
  assert.ok(!agentRow().includes(normalAgent("A100", 191, 112, 107)));
  now += 90;
  assert.match(top(), /^ ╭─+╮ $/);
  assert.deepEqual(activeTools, buildTools);
  assert.deepEqual(globalThis.testCeiling.allowedAgents, []);
  activeTools = [...buildTools, "subagent"];
  await modeEvent("session_tree");
  assert.deepEqual(activeTools, buildTools);
  await runSubagent();
  assert.match(notifications.pop(), /Enable Agents with Option\+G/);
  assert.equal((await modeEvent("tool_call", { toolName: "subagent" })).block, true);
  assert.equal(await modeEvent("tool_call", { toolName: "write" }), undefined);
  await modeEvent("before_agent_start", { systemPromptOptions: { sections } });
  assert.doesNotMatch(sections.collaboration, /subagent/);
  await agentsShortcut.handler(modeContext);
  assert.match(top(), /^ ╭─ A10 ─+╮ $/);
  now += 50;
  await agentsShortcut.handler(modeContext);
  checkSwitch(agentRow, "A50");
  const toggleFeedback = () => extension.commands.get("statusline-motion").handler("", modeContext);
  await toggleFeedback();
  await agentsShortcut.handler(modeContext);
  assert.ok(agentRow().includes(normalAgent("A100", 191, 112, 107)));
  await agentsShortcut.handler(modeContext);
  assert.match(top(), /^ ╭─+╮ $/);
  await agentsShortcut.handler(modeContext);
  await toggleFeedback();
  assert.ok(agentRow().includes(normalAgent("A10", 137, 111, 112)));
  await modeEvent("session_shutdown", { reason: "reload" });
  assert.deepEqual(activeTools, buildTools);
  assert.equal(globalThis.testCeiling, undefined);
  statuses.clear();
  await delay(150);
  assert.equal(workingVisible, false);
  assert.equal(hiddenThinkingLabel, "", "collapsed reasoning has no label");
  assert.equal(footer.render(151).length, 1);
  const cachedRibbon = footer.render(151);
  assert.strictEqual(footer.render(151), cachedRibbon);
  footer.invalidate();
  assert.notStrictEqual(footer.render(151), cachedRibbon);
  assert.deepEqual(footer.render(151), cachedRibbon);
  statuses.set("pi-live:unread", "◉ 3");
  for (const width of [16, 40, 151]) {
    const rows = footer.render(width);
    assert.match(rows.map(plain).join(""), /◉ 3/);
    assert.ok(rows.every(row => visibleWidth(row) <= width));
    assert.doesNotMatch(top(width), /◉/);
  }
  statuses.delete("pi-live:unread");
  assert.doesNotMatch(footer.render(151).map(plain).join(""), /◉/);
  assert.equal(widgets.size, 0, "no panel edges or padding widgets");
  assert.doesNotMatch(top(), /Ready/);
  const originalUsage = ctx.getContextUsage;
  const checkNotice = async (tokens, pattern, contextWindow = 272000) => {
    ctx.getContextUsage = () => ({ tokens, contextWindow });
    await emit("turn_end");
    await waitForRibbon(pattern);
    for (const width of [10, 16, 24, 32, 36, 115]) {
      assert.equal(visibleWidth(top(width)), width);
      assert.doesNotMatch(top(width), /compact|[𜺣▖🬏🬓]|\+\d/);
      assert.ok(footer.render(width).every(row => visibleWidth(row) <= width));
    }
  };
  for (const [appearance, warn, risk] of [
    ["dark", rgbColor(161, 137, 83), rgbColor(255, 133, 119)],
    ["light", rgbColor(153, 127, 69), rgbColor(182, 47, 34)],
  ]) {
    themes.setThemeInstance(themes.loadThemeFromPath(join(themesPath, `solarized-${appearance}.json`)));
    for (const [tokens, label, fg] of [[152800, "24k", warn], [168800, "8k", risk]]) {
      await checkNotice(tokens, new RegExp(`medium · ${label} to compact`));
      for (const [width, text] of [[115, label + " to compact"], [16, label]]) {
        const row = footer.render(width)[0];
        assert.ok(row.includes(themes.theme.style(text, { fg })));
        assert.doesNotMatch(row, /\x1b\[(?:\d+;)*1(?:;|m)/);
      }
      assert.doesNotMatch(plain(editor.render(36).at(-1)), /compact/);
    }
  }
  themes.initTheme("dark", false);
  editor.focused = true;
  editor.setText("");
  statuses.set("work-mode", "A10");
  sessionName = "Pi redesign";
  await checkNotice(170900, /medium · 5\.9k to compact/);
  assert.equal(editor.render(36).length, 1);
  assert.match(top(115), /^ ── A10 ─+ Pi redesign ── $/);
  assert.doesNotMatch(top(24), /5\.9k/);
  events.emit("dotfiles:fleet-footer", { label: "2 agents ↓" });
  await waitForRibbon(/medium · 5\.9k to compact · 2 agents ↓/);
  await waitForRibbon(/5\.9k · 2 ↓/, 30);
  statuses.set("pi-live:unread", "◉ 3");
  await waitForRibbon(/to compact · ◉ 3 · 2 agents ↓/);
  await waitForRibbon(/5\.9k · ◉ 3/, 16);
  statuses.delete("pi-live:unread");
  events.emit("dotfiles:fleet-footer", {});
  editor.handleInput("a");
  assert.equal(editor.render(36).length, 3);
  assert.match(top(115), /^ ╭─ A10 ─+ Pi redesign ─╮ $/);
  sessionName = undefined;
  statuses.clear();
  editor.setText(Array.from({ length: 40 }, (_, i) => String(i)).join("\n"));
  for (let i = 0; i < 30; i++) editor.handleInput("\x1b[A");
  assert.doesNotMatch(top(36), /5\.9k/);
  assert.match(plain(editor.render(36).at(-1)), /↓ \d+ more/);
  editor.setText("draft");
  await checkNotice(176800, / 0 to compact/);
  for (const end of ["session_compact_failed", "session_compact"]) {
    await emit("session_before_compact");
    assert.doesNotMatch(footer.render(115).map(plain).join(""), /to compact/);
    await checkNotice(176800, /medium +$/);
    await emit(end);
    await waitForRibbon(/ 0 to compact/);
  }
  await checkNotice(152800, /medium +$/, 500000);
  await checkNotice(301000, /24k to compact/, 500000);
  autoCompact = false;
  await checkNotice(301000, /medium +$/, 500000);
  autoCompact = true;
  await checkNotice(208000, /52k to compact/, 400000);
  await checkNotice(208000, /medium +$/, 400001);
  await checkNotice(176450, /350 to compact/);
  await checkNotice(null, /medium +$/);
  ctx.getContextUsage = originalUsage;
  const originalModel = ctx.model;
  for (const [provider, id, name, label] of [
    ["litellm", "gpt-6.3-astra", "gpt-6.3-astra", /^ {3}6\.3 Astra · medium +$/],
    ["openai-codex", "gpt-6.2-sol", "GPT-6.2 SOL", /^ {3}6\.2 Sol · medium +$/],
    ["devpod-ws", "gpt-6-luna", "gpt-6-luna", /^ {3}6 Luna · medium +$/],
    ["litellm", "codex-auto-review", "Auto Review", /^ {3}Auto Review · medium +$/],
  ]) {
    ctx.model = { ...originalModel, api: "openai-codex-responses", provider, id, name };
    await emit("model_select");
    await waitForRibbon(label);
    assert.equal(ctx.model.id, id);
    assert.equal(ctx.model.name, name);
  }
  ctx.model = originalModel;
  await emit("model_select");
  await waitForRibbon(/^ {3}GPT-6\.1 SOL · medium +$/);
  assert.match(footer.render(151)[0], /\x1b\[2;38;5;11mmedium\x1b\[0m/);
  assert.match(footer.render(151)[0], /\x1b\[2;38;5;11mGPT-6\.1 SOL\x1b\[0m/);
  assert.doesNotMatch(plain(footer.render(151)[0]), /\$|[░█]|ctrl\+l|shift\+tab/);
  assert.doesNotMatch(plain(footer.render(151)[0]), /[◉○] \d+/, "one live session must not show session counters");
  assert.doesNotMatch(plain(footer.render(151)[0]), /24%/);
  assert.equal(top(), ` ╭${"─".repeat(147)}╮ `);
  sessionName = "Shell timeout display";
  assert.match(top(), /─ Shell timeout display ─╮ $/);
  assert.doesNotMatch(plain(footer.render(151)[0]), /Shell timeout display/);
  assert.equal(visibleWidth(footer.render(151)[0]), 151);
  editor.setText("");
  assert.ok(fleetCtx, "managed pi-subagents received a session context");
  const fleetWidget = "subagent-fleet-status";
  const below = { placement: "belowEditor" };
  const mountFleetSummary = lines => fleetCtx.ui.setWidget(fleetWidget, () => ({ render: () => lines, invalidate() {} }), below);
  const fleetFrame = (width = 151) => [...widgetHost.widgetContainerBelow.render(width), ...footer.render(width)].map(plain);
  const idleFrame = fleetFrame();
  const narrowIdleFrame = fleetFrame(12);
  const worker = id => ({ asyncId: id, mode: "single", status: "running", startedAt: wall });
  const first = worker("first"), second = worker("second");
  const fleetState = { foregroundControls: new Map(), asyncJobs: new Map([[first.asyncId, first], [second.asyncId, second]]),
    activeAsyncCapacity: { used: 2, limit: 10 } };
  const roster = new SubagentFleetStatus(fleetState, () => {});
  try {
    roster.setContext(fleetCtx);
    assert.match(fleetFrame()[0], /^ {3}GPT-6\.1 SOL · medium · 2 agents ↓ +$/);
    assert.equal(fleetFrame().length, idleFrame.length);
    assert.doesNotMatch(top(), /agents ↓/);
    assert.match(fleetFrame(30)[0], /2 ↓/);
    assert.ok(footer.render(30).every(row => visibleWidth(row) <= 30));
    first.status = "complete";
    fleetState.activeAsyncCapacity.used = 1;
    roster.refresh();
    assert.match(fleetFrame(38)[0], /medium · 1 agent ↓ +$/);
    assert.match(fleetFrame(37)[0], /medium · 1 ↓ +$/);
    assert.match(fleetFrame(12)[0], /1 ↓/);
    assert.match(fleetFrame()[0], / · 1 agent ↓ +$/);
    second.status = "complete";
    // The just-finished run can still occupy a slot in the latest capacity snapshot.
    roster.refresh();
    assert.match(roster.render(151, themes.theme).map(plain)[0], /^  Async runs 1\/10 · ↓ 0 tokens · ↓\/← to inspect$/);
    const retainedCapacity = fleetFrame();
    const narrowCapacity = fleetFrame(12);
    const next = worker("next");
    fleetState.asyncJobs.set(next.asyncId, next);
    roster.refresh();
    assert.match(fleetFrame()[0], / · 1 agent ↓ +$/);
    assert.deepEqual(fleetKey("\x1b[B"), { consume: true });
    assert.deepEqual(fleetKey("j"), { consume: true });
    assert.equal(roster.selectedKey, "async:next");
    assert.match(fleetFrame().join("\n"), /Agents +Progress +Model +Time +Context +Tokens[\s\S]*● single/);
    assert.doesNotMatch(fleetFrame().at(-1), /agent ↓/);
    assert.deepEqual(fleetKey("\x1b"), { consume: true });
    assert.match(fleetFrame()[0], / · 1 agent ↓/);
    next.status = "complete";
    fleetState.activeAsyncCapacity.used = 0;
    roster.refresh();
    assert.equal(widgetHost.extensionWidgetsBelow.has(fleetWidget), false, "Pi removed the widget despite retained history and a nonzero limit");
    assert.deepEqual(fleetFrame(), idleFrame, "Pi disposal clears the last positive count before the next paint");
    // A surviving workflow wrapper can be opened even though it has no active leaf agents.
    const workflow = { ...worker("workflow"), mode: "workflow", steps: [{ agent: "finished", status: "complete" }] };
    fleetState.asyncJobs.set(workflow.asyncId, workflow);
    roster.refresh();
    assert.deepEqual(fleetFrame(), idleFrame, "a workflow-only capacity row is not a live count");
    assert.deepEqual(fleetKey("\x1b[B"), { consume: true });
    assert.match(fleetFrame().join("\n"), /Agents  1\/1 done/);
    assert.deepEqual(fleetKey("\x1b"), { consume: true });
    fleetState.activeAsyncCapacity = undefined;
    roster.refresh();
    assert.deepEqual(fleetFrame(), idleFrame, "the workflow's usage-only summary is also hidden");

    mountFleetSummary(["  2 active agents · 1 waiting · ↓/← to inspect"]);
    assert.match(fleetFrame()[0], /2 agents · \? 1 ↓/);
    assert.match(fleetFrame(30)[0], /2 · \? 1 ↓/);
    mountFleetSummary([themes.theme.fg("muted", "  0 active agents · ↓/← to inspect")]);
    assert.deepEqual({ retainedCapacity, narrowCapacity, explicitZero: fleetFrame() },
      { retainedCapacity: idleFrame, narrowCapacity: narrowIdleFrame, explicitZero: idleFrame });
    const paneSummary = "  Async runs 1/10 · 1 pane · ↓ 0 tokens · ↓/← to inspect";
    mountFleetSummary([paneSummary]);
    fleetCtx.ui.setWidget("another-widget", ["Unrelated widget"], below);
    assert.deepEqual(fleetFrame().map(row => row.trim()), [paneSummary.trim(), "Unrelated widget", ...idleFrame.map(row => row.trim())]);
  } finally {
    roster.dispose();
    fleetCtx.ui.setWidget(fleetWidget, undefined);
    fleetCtx.ui.setWidget("another-widget", undefined);
  }
  const wideTitle = "日本語のセッション";
  sessionName = `\x1b[31m${wideTitle}\x1b[0m`;
  const exactFit = 9 + visibleWidth(wideTitle);
  const exactRow = editor.render(exactFit)[0];
  assert.ok(plain(exactRow).endsWith(` ${wideTitle} ── `));
  assert.equal(visibleWidth(exactRow), exactFit);
  assert.doesNotMatch(exactRow, /\x1b\[31m/);
  assert.match(top(exactFit - 1), /日本.*… ── $/);
  const namedFooter = footer.render(151);
  sessionName = undefined;
  assert.strictEqual(footer.render(151), namedFooter, "renaming the session leaves the footer alone");
  assert.match(plain(footer.render(151)[0]), /^ {3}GPT-6\.1 SOL · medium +$/);
  assert.equal(editor.render(151).length, 1);
  editor.setText("draft");
  assert.equal(plain(editor.render(151).at(-1)), ` ╰${"─".repeat(147)}╯ `);
  assert.equal(editor.render(151).length, 3);
  assert.match(top(), /^ ╭─+╮ $/);
  assert.equal(visibleWidth(top()), 151);
  assert.ok(!editor.render(151)[0].includes(themes.theme.getBgAnsi("customMessageBg")), "stock editor has no card background");
  assert.doesNotMatch(editor.render(151).join(""), /[┃╻╹▄▀]/);
  editor.setText("hello");
  assert.match(plain(editor.render(151)[1]), /^ │ hello *│ $/);
  assert.equal(editor.handleMouse({ type: "click", button: "left", x: 4, y: 1, width: 151, height: 3 })?.handled, true);
  editor.handleInput("!");
  assert.equal(editor.getText(), "h!ello", "the frame does not offset the mouse cursor");
  editor.setText("hello");
  editor.handleInput("\n");
  assert.equal(editor.getText(), "hello\n", "Ctrl+J must insert a newline");
  editor.handleInput("\x1b[13;2u");
  assert.equal(editor.getText(), "hello\n\n", "CSI-u Shift+Enter must insert a newline");
  editor.setText("");
  editor.focused = true;
  const tapBorder = () => editor.handleMouse({ type: "click", button: "left", x: 8, y: 0, width: 36, height: 1 });
  assert.equal(editor.render(36).length, 1, "focused empty editor starts folded");
  editor.handleInput("\x1b");
  queued = true;
  for (const width of [1, 3, 10, 12, 24, 32, 36, 115]) {
    const rows = editor.render(width);
    assert.equal(rows.length, 1);
    assert.equal(visibleWidth(rows[0]), width);
    assert.doesNotMatch(rows[0], /[╭╮╰╯│]|\x1b_pi:cursor/);
  }
  assert.match(top(36), /^ ─+ queued ─+ $/);
  queued = false;
  editor.handleInput("я");
  assert.equal(editor.getText(), "я");
  assert.equal(editor.render(36).length, 3);
  editor.handleInput("\x7f");
  assert.equal(editor.render(36).length, 1, "deleting the last character folds the editor");
  editor.addToHistory("history draft");
  editor.handleInput("\x1b[A");
  assert.equal(editor.getText(), "history draft");
  assert.equal(editor.render(36).length, 3);
  editor.handleInput("\x1b[B");
  assert.equal(editor.getText(), "");
  assert.equal(editor.render(36).length, 1);
  editor.handleInput("я");
  assert.equal(editor.render(36).length, 3);
  editor.handleInput("\x1b");
  tapBorder();
  assert.equal(editor.render(36).length, 3);
  for (const draft of [" ", "\n", "restored draft"]) {
    editor.setText("");
    tapBorder();
    assert.equal(editor.render(36).length, 1);
    editor.setText(draft);
    assert.ok(editor.render(36).length >= 3);
    tapBorder();
    assert.equal(editor.getText(), draft);
    assert.ok(editor.render(36).length >= 3);
  }
  editor.setText("");
  editor.handleInput("\x1b");
  editor.handleInput("\x1b[200~pasted draft\x1b[201~");
  assert.equal(editor.getText(), "pasted draft");
  assert.equal(editor.render(36).length, 3);
  editor.setText("");
  editor.handleInput("\x1b");
  assert.equal(editor.render(36).length, 1);
  assert.equal(tapBorder().focus, true);
  assert.equal(editor.render(36).length, 1);
  editor.setText("draft");
  assert.equal(editor.render(36).length, 3);

  await start();
  assert.match(top(), activeEdge);
  const waiting = editor.render(151)[0];
  const summary = (type, delta) => emit("provider_stream_event", { data: { type: `response.${type}`, delta } });
  await summary("reasoning_text.delta", "**Private reasoning**");
  await delta("thinking_delta", 10_100, "**Private reasoning**");
  assert.match(top(), activeEdge);
  await summary("reasoning_summary_part.added");
  await summary("reasoning_summary_text.delta", "**Checking ");
  assert.doesNotMatch(top(), /Checking/);
  await summary("reasoning_summary_text.delta", "the \x1b[31meditor**\n\nbody");
  assert.match(top(), activeEdge);
  sessionName = "Session title here";
  editor.setText("");
  assert.match(top(36), /^ ─+ Session title here ── $/);
  tui.mode = "fullscreen";
  tui.getFocusedComponent = () => ({ mode: "NORMAL" });
  editor.focused = false;
  statuses.set("work-mode", "A10");
  queued = true;
  assert.match(top(36), / A10 · queued ─{10,} Ses… /);
  queued = false;
  statuses.delete("work-mode");
  editor.setText("draft");
  assert.match(top(36), /─{10,} Session title here /);
  editor.focused = true;
  delete tui.getFocusedComponent;
  delete tui.mode;
  assert.equal(visibleWidth(top(24)), 24);
  assert.match(top(24), /─ Session.*… ─╮ $/);
  assert.match(top(12), activeEdge);
  await summary("reasoning_summary_part.added");
  await summary("reasoning_summary_text.delta", "**Comparing results**");
  assert.match(top(), /─ Session title here ─╮ $/);
  await emit("message_update", { assistantMessageEvent: { type: "thinking_end" } });
  await delta("text_delta", 10_200);
  assert.match(top(), /─ Session title here ─╮ $/);
  assert.doesNotMatch(top(), /Checking|Comparing|Private reasoning|body|Thinking/);
  sessionName = undefined;
  now += 150;
  assert.equal(top(), plain(waiting), "the border changes color, not glyphs");
  await delta("text_delta", 11_200);
  await emit("message_end", { message: assistant() });
  assert.doesNotMatch(top(), /tok\/s/);
  assert.equal(entries.length, 0, "model response alone does not finish the turn");
  let measured = await metrics();
  assert.equal(measured.firstOutputSeconds, 0.3);
  assert.equal(measured.firstTextSeconds, 0.4);
  assert.equal(measured.textSeconds, 1);
  assert.equal(measured.outputTokens, 320);
  assert.equal(measured.reasoningTokens, 200);
  assert.equal(measured.textTokens, 120);
  assert.equal(measured.speed, 120);

  await emit("tool_execution_start", { toolCallId: "a", toolName: "bash" });
  now = 11_400;
  await emit("tool_execution_start", { toolCallId: "b", toolName: "read", args: { path: "/private/AGENTS.md" } });
  assert.match(top(), activeEdge);
  now = 11_600;
  await emit("tool_execution_end", { toolCallId: "a", isError: true });
  assert.match(top(), activeEdge);
  now = 11_800;
  await emit("tool_execution_end", { toolCallId: "b", isError: false });
  assert.match(top(), activeEdge);
  assert.doesNotMatch(top(), /Running|Waiting|bash|AGENTS\.md|Comparing results/);
  await emit("message_start", { message: assistant() });
  now = 39_900;
  await emit("message_end", { message: assistant() });
  now = 40_000;
  await emit("agent_settled", { aborted: false });
  assert.doesNotMatch(top(), /Ready/);
  assert.equal(entries.length, 1);
  const timing = entries[0];
  assert.equal(timing.customType, "turn-timing");
  assert.deepEqual(timing.data, { total: 30_000, wait: 28_200, generation: 1100, bash: 200, tools: 200, parallel: 200, other: 100, aborted: false, speed: 120 });
  const timingRows = expanded => extension.entryRenderers.get("turn-timing")(timing, { expanded }, themes.theme).render(151);
  const renderTiming = expanded => plain(timingRows(expanded).join("\n"));
  assert.match(renderTiming(false), /30,0 s · wait 94% · gen 4% · tools 2% · ≈120,0 tok\/s/);
  assert.equal(timingRows(false).length, 1);
  assert.match(renderTiming(true), /wait 28,2 s · gen 1,1 s · tools 0,6 s · other 0,1 s/);
  assert.match(renderTiming(true), /bash 0,2 s · other tools 0,2 s · overlap 0,2 s/);
  assert.doesNotMatch(top(), /error/);

  await start();
  now = 39_999;
  await emit("message_end", { message: assistant() });
  await emit("agent_settled", { aborted: false });
  const short = entries.at(-1);
  assert.equal(short.data.total, 29_999);
  assert.equal(short.data.wait, 29_999);
  for (const expanded of [false, true]) {
    assert.equal(extension.entryRenderers.get("turn-timing")(short, { expanded }, themes.theme), undefined);
  }

  for (const test of [
    { name: "single chunk", chunks: [10_200], message: assistant(), reason: /fewer than two/ },
    { name: "same-time chunks", chunks: [10_200, 10_200], message: assistant(), reason: /fewer than two/ },
    { name: "unknown reasoning", chunks: [10_200, 11_200], message: assistant({ usage: { output: 120 } }), reason: /did not separate/ },
    { name: "tool-call output", chunks: [10_200, 11_200], message: assistant({ content: [{ type: "toolCall" }] }), reason: /tool-call/ },
    { name: "failed", chunks: [10_200, 11_200], message: assistant({ stopReason: "error" }), reason: /failed/ },
    { name: "aborted", chunks: [10_200, 11_200], message: assistant({ stopReason: "aborted" }), reason: /aborted/ },
    { name: "no text", chunks: [], message: assistant({ usage: { output: 200, reasoning: 200 } }), reason: /No text/ },
  ]) {
    await start();
    for (const at of test.chunks) await delta("text_delta", at);
    await emit("message_end", { message: test.message });
    assert.doesNotMatch(top(), /tok\/s|≈/, test.name);
    measured = await metrics();
    assert.equal(measured.speed, undefined, test.name);
    assert.match(measured.speedUnavailableReason, test.reason, test.name);
  }
  await start();
  await delta("toolcall_delta", 10_100);
  assert.match(top(), activeEdge);
  await emit("message_end", { message: assistant() });
  assert.match((await metrics()).speedUnavailableReason, /tool-call/);
  await emit("agent_settled", { aborted: true });
  assert.match(top(), /Interrupted/);
  assert.ok(editor.render(151)[0].includes(themes.theme.style("■ Interrupted", { fg: "warning", dim: true })));

  for (const appearance of ["light", "dark"]) {
    themes.setThemeInstance(themes.loadThemeFromPath(join(themesPath, `solarized-${appearance}.json`)));
    assert.ok(!editor.render(151).join("").includes(themes.theme.getBgAnsi("customMessageBg")), `${appearance}: no card background`);
    assert.equal(plain(editor.render(151).at(-1)), ` ╰${"─".repeat(147)}╯ `);
    const palette = JSON.parse(readFileSync(join(themesPath, `solarized-${appearance}.json`), "utf8"));
    const claude = JSON.parse(readFileSync(join(themesPath, `../../claude/themes/solarized-${appearance}.json`))).overrides;
    const report = [
      ["**✔ Готово**", "✔ Готово", "success", "success"], ["✘ **Сбой**", "✘ Сбой", "error", "error"],
      ["! Нашёл", "! Нашёл", "accent", "claude"], ["?", "?", "warning", "warning"], ["» Действие", "» Действие", "mdLink", "suggestion"],
    ];
    const source = report.map(([heading]) => heading + "\n\nОбычный текст.").join("\n\n");
    const renderMessage = transformers => new AssistantMessageComponent(assistant({ content: [{ type: "text", text: source }] }),
      false, themes.getMarkdownTheme(), undefined, 0, transformers).render(80);
    const renderer = extension.markdownTransformer.transformer;
    const rows = renderMessage([renderer]);
    assert.deepEqual(rows.map(plain), renderMessage([]).map(plain), "no frames or text changes");
    for (const [, label, fg, original] of report) {
      assert.equal(palette.vars[palette.colors[fg]], claude[original]);
      assert.ok(rows.some(row => row.includes(themes.theme.style(label, { fg, bold: true }))), `${appearance}: ${label}`);
    }
    const bodyRows = list => list.filter(row => plain(row).includes("Обычный текст."));
    assert.equal(bodyRows(rows).length, report.length);
    assert.deepEqual(bodyRows(rows), bodyRows(renderMessage([])));
    const untouched = "> ✔ Цитата\n\n```sh\n! echo test\n```\n\n- ? Список\n\n![image](a.png)\n\n! Первая строка\nпродолжение.";
    for (const [text, messageType, isStreaming] of [[untouched, "assistant", false], [source, "user", false], [source, "assistant", true]]) {
      assert.equal(renderer(text, { messageType, isStreaming, availableWidth: 80 }), text);
    }
    const userText = "User message sample";
    const userRow = new UserMessageComponent(userText).render(80).find(row => plain(row).includes(userText));
    assert.ok(userRow?.includes(themes.theme.getBgAnsi("userMessageBg")));
    assert.ok(userRow.includes(themes.theme.getFgAnsi("userMessageText")));
    const messageBg = colorToRgb(themes.theme.colors.userMessageBg);
    if (appearance === "light") {
      assert.ok(messageBg.r <= 253 && messageBg.g < 246 && messageBg.b < 227);
    } else {
      const luminance = ({ r, g, b }) => [r, g, b].map(value => value / 255)
        .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
        .reduce((total, value, channel) => total + value * [0.2126, 0.7152, 0.0722][channel], 0);
      const background = luminance(messageBg);
      const foreground = luminance(colorToRgb(themes.theme.colors.userMessageText));
      assert.ok(background > luminance({ r: 10, g: 51, b: 62 }), "dark user card must stand out at least as much as an expanded tool");
      assert.ok((foreground + 0.05) / (background + 0.05) >= 4.5, "dark user text must have at least 4.5:1 contrast");
    }
    const borderGray = palette.vars.borderGray;
    assert.ok(/^#([0-9a-f]{2})\1\1$/i.test(borderGray), `${appearance}: border must be neutral gray, not teal`);
    for (const token of ["border", "borderAccent", "borderMuted"]) assert.equal(palette.colors[token], "borderGray");
    // Reproduce Pi recoloring the custom editor after a reasoning-level change.
    editor.borderColor = text => themes.theme.fg("thinkingMedium", text);
    assert.ok(editor.render(151)[0].startsWith(` ${themes.theme.fg("borderMuted", "╭─")}`));
    assert.equal(editor.render(151).at(-1), ` ${themes.theme.fg("borderMuted", `╰${"─".repeat(147)}╯`)} `);
    await emit("agent_settled", { aborted: false });
    const light = appearance === "light";
    statuses.set("work-mode", "A10");
    editor.setText(Array.from({ length: 40 }, (_, i) => String(i)).join("\n"));
    for (let i = 0; i < 30; i++) editor.handleInput("\x1b[A");
    const scrolled = editor.render(36).at(-1);
    const counter = plain(scrolled).match(/↓ \d+ more/)[0];
    assert.ok(scrolled.includes(themes.theme.fg("thinkingText", counter)));
    editor.setText("");
    statuses.delete("work-mode");
    const timingFg = light ? mixColors(themes.theme.colors.borderMuted, rgbColor(255, 249, 234), 0.20, "srgb") : rgbColor(89, 102, 106);
    for (const row of timingRows(true)) {
      assert.ok(row.includes(themes.theme.style(plain(row).trim(), { fg: timingFg, dim: light })));
    }
    assert.doesNotMatch(top(), /Ready/);
    editor.setText("draft");
    assert.doesNotMatch(top(), /tok\/s/);
    const modelColor = light ? themes.theme.getFgAnsi("thinkingText") : "\x1b[2;38;5;11m";
    assert.ok(footer.render(151)[0].includes(modelColor + "GPT-6.1 SOL"));
    sessionName = "Shell timeout display";
    assert.ok(editor.render(151)[0].includes(themes.theme.fg("borderMuted", sessionName)));
    assert.doesNotMatch(plain(footer.render(151)[0]), /Shell timeout display/);
    events.emit("dotfiles:fleet-footer", { label: "2 agents ↓" });
    assert.ok(footer.render(151)[0].includes(modelColor + "2 agents ↓"), `${appearance}: agent count matches the model color`);
    events.emit("dotfiles:fleet-footer", {});
    sessionName = undefined;
    if (light) assert.doesNotMatch(footer.render(151)[0], /\x1b\[2;/);
    await start();
    const rest = light ? themes.theme.colors.borderMuted : rgbColor(113, 121, 121);
    const live = light ? rgbColor(14, 107, 98) : rgbColor(92, 182, 170);
    const checkEdge = color => {
      const rows = editor.render(151);
      assert.match(plain(rows[0]), activeEdge);
      sessionName = "Shell timeout display";
      assert.ok(editor.render(151)[0].includes(themes.theme.style(sessionName, { fg: color })));
      const narrow = editor.render(24)[0];
      const caption = plain(narrow).match(/Shell.*…/)[0];
      assert.ok(narrow.includes(themes.theme.style(caption, { fg: color })));
      sessionName = undefined;
      for (const [index, cell] of ["╭─", "│", `╰${"─".repeat(147)}╯`].entries()) {
        assert.ok(rows[index].startsWith(` ${themes.theme.style(cell, { fg: color })}`), `${appearance}: border row ${index}`);
      }
    };
    checkEdge(rest);
    for (const type of ["thinking_delta", "text_delta", "toolcall_delta"]) {
      await delta(type, 11_450);
      checkEdge(mixColors(rest, live, 0.5, "srgb"));
    }
    statuses.delete("work-mode");
    await emit("tool_execution_start", { toolCallId: "one", toolName: "bash" });
    await emit("tool_execution_start", { toolCallId: "two", toolName: "read", args: { path: "/private/input" } });
    await emit("tool_execution_start", { toolCallId: "three", toolName: "read", args: { path: "/private/other" } });
    now = 12_900;
    checkEdge(live);
    now = 15_800;
    checkEdge(rest);
    const toggleMotion = () => extension.commands.get("statusline-motion").handler("", { ui: { notify() {} } });
    await toggleMotion();
    checkEdge(mixColors(rest, live, 0.45, "srgb"));
    now += 2900;
    checkEdge(mixColors(rest, live, 0.45, "srgb"));
    await toggleMotion();
    checkEdge(live);
    editor.setText("");
    const colors = light ? [[146, 122, 118], [154, 109, 105], [163, 97, 91], [172, 84, 78], [181, 71, 65]]
      : [[137, 111, 112], [154, 112, 112], [173, 112, 112], [191, 112, 107], [207, 112, 102]];
    for (const [index, limit] of [10, 25, 50, 100, 250].entries()) {
      const label = "A" + limit;
      statuses.set("work-mode", label);
      assert.equal(visibleWidth(top(32)), 32);
      assert.equal(editor.render(32).length, 1);
      assert.ok(editor.render(32)[0].includes(themes.theme.style(label, { fg: rgbColor(...colors[index]) })));
    }
    editor.setText("draft");
    statuses.delete("work-mode");
    await emit("tool_execution_end", { toolCallId: "three" });
    checkEdge(live);
    await emit("tool_execution_end", { toolCallId: "one" });
    checkEdge(live);
    await emit("tool_execution_end", { toolCallId: "two" });
    const running = editor.render(151);
    await emit("agent_settled", { aborted: false });
    assert.deepEqual(editor.render(151), running, "the return starts at the last breath color");
    now += 240;
    const wide = dividerLight(light);
    assert.ok(wide.peak > 0 && wide.position > 60 && wide.position < 80);
    now += 240;
    const focused = dividerLight(light);
    assert.ok(focused.width > 0 && focused.width < wide.width);
    assert.ok(editor.render(151).at(-1).includes(themes.theme.getFgAnsi("borderMuted")));
    assert.deepEqual(editor.render(151).map(plain), running.map(plain));
    now += 240;
    const idleRows = editor.render(151);
    assert.ok(idleRows[0].includes(themes.theme.fg("borderMuted", "╭─")));
    now += 1000;
    assert.deepEqual(editor.render(151), idleRows);

    await emit("agent_start");
    now += 900;
    const waiting = dividerLight(light);
    assert.ok(waiting.peak > 0 && waiting.peak < 50 && waiting.position < 40);
    await emit("before_provider_request");
    await emit("message_start", { message: assistant() });
    await delta("thinking_delta", now + 900);
    await delta("text_delta", now, " ");
    const thinking = dividerLight(light);
    assert.ok(thinking.position > 60 && thinking.position < 80);
    editor.setText("");
    statuses.set("work-mode", "A10");
    sessionName = "日本語 😀";
    for (const width of [1, 2, 4, 8, 24, 80]) {
      assert.equal(editor.render(width).length, 1);
      assert.equal(visibleWidth(top(width)), width);
    }
    assert.match(top(80), / A10 ─+ 日本語 😀 /);
    assert.ok(editor.render(80)[0].split("\x1b[38;2;").length > 8, "the folded divider also carries the wave");
    statuses.clear();
    sessionName = undefined;
    editor.setText("draft");
    await delta("text_delta", now);
    assert.deepEqual(dividerLight(light), thinking);
    await delta("text_delta", now + 150);
    const fading = dividerLight(light);
    assert.ok(fading.peak > 0 && fading.peak < thinking.peak);
    now += 150;
    assert.equal(dividerLight(light).peak, 0, "later text does not restart the fade");
    await emit("message_end", { message: assistant() });
    await emit("before_provider_request");
    now += 600;
    assert.ok(dividerLight(light).peak > 0);
    await emit("message_update", { assistantMessageEvent: { type: "toolcall_start" } });
    now += 300;
    assert.equal(dividerLight(light).peak, 0);
    await emit("tool_execution_start", { toolCallId: "wave" });
    now += 1000;
    assert.equal(dividerLight(light).peak, 0);
    await emit("tool_execution_end", { toolCallId: "wave" });
    await emit("agent_settled", { aborted: false });
    now += 200;
    await emit("agent_start");
    checkEdge(rest);
    assert.equal(dividerLight(light).peak, 0);
    now += 900;
    await toggleMotion();
    assert.equal(dividerLight(light).peak, 0);
    await emit("agent_settled", { aborted: false });
    await toggleMotion();
    now += 200;
    assert.deepEqual(editor.render(151), idleRows);
  }

  const testProvider = `pi-test-${process.pid}`;
  const providerCache = join(agentDir, "cache", "statusline", testProvider);
  try {
    ctx.model.provider = testProvider;
    await emit("model_select");
    await delay(150);
    assert.ok(existsSync(providerCache), "switching provider must use its own cache directory");
  } finally {
    ctx.model.provider = "openai";
    await emit("model_select");
    rmSync(providerCache, { recursive: true, force: true });
  }
  // Only working runtimes count: two including self, never an idle window.
  await start();
  const reset = Math.floor(new Date().getTime() / 1000) + 3600;
  const getBranch = ctx.sessionManager.getBranch;
  try {
    sessionName = "fix shell timeouts";
    ctx.sessionManager.getBranch = () => [{ type: "message", message: assistant({ usage: { input: 80, cacheRead: 20, cacheWrite: 0 } }) }];
    await emit("after_provider_response", { status: 200, headers: {
      "x-codex-primary-used-percent": "22", "x-codex-primary-window-minutes": "300", "x-codex-primary-reset-at": String(reset),
      "x-codex-secondary-used-percent": "9", "x-codex-secondary-window-minutes": "10080", "x-codex-secondary-reset-at": String(reset + 604800),
    } });
    await emit("thinking_level_select");
    await delay(150);
    const ribbon = plain(footer.render(151)[0]);
    assert.match(ribbon, /GPT-6.1 SOL/);
    assert.match(ribbon, /◎ 20% · .*22%.* · .*9%/);
    assert.doesNotMatch(ribbon, /[◉○] \d+/);
    const beforeResize = providerScans;
    for (const columns of [150, 128, 112, 106]) {
      assert.match(footer.render(columns).map(plain).join(""), /◎ 20%/);
    }
    assert.equal(providerScans, beforeResize);
    await waitForRibbon(/^(?![\s\S]*◎)[\s\S]*22%/, 105);
    for (const columns of [104, 100, 91, 80, 105]) {
      assert.doesNotMatch(footer.render(columns).map(plain).join(""), /◎/);
    }
    assert.equal(providerScans, beforeResize + 1);
    await waitForRibbon(/◎ 20%/, 106);
    assert.equal(providerScans, beforeResize + 2);
  } finally {
    sessionName = undefined;
    ctx.sessionManager.getBranch = getBranch;
  }
  await emit("agent_settled", { aborted: false });
  const selectLevel = async level => {
    const previousLevel = effort;
    effort = level;
    await emit("thinking_level_select", { level, previousLevel });
    await waitForRibbon(new RegExp(`SOL · ${level}\\b`));
  };
  const effortRow = () => footer.render(151)[0];
  await selectLevel("low");
  now += 60;
  effort = "xhigh";
  await emit("thinking_level_select", { level: effort, previousLevel: "low" });
  await selectLevel("off");
  const scans = providerScans;
  checkSwitch(effortRow, "off");
  assert.equal(providerScans, scans);
  assert.ok(effortRow().includes("\x1b[2;38;5;11moff\x1b[0m"));
  themes.setThemeInstance(themes.loadThemeFromPath(join(themesPath, "solarized-light.json")));
  await selectLevel("high");
  checkSwitch(effortRow, "high", true);
  assert.ok(effortRow().includes("\x1b[33mhigh\x1b[0m"));
  themes.setThemeInstance(themes.loadThemeFromPath(join(themesPath, "solarized-dark.json")));
  await toggleFeedback();
  await selectLevel("low");
  assert.ok(effortRow().includes("\x1b[2;36mlow\x1b[0m"));
  await toggleFeedback();
  await selectLevel("high");
  checkSwitch(effortRow, "high");
  ctx.model.name = "Repeated selection";
  await emit("thinking_level_select", { level: effort, previousLevel: effort });
  await waitForRibbon(/Repeated selection · high/);
  assert.match(effortRow(), /\x1b\[2;33mhigh\x1b\[0m/);
  ctx.model.name = "GPT-6.1 SOL";
  await emit("model_select");
  await waitForRibbon(/GPT-6.1 SOL · high/);
  assert.match(footer.render(151)[0], /\x1b\[2;33mhigh\x1b\[0m/);
  assert.doesNotMatch(footer.render(151).map(plain).join("\n"), /—/);
  sessionName = "日本語のセッション".repeat(8);
  for (const width of [20, 40, 48, 60, 80, 100, 151]) {
    await waitForRibbon(/22%[\s\S]*9%/, width);
    const rows = footer.render(width);
    for (const row of rows) assert.ok(visibleWidth(row) <= width, `limits overflow at ${width}`);
    assert.doesNotMatch(rows.map(plain).join("\n"), /[日本語]/, `footer excludes the title at ${width}`);
    if (width <= 40) assert.ok(rows.length > 1, "narrow footer must wrap instead of hiding limits");
  }
  sessionName = undefined;
  const providerDir = join(agentDir, "cache", "statusline", ctx.model.provider);
  const ownLimits = JSON.parse(readFileSync(join(providerDir, `limits-${process.pid}.json`), "utf8"));
  assert.equal(ownLimits.five_hour.used_percentage, 22);
  // A newer response wins across projects/models, even when its reset drifts four seconds backward.
  const snapshot = (used, at) => ({
    five_hour: { used_percentage: used, resets_at: reset - 4, observedAt: at },
    seven_day: { used_percentage: 44, resets_at: reset + 604800, observedAt: at },
  });
  writeFileSync(join(providerDir, "limits-999999.json"), JSON.stringify(snapshot(99, wall - 1)));
  wall++;
  writeFileSync(join(providerDir, "limits-999998.json"), JSON.stringify(snapshot(35, wall)));
  const initialSessionId = ctx.sessionManager.getSessionId;
  const initialModel = ctx.model.id;
  ctx.sessionManager.getSessionId = () => "another-project-session";
  ctx.model.id = "another-model";
  await emit("model_select");
  await waitForRibbon(/35%[\s\S]*44%/);
  ctx.model.provider = "another-provider";
  await emit("model_select");
  await waitForRibbon(/^(?![\s\S]*(?:35%|44%|—))(?=[\s\S]*high)/);
  ctx.model.provider = "openai";
  ctx.model.id = initialModel;
  ctx.sessionManager.getSessionId = initialSessionId;
  await emit("model_select");
  await waitForRibbon(/35%[\s\S]*44%/);
  // Reload/new sessions read the shared observation without another model request.
  await emit("session_shutdown");
  footer.dispose();
  await emit("session_start");
  await waitForRibbon(/35%[\s\S]*44%/);
  assert.doesNotMatch(top(), /tok\/s/);
  await extension.commands.get("statusline-limits").handler("", ctx);
  const diagnostic = JSON.parse(messages.at(-1).content.match(/```json\n([\s\S]*?)\n```/)[1]);
  assert.equal(diagnostic.sharedLimits.five_hour.used_percentage, 35);
  assert.equal(diagnostic.sharedLimits.seven_day.used_percentage, 44);
  const beforeExpiry = wall;
  wall = (reset + 1) * 1000;
  await emit("model_select");
  await waitForRibbon(/^(?![\s\S]*(?:35%|—))[\s\S]*44%/);
  wall = beforeExpiry;
  await emit("model_select");
  await waitForRibbon(/35%[\s\S]*44%/);

  const weekly = {
    "x-codex-primary-used-percent": "0", "x-codex-primary-window-minutes": "10080",
    "x-codex-primary-reset-at": String(reset + 604800),
  };
  const disabled = { ...weekly, "x-codex-secondary-window-minutes": "0", "x-codex-secondary-reset-at": "" };
  // A partial response does not say the old short window is gone.
  wall++;
  const beforeResponse = providerScans;
  await emit("after_provider_response", { status: 200, headers: weekly });
  await waitForRibbon(/35%[\s\S]*0%/);
  assert.equal(providerScans - beforeResponse, 1, "an idle footer refresh must reuse the response's scan");
  // A response queued behind the Go renderer must still see a peer that writes before close.
  await emit("model_select");
  const queuedScans = providerScans;
  await emit("after_provider_response", { status: 200, headers: weekly });
  wall++;
  writeFileSync(join(providerDir, "limits-999996.json"), JSON.stringify({ five_hour: snapshot(48, wall).five_hour }));
  await waitForRibbon(/48%[\s\S]*0%/);
  assert.equal(providerScans - queuedScans, 2, "the queued refresh rereads disk at execution time");
  writeFileSync(join(providerDir, "limits-999997.json"), JSON.stringify({ five_hour: snapshot(99, wall).five_hour }));
  await emit("after_provider_response", { status: 200, headers: disabled });
  const weekOnly = /^(?![\s\S]*(?:35%|99%|—))[\s\S]*0%/;
  await waitForRibbon(weekOnly);
  await emit("after_provider_response", { status: 200, headers: {} });
  await emit("session_shutdown");
  footer.dispose();
  await emit("session_start");
  await waitForRibbon(weekOnly);
  await extension.commands.get("statusline-limits").handler("", ctx);
  const afterDisable = JSON.parse(messages.at(-1).content.match(/```json\n([\s\S]*?)\n```/)[1]);
  assert.equal(afterDisable.sharedLimits.five_hour, undefined);
  assert.equal(afterDisable.sharedLimits.seven_day.used_percentage, 0);
  wall++;
  await emit("after_provider_response", { status: 200, headers: {
    ...weekly, "x-codex-secondary-used-percent": "27", "x-codex-secondary-window-minutes": "300",
    "x-codex-secondary-reset-at": String(reset),
  } });
  await waitForRibbon(/27%[\s\S]*0%/);

  const streamLimits = async (primary, secondary, metered_limit_name = "codex") => {
    wall++;
    await emit("provider_stream_event", {
      provider: "litellm-ws", api: "openai-codex-responses", model: "gpt-6.2-sol",
      data: { type: "codex.rate_limits", metered_limit_name, rate_limits: { primary, secondary } },
    });
  };
  const weeklyWindow = { window_minutes: 10080, used_percent: 13, reset_at: reset + 604800 };
  const shortWindow = { window_minutes: 300, used_percent: 37, reset_at: reset };
  ctx.model.provider = "litellm-ws";
  await emit("model_select");
  await streamLimits(weeklyWindow, shortWindow);
  await waitForRibbon(/37%[\s\S]*13%/);
  await streamLimits({ ...weeklyWindow, used_percent: 99 }, null, "other-limit");
  await waitForRibbon(/37%[\s\S]*13%/);
  await streamLimits({ ...weeklyWindow, used_percent: "98" }, null);
  await waitForRibbon(/37%[\s\S]*13%/);
  await streamLimits(weeklyWindow, undefined);
  await waitForRibbon(/37%[\s\S]*13%/);
  await streamLimits({ ...weeklyWindow, used_percent: 14 }, null);
  await waitForRibbon(/^(?![\s\S]*(?:37%|98%|99%))[\s\S]*14%/);
  await extension.commands.get("statusline-limits").handler("", ctx);
  const streamDiagnostic = JSON.parse(messages.at(-1).content.match(/```json\n([\s\S]*?)\n```/)[1]);
  assert.equal(streamDiagnostic.lastResponse.source, "codex.rate_limits");
  assert.equal(streamDiagnostic.lastResponse.provider, "litellm-ws");
  assert.equal(streamDiagnostic.sharedLimits.five_hour, undefined);
  assert.equal(streamDiagnostic.sharedLimits.seven_day.used_percentage, 14);
  await streamLimits(weeklyWindow, shortWindow);
  await waitForRibbon(/37%[\s\S]*13%/);
  ctx.model.provider = "openai";
  await emit("model_select");
  await waitForRibbon(/27%[\s\S]*0%/);
  for (const width of [1, 2, 3, 4, 5, 6, 8, 12, 40, 60, 80, 85, 100, 151, 200]) {
    const lines = editor.render(width);
    assert.ok(visibleWidth(lines[0]) <= width, `top overflow at ${width}`);
    assert.ok(visibleWidth(lines.at(-1)) <= width, `bottom overflow at ${width}`);
    for (const row of footer.render(width)) assert.ok(visibleWidth(row) <= width, `footer overflow at ${width}`);
  }
  assert.doesNotMatch(top(60), /ctrl\+l/);
  statuses.set("test", "日本語 😀");
  assert.match(top(), /日本語 😀/);
  editor.setText(Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n"));
  assert.match(top(), /↑ \d+ more/);
  await extension.commands.get("statusline").handler("", ctx);
  assert.equal(editor, undefined);
  assert.equal(document.handleMouse, Container.prototype.handleMouse);
  assert.equal(footer, undefined);
  assert.equal(workingVisible, true);
  const stockSummary = "  2 active agents · ↓/← to inspect";
  mountFleetSummary([stockSummary]);
  assert.deepEqual(widgetHost.widgetContainerBelow.render(151), [stockSummary], "the stock summary survives with no ribbon subscriber");
  fleetCtx.ui.setWidget(fleetWidget, undefined);
  assert.equal(widgets.has("statusline-spacing"), false);
  assert.equal(widgets.has("statusline-half-edge"), false);
  await extension.commands.get("statusline").handler("", ctx);
  assert.ok(editor);
  assert.equal(workingVisible, false);
  editor.setText("");
  footer.render(100);
  await delay(150);
  const stockEditor = new CustomEditor(tui, themes.getEditorTheme(), keybindings);
  const stockFooter = new FooterComponent({
    state: { model: { ...ctx.model, reasoning: true }, thinkingLevel: effort },
    sessionManager: { getCwd: () => "/tmp/project", getSessionName: () => undefined },
    modelRuntime: { isUsingSubscription: () => true },
  }, { getGitBranch: () => "main", getAvailableProviderCount: () => 1, getExtensionStatuses: () => new Map() });
  stockFooter.getSessionStats = () => ({
    usageTotals: { input: 12000, output: 320, cacheRead: 0, cacheWrite: 0, cost: 0 },
    contextUsage: { percent: 24, contextWindow: 272000 },
  });
  statuses.clear();
  console.log("STOCK PI (fixture data):\n" + [...stockEditor.render(100), ...stockFooter.render(100)].map(plain).join("\n"));
  console.log("CUSTOM PI (same context):\n" + [...editor.render(100), ...footer.render(100)].map(plain).join("\n"));
  await emit("session_shutdown");
  const intervals = new Map();
  mock.method(globalThis, "setInterval", (tick, ms) => {
    const handle = { tick, unref() {} };
    assert.ok(!intervals.has(ms));
    intervals.set(ms, handle);
    return handle;
  });
  mock.method(globalThis, "clearInterval", handle => {
    for (const [ms, current] of intervals) if (handle === current) intervals.delete(ms);
  });
  process.env.TMUX = "fixture";
  process.env.TMUX_PANE = "%1";
  let visible = false;
  mock.method(childProcess, "execFile", (file, args, options, done) => {
    assert.equal(file, "tmux");
    done(null, visible ? "@1\n@1 0 %1" : "@1\n@2 0 %2");
  });
  let frame;
  tui.motionClock = {
    request(tick) { if (frame) assert.equal(frame, tick); frame = tick; },
    cancel(tick) { if (frame === tick) frame = undefined; },
  };
  syncBuiltinESMExports();
  await emit("session_start");
  await emit("agent_start");
  now += 900;
  assert.ok(dividerLight(false).peak > 0);
  intervals.get(2000).tick();
  assert.equal(dividerLight(false).peak, 0);
  await emit("agent_settled", { aborted: false });
  assert.equal(frame, undefined);
  visible = true;
  intervals.get(2000).tick();
  await emit("agent_start");
  await emit("agent_settled", { aborted: true });
  assert.equal(frame, undefined);
  await emit("agent_start");
  await emit("agent_settled", { aborted: false });
  now += 719;
  frame();
  assert.ok(frame);
  now += 1;
  frame();
  assert.equal(frame, undefined);
  assert.deepEqual([...intervals.keys()], [2000, 15000], "only pane checks and status refresh remain");
  await emit("agent_start");
  await emit("agent_settled", { aborted: false });
  assert.ok(frame);
  await toggleFeedback();
  assert.equal(frame, undefined);
  await toggleFeedback();
  await emit("agent_start");
  await emit("agent_settled", { aborted: false });
  assert.ok(frame);
  await emit("session_shutdown");
  assert.equal(frame, undefined);
  assert.equal(intervals.size, 0);
  ctx.mode = "rpc";
  await emit("session_start");
  await emit("agent_start");
  await emit("agent_settled", { aborted: false });
  assert.equal(intervals.size, 0);
  assert.equal(existsSync(sessionFile), false, "noninteractive Pi must not publish a live session");
  console.log("PASS: Pi loader/editor/renderer, shared limits, no session heartbeat, timings, narrow widths and cleanup");
} finally {
  await emit("session_shutdown");
  assert.equal(existsSync(join(agentDir, "cache", "statusline", "sessions", `${process.pid}.json`)), false);
  footer?.dispose();
  mock.restoreAll();
  syncBuiltinESMExports();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(testHome, { recursive: true, force: true });
}
