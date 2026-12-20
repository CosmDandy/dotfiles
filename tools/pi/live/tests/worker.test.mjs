import assert from "node:assert/strict";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const modules = process.env.PI_TEST_MODULES;
const load = path => import(pathToFileURL(join(modules, "@earendil-works/pi-coding-agent/dist", path)));
async function loadWorker(file, dir) {
  if (modules) {
    const { loadExtensions } = await load("core/extensions/loader.js");
    const { createEventBus } = await load("core/event-bus.js");
    const result = await loadExtensions([file], dir, createEventBus());
    assert.deepEqual(result.errors, []);
    return result.extensions[0].handlers;
  }
  const hooks = registerHooks({ resolve(name, context, next) {
    if (name === "@earendil-works/pi-coding-agent") return { shortCircuit: true, url: "data:text/javascript,export class SessionManager {}" };
    if (name === "@earendil-works/pi-tui") return { shortCircuit: true, url: pathToFileURL(join(dir, "keys.mjs")).href };
    return next(name, context);
  } });
  try {
    const handlers = new Map();
    const worker = await import(pathToFileURL(file));
    worker.default({ on(type, fn) {
      const entries = handlers.get(type) ?? new Set();
      entries.add(fn);
      handlers.set(type, entries);
      return () => entries.delete(fn);
    } });
    return handlers;
  } finally { hooks.deregister(); }
}

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "live-"));
  const file = join(dir, "worker.ts");
  copyFileSync(new URL("../worker.ts", import.meta.url), file);
  writeFileSync(join(dir, "agents.mjs"), `export function watchAgents(pi, ctx, notify) {
    ctx.counts = notify;
    return () => { ctx.stopped++; };
  }`);
  writeFileSync(join(dir, "keys.mjs"), `export function getKeybindings() { return { matches: matchesKey }; }
  export function matchesKey(data, key) {
    return data === ({ left: "\\x1b[D", "ctrl+d": "\\x04" })[key];
  }`);
  const path = join(dir, "s");
  const server = createServer();
  const env = process.env;
  process.env = { ...env, PI_LIVE_SOCKET: path, PI_LIVE_ID: "abc", PI_LIVE_TOKEN: "fixture", PI_SUBAGENT_CHILD: "0" };
  const sockets = [];
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
    process.env = env;
    delete process[Symbol.for("dotfiles.pi.live.worker.token")];
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(path);
  await once(server, "listening");
  const submitted = [], writes = [], renders = [], titles = [];
  let input, text = "", overlay = false, focus, confirms = 0;
  const tui = {
    mode: "fullscreen", terminalColorSchemeNotificationsEnabled: true,
    terminal: { write: s => writes.push(s), rows: 24, columns: 80 },
    hasOverlay: () => overlay, getFocusedComponent: () => focus,
    requestRender: force => renders.push(force),
  };
  const ctx = {
    mode: "tui", cwd: "/project", isIdle: () => true, hasPendingMessages: () => false, stopped: 0,
    sessionManager: {
      getSessionName: () => "Named", getSessionFile: () => "/history/A.jsonl", getHeader: () => ({}),
      getBranch: () => [{ type: "message", message: { role: "user", content: "First prompt" } }],
    },
    ui: {
      setWidget: (_, factory) => factory?.(tui), setTitle: title => titles.push(title),
      onTerminalInput(fn) { input = fn; return () => { input = undefined; }; },
      getEditorText: () => editor.getText(), confirm: async () => { confirms++; return ctx.accept; },
      notify: message => assert.fail(message),
    },
  };
  let editor;
  if (modules) {
    const { CustomEditor } = await load("modes/interactive/components/custom-editor.js");
    const { KeybindingsManager } = await load("core/keybindings.js");
    editor = new CustomEditor(tui, {}, KeybindingsManager.create(dir));
  } else {
    editor = { getText: () => text, setText: value => { text = value; }, handleInput(data) {
      if (this.onExtensionShortcut?.(data)) return;
      if (data === "\r") { const value = text; text = ""; this.onSubmit(value); }
      if (data === "\x04" && !text) this.onCtrlD();
    } };
  }
  Object.assign(editor, { focused: true, onTranscriptEscape: () => false, onCtrlD: () => assert.fail("native exit"),
    onSubmit: value => { submitted.push(value); return ctx.command; } });
  focus = editor;
  let handlers, socket, messages;
  async function emit(type, payload = {}) {
    let result;
    for (const fn of [...handlers.get(type) ?? []]) result = await fn({ type, ...payload }, ctx);
    return result;
  }
  async function next() { return JSON.parse((await messages.next()).value); }
  async function start(reason = "startup") {
    handlers = await loadWorker(file, dir);
    const connected = once(server, "connection");
    await emit("session_start", { reason });
    [socket] = await connected;
    sockets.push(socket);
    messages = createInterface({ input: socket })[Symbol.asyncIterator]();
    assert.deepEqual(await next(), { type: "worker", id: "abc", token: "fixture" });
    assert.equal(process.env.PI_LIVE_TOKEN, undefined);
    return next();
  }
  async function key(data, draft = "", target = editor, widget = false) {
    editor.setText(draft);
    focus = target;
    assert.equal(input(data), undefined);
    if (!widget) target.handleInput?.(data);
    await Promise.resolve();
  }
  return { ctx, next, key, editor, start, emit, get socket() { return socket; }, writes, renders, submitted, titles,
    setOverlay(value) { overlay = value; }, confirms: () => confirms,
    skipped: async () => (await loadWorker(file, dir)).size === 0 };
}

