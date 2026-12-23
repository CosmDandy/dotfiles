import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { stripVTControlCharacters } from "node:util";
import { SessionManager, type CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getKeybindings, matchesKey, type TUI } from "@earendil-works/pi-tui";
import { watchAgents } from "./agents.mjs";

type Counts = { agents: number; waiting: number };
type Action = { type: "picker" | "exit" | "picker_on_quit" } | { type: "new"; sessionFile?: string; draft?: string };
type LiveTui = TUI & {
  getFocusedComponent(): (Partial<CustomEditor> & {
    mode?: string; renameTargetPath?: string;
    getSessionList?(): { getSelectedSessionPath(): string | undefined; confirmingDeletePath?: string; onError?(message: string): void };
  }) | null;
  terminalColorSchemeNotificationsEnabled?: boolean;
};

function plain(text: string, limit: number) {
  return stripVTControlCharacters(text.slice(0, limit * 2))
    .replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, " ").trim().slice(0, limit).toWellFormed();
}

function fork(ctx: ExtensionContext, entryId: string, limit: number): Action {
  if (!limit) throw new Error("Restart the live session daemon to enable /fork");
  const manager = ctx.sessionManager;
  const source = manager.getSessionFile();
  const entry = manager.getEntry(entryId);
  if (!source || !existsSync(source) || entry?.type !== "message" || entry.message.role !== "user") {
    throw new Error("Cannot find the selected message in a saved session");
  }
  const content = entry.message.content;
  const draft = typeof content === "string" ? content : content.filter(p => p.type === "text").map(p => p.text).join("");
  const target = SessionManager.create(ctx.cwd, manager.getSessionDir(), { parentSession: source });
  const sessionFile = target.getSessionFile();
  if (!sessionFile) throw new Error("Cannot create a fork journal");
  const action: Action = { type: "new", sessionFile, draft };
  if (Buffer.byteLength(JSON.stringify(action)) > limit) throw new Error("Message too large to fork");
  const branch = SessionManager.inMemory(ctx.cwd, undefined, entry.parentId ? manager.getEntries() : undefined);
  if (entry.parentId) branch.createBranchedSession(entry.parentId);
  const entries = [target.getHeader(), ...branch.getEntries()];
  writeFileSync(sessionFile, entries.map(e => JSON.stringify(e) + "\n").join(""), { flag: "wx", mode: 0o600 });
  return action;
}

function redraw(tui: LiveTui, title: () => void) {
  const terminal = tui.terminal as TUI["terminal"] & {
    modifyOtherKeysActive?: boolean; writeProgramStatus?(): void; progressInterval?: unknown;
  };
  let modes = "";
  if (tui.mode === "fullscreen") {
    modes += "\x1b[?1049h\x1b[?7l\x1b[?1000h\x1b[?1002h\x1b[?1004h\x1b[?1006h";
    if (!process.env.TMUX && !process.env.STY && !process.env.ZELLIJ) modes += "\x1b[?1003h";
  }
  if (tui.terminalColorSchemeNotificationsEnabled) modes += "\x1b[?2031h\x1b[?996n";
  modes += terminal.modifyOtherKeysActive ? "\x1b[>4;2m" : "\x1b[=7u";
  terminal.write(`${modes}\x1b[?2004h\x1b[?25l\x1b[2J\x1b[H`);
  terminal.writeProgramStatus?.();
  if (terminal.progressInterval) terminal.setProgress(true);
  title();
  tui.requestRender(true);
}

