import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { formatProgramStatus } from "@earendil-works/pi-tui";
import type { Socket } from "node:net";
import { createInterface } from "node:readline";
import { createPicker } from "./picker.mjs";
import { openDaemon, workerEnvironment } from "./transport.mjs";

const reset = "\x1b[?2026l\x1b[0m\x1b[?1006l\x1b[?1004l\x1b[?1003l\x1b[?1002l\x1b[?1000l" +
  "\x1b[?2031l\x1b[?2004l\x1b[>4;0m\x1b[<u\x1b[?7h\x1b[?25h\x1b[?1049l\x1b]9;4;0\x07";

function notice(id: string, status: "error" | "blocked" | "clear", name?: string) {
  const report = formatProgramStatus({ state: status, app: "pi", message: name,
    kind: status === "blocked" ? "question" : undefined });
  process.stdout.write(report.replace("7501;", `7501;id=live-${id}:`));
}

export default function liveClient(pi: ExtensionAPI) {
  pi.on("session_start", async (_, ctx) => {
    if (!ctx.hasUI) return;
    await ctx.ui.custom<void>((tui, theme) => {
      const { stdin, stdout } = process;
      const abort = new AbortController();
      async function close() {
        const attached = !!active;
        picker.dispose();
        if (!attached) {
          await tui.terminal.drainInput(500);
          tui.stop({ preserveScreen: true });
        }
        stdout.write("", () => process.exit(0));
      }
      const notices = new Set<string>();
      let socket: Socket | undefined;
      let active: string | undefined;
      let generation: number;
      let first = true;
      let pending = false;
      let latest;
      const size = () => ({ cols: stdout.columns, rows: stdout.rows });

      function send(message) {
        if (!socket?.writable || abort.signal.aborted) return;
        if (message.type === "new" || message.type === "attach") {
          if (pending) return;
          pending = true;
        }
        if (!socket.write(JSON.stringify(message) + "\n") && active) stdin.pause();
      }

      const picker = createPicker({ tui, theme, send, close });
      const render = picker.render;
      picker.render = width => first ? ["Connecting…".slice(0, width)] : render(width);
      const input = (data: string) => send({ type: "input", id: active, generation, data: Buffer.from(data).toString("base64") });
      const resize = () => send({ type: "resize", ...size() });
      const restore = () => {
        if (!active) return;
        active = undefined;
        stdin.off("data", input);
        stdin.pause();
        stdin.setRawMode(false);
        stdout.write(reset + formatProgramStatus({ state: "clear" }));
      };
      function showPicker(origin?: string) {
        if (active) {
          restore();
          tui.start();
        }
        ctx.ui.setTitle("π - Live sessions");
        if (latest) picker.update(latest);
        picker.select(origin);
        tui.requestRender(true);
      }
      function receive(message) {
        switch (message.type) {
          case "list":
            latest = message;
            for (const id of notices) {
              if (!message.rows.some(row => row.id === id && !row.attached && ["blocked", "error"].includes(row.status))) {
                notice(id, "clear");
                notices.delete(id);
              }
            }
            if (!active) picker.update(message);
            if (first) {
              first = false;
              if (!message.rows.some(row => row.project === message.project)) send({ type: "new" });
            }
            break;
          case "notice":
            notice(message.id, message.status, message.name);
            notices.add(message.id);
            break;
          case "attached":
            pending = false;
            if (active) restore();
            else tui.stop({ preserveScreen: true });
            active = message.id;
            generation = message.generation;
            if (message.reconnect) stdout.write("\x1b[>7u");
            stdin.setRawMode(true);
            stdin.on("data", input);
            stdin.resume();
            break;
          case "output":
            if (active && !stdout.write(Buffer.from(message.data, "base64"))) socket?.pause();
            break;
          case "detached":
            if (message.id !== active) break;
            if (message.reason === "exit") return close();
            showPicker(message.reason === "picker" ? message.id : undefined);
            if (message.reason === "taken") picker.error("Control transferred to another terminal");
            break;
          case "confirm":
            pending = false;
            picker.confirm(message.id);
            break;
          case "error":
            pending = false;
            picker.error(message.message);
            break;
        }
      }
      function fail(error: Error) {
        if (abort.signal.aborted) return;
        if (active) showPicker();
        first = false;
        picker.select(undefined);
        picker.error(error.message + " · Esc to close");
        abort.abort();
        socket?.destroy();
      }
      const drain = () => socket?.resume();
      const dispose = picker.dispose;
      picker.dispose = () => {
        abort.abort();
        socket?.destroy();
        stdout.off("resize", resize);
        stdout.off("drain", drain);
        process.off("exit", restore);
        for (const id of notices) notice(id, "clear");
        restore();
        dispose();
      };
      ctx.ui.setTitle("π - Live sessions");
      process.once("exit", restore);
      stdout.on("resize", resize);
      stdout.on("drain", drain);
      openDaemon(abort.signal).then(connection => {
        if (abort.signal.aborted) return connection.destroy();
        socket = connection;
        connection.on("error", fail);
        connection.once("close", () => fail(new Error("Live session daemon disconnected")));
        connection.on("drain", () => { if (active) stdin.resume(); });
        createInterface({ input: connection, terminal: false }).on("error", fail).on("line", line => {
          if (!abort.signal.aborted) receive(JSON.parse(line));
        });
        send({ type: "hello", cwd: process.cwd(), env: workerEnvironment(process.env), ...size() });
      }).catch(fail);
      return picker;
    }, { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", anchor: "top-left" } });
  });
}