const check = (name, fn) => test(name, { timeout: 5000 }, async t => fn(await fixture(t), t));
check("worker authentication, redraw after hello and repeated attach, fork and reload", async (f, t) => {
  process.env.PI_SUBAGENT_CHILD = "1";
  assert.ok(await f.skipped());
  process.env.PI_SUBAGENT_CHILD = "0";
  assert.deepEqual(await f.start(), { type: "status", status: "idle", name: "Named", title: "Named", sessionFile: "/history/A.jsonl",
    messages: [{ role: "user", text: "First prompt" }], activity: "", preview: "First prompt", waiting: 0, agents: 0 });
  f.socket.write('{"type":"red');
  await new Promise(resolve => setImmediate(resolve));
  f.socket.write('raw"}\n{"type":"redraw"}\n');
  await t.waitFor(() => assert.equal(f.renders.length, 2));
  assert.deepEqual(f.renders, [true, true]);
  assert.deepEqual(f.titles, ["π - Named - project", "π - Named - project"]);
  for (const modes of f.writes) {
    assert.ok(modes.includes("\x1b[?1049h") && modes.includes("\x1b[?2004h"));
    assert.ok(modes.includes("\x1b[?2031h\x1b[?996n") && modes.includes("\x1b[=7u"));
    assert.ok(!modes.includes("\x1b[>7u"));
  }
  for (const reason of ["fork", "reload"]) {
    await f.emit("session_shutdown", { reason });
    f.ctx.sessionManager.getSessionFile = () => `/history/${reason}.jsonl`;
    assert.equal((await f.start(reason)).sessionFile, `/history/${reason}.jsonl`);
  }
  await f.emit("session_shutdown", { reason: "quit" });
  assert.equal(f.ctx.stopped, 3);
});

check("only main empty editor handles navigation, native new and history are cancelled before replacement", async f => {
  await f.start();
  await f.key("\x1b[D", " ");
  await f.key("\x04", "draft");
  await f.key("\x1b[D", "", { mode: "NORMAL" });
  f.editor.mode = "normal";
  await f.key("\x1b[D");
  delete f.editor.mode;
  f.editor.isShowingAutocomplete = () => true;
  await f.key("\x1b[D");
  delete f.editor.isShowingAutocomplete;
  await f.key("\x1b[D", "", { focused: true, onSubmit() {} });
  await f.key("\x1b[D", "", f.editor, true);
  f.setOverlay(true);
  await f.key("\x1b[D");
  f.setOverlay(false);
  await f.key("\x1b[1;5D");
  assert.deepEqual(await f.emit("session_before_switch", { reason: "new" }), { cancel: true });
  assert.deepEqual(await f.next(), { type: "new" });
  const targetSessionFile = fileURLToPath(import.meta.url);
  assert.deepEqual(await f.emit("session_before_switch", { reason: "resume", targetSessionFile }), { cancel: true });
  assert.deepEqual(await f.next(), { type: "new", sessionFile: targetSessionFile });
  await f.key("\x1b[D");
  await f.key("\x04");
  assert.deepEqual(await f.next(), { type: "picker" });
  assert.deepEqual(await f.next(), { type: "exit" });
  await f.emit("session_shutdown", { reason: "quit" });
});