function bindEditor(ctx: ExtensionContext, tui: LiveTui, send: (action: Action) => void,
  busy: () => boolean, journals: Set<string>, shell: (delta: number) => void) {
  let restore = () => {};
  let closed = false;
  const unsubscribe = ctx.ui.onTerminalInput(data => {
    restore();
    const editor = tui.getFocusedComponent();
    const history = editor?.getSessionList?.();
    if (history) {
      const bindings = getKeybindings();
      const target = editor.renameTargetPath || history.confirmingDeletePath;
      const mutation = target ? bindings.matches(data, "tui.select.confirm") :
        bindings.matches(data, "app.session.rename") || bindings.matches(data, "app.session.delete") ||
        bindings.matches(data, "app.session.deleteNoninvasive");
      const path = mutation && (target || history.getSelectedSessionPath());
      if (path && existsSync(path) && journals.has(realpathSync(path))) {
        history.onError?.("Live session: use /name or /quit in its terminal");
        return { consume: true };
      }
      return;
    }
    if (!editor?.focused || !editor.onCtrlD || !editor.onTranscriptEscape || !editor.onSubmit) return;
    const shortcut = editor.onExtensionShortcut;
    const submit = editor.onSubmit;
    const intercept = (key: string) => {
      if (matchesKey(key, "ctrl+z")) {
        send({ type: "exit" });
        return true;
      }
      const exit = matchesKey(key, "ctrl+d");
      const picker = matchesKey(key, "left") && !tui.hasOverlay() && !editor.isShowingAutocomplete?.()
        && (!editor.mode || editor.mode === "insert");
      if ((exit || picker) && key === data && editor.getText?.() === "" && ctx.ui.getEditorText() === "") {
        send({ type: exit ? "exit" : "picker" });
        return true;
      }
      return shortcut?.call(editor, key) ?? false;
    };
    const onSubmit = async (text: string) => {
      const command = text.trim();
      if (command === "/quit" && busy()) {
        const ok = await ctx.ui.confirm("Quit live session?", "Work is still active. Stop this session and its agents?");
        if (!ok || closed) return;
      }
      if (command === "/quit") send({ type: "picker_on_quit" });
      if (!command.startsWith("!")) return submit.call(editor, text);
      shell(1);
      try {
        await submit.call(editor, text);
      } finally {
        if (!closed) shell(-1);
      }
    };
    editor.onExtensionShortcut = intercept;
    editor.onSubmit = onSubmit;
    restore = () => {
      if (editor.onExtensionShortcut === intercept) editor.onExtensionShortcut = shortcut;
      if (editor.onSubmit === onSubmit) editor.onSubmit = submit;
    };
    queueMicrotask(restore);
  });
  return () => {
    closed = true;
    unsubscribe();
    restore();
  };
}

const secret = Symbol.for("dotfiles.pi.live.worker.token");
const host = process as NodeJS.Process & { [secret]?: string };