check("a legacy daemon cannot silently lose a fork draft or interrupt the parent", async f => {
  await f.start();
  const errors = [];
  f.ctx.ui.notify = message => errors.push(message);
  assert.deepEqual(await f.emit("session_before_fork", { position: "before" }), { cancel: true });
  assert.match(errors[0], /Restart the live session daemon/);
  assert.equal(await f.emit("session_before_fork", { position: "at" }), undefined);
  await f.emit("agent_start");
  assert.equal((await f.next()).status, "working");
  await f.emit("session_shutdown", { reason: "quit" });
});

check("UI and agent status, retry boundary, branch, rename and bounded text-only preview", async f => {
  await f.start();
  const status = async (type, data) => { await f.emit(type, data); return f.next(); };
  assert.equal((await status("session_info_changed", {})).name, "First prompt");
  assert.equal((await status("agent_start")).status, "working");
  const tool = await status("tool_execution_start", { toolCallId: "1", toolName: "bash", args: { command: "secret" } });
  assert.equal(tool.activity, "Running bash");
  assert.doesNotMatch(JSON.stringify(tool), /secret/);
  const prompt = await status("ui_prompt_start", { title: "Continue?" });
  assert.equal(prompt.status, "blocked");
  assert.equal(prompt.activity, "Continue?");
  assert.equal((await status("tool_execution_end", { toolCallId: "1" })).activity, "Continue?");
  f.ctx.counts({ agents: 2, waiting: 1 });
  assert.equal((await f.next()).waiting, 1);
  assert.equal((await status("ui_prompt_end")).status, "blocked");
  const result = await status("message_end", { message: { role: "assistant", stopReason: "error", content: [
    { type: "thinking", thinking: "private" }, { type: "text", text: "\x1b[31mred\x1b[0m\n\u202e" + "x".repeat(8000) },
  ] } });
  assert.deepEqual(result.messages.at(-1), { role: "assistant", text: result.preview });
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.equal(result.preview, "red " + "x".repeat(1020));
  f.ctx.counts({ agents: 1, waiting: 0 });
  assert.equal((await f.next()).status, "working");
  assert.equal((await status("agent_settled")).status, "working");
  f.ctx.counts({ agents: 0, waiting: 0 });
  assert.equal((await f.next()).status, "error");
  assert.equal((await status("agent_start")).status, "working");
  assert.equal((await status("agent_settled")).status, "done");
  assert.equal((await status("session_tree")).preview, "First prompt");
  assert.equal((await status("session_before_compact")).status, "working");
  assert.equal((await status("session_compact_failed", { willRetry: false, aborted: false })).status, "error");
  assert.equal((await status("agent_start")).status, "working");
  const retry = { message: { role: "assistant", stopReason: "error", content: [] } };
  assert.equal((await status("message_end", retry)).status, "working");
  await f.emit("agent_end");
  assert.equal((await status("agent_start")).status, "working");
  assert.equal((await status("agent_settled")).status, "done");
  await f.emit("session_shutdown", { reason: "quit" });
});

check("quit uses native submission only after confirmation for shell, agent and subagent work", async f => {
  await f.start();
  const command = Promise.withResolvers();
  f.ctx.command = command.promise;
  await f.key("\r", "!sleep 5");
  assert.equal((await f.next()).status, "working");
  await f.key("\r", "/quit");
  command.resolve();
  assert.equal((await f.next()).status, "idle");
  await f.emit("agent_start");
  assert.equal((await f.next()).status, "working");
  await f.key("\r", "/quit");
  await f.emit("agent_settled", { aborted: true });
  assert.equal((await f.next()).status, "idle");
  f.ctx.counts({ agents: 1, waiting: 1 });
  assert.equal((await f.next()).status, "blocked");
  await f.key("\r", "/quit");
  assert.deepEqual(f.submitted, ["!sleep 5"]);
  f.ctx.accept = true;
  await f.key("\r", "/quit");
  assert.deepEqual(await f.next(), { type: "picker_on_quit" });
  f.ctx.counts({ agents: 0, waiting: 0 });
  assert.equal((await f.next()).status, "idle");
  await f.key("\r", "/quit");
  assert.deepEqual(await f.next(), { type: "picker_on_quit" });
  assert.equal(f.confirms(), 4);
  assert.deepEqual(f.submitted, ["!sleep 5", "/quit", "/quit"]);
  await f.emit("session_shutdown", { reason: "quit" });
});