export default function worker(pi: ExtensionAPI) {
  const { PI_LIVE_SOCKET: path, PI_LIVE_ID: id, PI_SUBAGENT_CHILD } = process.env;
  const token = process.env.PI_LIVE_TOKEN ?? host[secret];
  if (PI_SUBAGENT_CHILD === "1" || !path || !id || !token) return;
  delete process.env.PI_LIVE_TOKEN;
  Object.defineProperty(host, secret, { value: token, configurable: true });

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    let tui!: LiveTui;
    ctx.ui.setWidget("dotfiles:live", view => {
      tui = view as LiveTui;
      return { render: () => [], invalidate() {} };
    });
    ctx.ui.setWidget("dotfiles:live", undefined);

    let running = !ctx.isIdle(), compacting = false, blocked = false, shells = 0;
    let outcome = "idle", failed = false, firstPrompt = "", answered = false;
    let unread = "";
    let counts: Counts = { agents: 0, waiting: 0 };
    let name = ctx.sessionManager.getSessionName();
    const terminal = tui.terminal;
    const setTitle = terminal.setTitle;
    const title = () => {
      const label = plain(name ?? "", 96) || `Session ${id}`;
      setTitle.call(terminal, ["pi", unread, label].filter(Boolean).join(" · "));
    };
    terminal.setTitle = title;
    title();
    let closed = false, pending = false;
    const journals = new Set<string>();
    let forkLimit = 0;
    const socket = createConnection(path);
    function write(message: object) {
      socket.write(JSON.stringify(message) + "\n");
    }
    write({ type: "worker", id, token });
    function active() {
      return running || compacting || shells > 0 || counts.agents > 0;
    }
    function publish() {
      if (closed || socket.destroyed) return;
      pending = socket.writableNeedDrain;
      if (pending) return;
      const status = blocked || counts.waiting ? "blocked" : active() ? "working" : outcome;
      write({ type: "status", status, ...counts, answered: answered && status === "done",
        title: name, sessionFile: ctx.sessionManager.getSessionFile(),
        parentSession: ctx.sessionManager.getHeader()?.parentSession, name: plain(name || firstPrompt, 80) || `Session ${id}` });
      if (status === "done") answered = false;
    }
    function send(action: Action | (() => Action)) {
      if (!socket.writable || socket.writableNeedDrain) ctx.ui.notify("Live session service unavailable", "error");
      else write(typeof action === "function" ? action() : action);
    }
    socket.on("drain", () => { if (pending) publish(); });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => { if (!closed) ctx.ui.notify("Lost connection to live session service", "error"); });
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", chunk => {
      if (closed) return;
      const lines = (buffer + chunk).split("\n");
      buffer = lines.pop()!;
      if (buffer.length > 1024 * 1024) return socket.destroy();
      for (const line of lines) {
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message?.type === "rename") pi.setSessionName(message.name);
        if (message?.type === "unread") {
          unread = message.count ? "◉ " + message.count : "";
          ctx.ui.setStatus("pi-live:unread", unread || undefined);
          title();
        }
        if (message?.type === "notice") {
          const label = { done: "Done", blocked: "Needs input", error: "Error" }[message.status];
          ctx.ui.notify(`Live · ${label} · ${message.name}`, message.status === "error" ? "error" : "info");
        }
        if (message?.type === "draft") ctx.ui.setEditorText(message.text);
        if (message?.type === "redraw") redraw(tui, title);
        if (message?.type === "journals") {
          if (message.forkLimit) forkLimit = message.forkLimit;
          journals.clear();
          for (const file of message.files) journals.add(file);
        }
      }
    });

    function observe(message: { role: string; content?: unknown }) {
      if (firstPrompt || message.role !== "user") return;
      const content = message.content;
      const text = Array.isArray(content) ? content.find(block => block.type === "text")?.text : content;
      if (typeof text === "string") firstPrompt = plain(text, 80);
    }
    function restoreBranch() {
      firstPrompt = "";
      for (const entry of ctx.sessionManager.getBranch()) {
        if (entry.type === "message") observe(entry.message);
        if (firstPrompt) break;
      }
    }
    restoreBranch();
    let ready = false;
    const stopAgents = watchAgents(pi, ctx, ({ agents, waiting }: Counts) => {
      counts = { agents, waiting };
      if (ready) publish();
    });
    ready = true;
    publish();
    const stopEditor = bindEditor(ctx, tui, send, () => active() || !ctx.isIdle() || ctx.hasPendingMessages(), journals, delta => {
      shells += delta;
      publish();
    });
    const subscriptions = [
      pi.on("session_before_fork", event => {
        if (event.position !== "before") return;
        try {
          send(() => fork(ctx, event.entryId, forkLimit));
        } catch (error) {
          ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
        }
        return { cancel: true };
      }),
      pi.on("session_before_switch", event => {
        if (event.reason === "new") send({ type: "new" });
        else if (event.targetSessionFile) {
          if (!existsSync(event.targetSessionFile)) return;
          send({ type: "new", sessionFile: event.targetSessionFile });
        }
        return { cancel: true };
      }),
      pi.on("session_tree", () => { restoreBranch(); publish(); }),
      pi.on("session_info_changed", event => { name = event.name; title(); publish(); }),
      pi.on("agent_start", () => { running = true; failed = answered = false; publish(); }),
      pi.on("message_end", ({ message }) => {
        if (message.role === "assistant") failed = message.stopReason === "error";
        if (message.role === "user" && !firstPrompt) {
          observe(message);
          publish();
        }
      }),
      pi.on("agent_settled", event => {
        running = false;
        outcome = event.aborted ? "idle" : failed ? "error" : "done";
        answered = outcome === "done";
        publish();
      }),
      pi.on("session_before_compact", () => { compacting = true; publish(); }),
      pi.on("session_compact", () => { compacting = false; publish(); }),
      pi.on("session_compact_failed", event => {
        compacting = false;
        if (!event.aborted && !event.willRetry) outcome = "error";
        publish();
      }),
      pi.on("ui_prompt_start", () => { blocked = true; publish(); }),
      pi.on("ui_prompt_end", () => { blocked = false; publish(); }),
      pi.on("session_shutdown", event => {
        closed = true;
        socket.destroy();
        terminal.setTitle = setTitle;
        stopEditor();
        stopAgents();
        for (const unsubscribe of subscriptions) unsubscribe();
        if (event.reason === "quit") delete host[secret];
      }),
    ];
  });
}
