import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const base = pathToFileURL(`${process.env.PI_TEST_MODULES}/@earendil-works/`);
const native = new URL("pi-tui/dist/index.js", base);
const { visibleWidth, stripTerminalSequences, CURSOR_MARKER } = await import(native);
const { loadThemeFromPath } = await import(new URL("pi-coding-agent/dist/modes/interactive/theme/theme.js", base));
const { createJiti } = await import(new URL("pi-coding-agent/dist/core/extensions/jiti-loader.js", base));
const loader = createJiti(import.meta.url, { moduleCache: false, alias: { "@earendil-works/pi-tui": fileURLToPath(native) } });
const { createPicker } = await loader.import("../picker.mjs");

const project = "/git/main";
const row = (id, fields = {}) => ({
  id, name: id, project, branch: "develop", cwd: project, pid: 123, updated: 100,
  status: "idle", agents: 0, waiting: 0, preview: "Private snippet", pinned: false, attached: false, ...fields,
});
const solarized = variant => loadThemeFromPath(fileURLToPath(new URL(`../../themes/solarized-${variant}.json`, import.meta.url)), "truecolor");

function fixture(rows, theme = solarized("dark")) {
  const sent = [];
  const tui = { terminal: { rows: 24 }, requestRender() {} };
  const picker = createPicker({ tui, theme, send: m => sent.push(m), close: () => sent.push("close") });
  const update = rows => picker.update({ project, rows });
  update(rows);
  return {
    picker, sent, update, tui,
    keys: (...keys) => keys.forEach(picker.handleInput),
    screen: (width = 95) => picker.render(width).map(stripTerminalSequences).join("\n"),
  };
}

test("priority groups, agent state and stable selection across updates, projects and worktrees", () => {
  const rows = [row("rest"), row("run", { status: "working" }), row("oops", { status: "error" }),
    row("help", { cwd: "/git/tree", agents: 3, waiting: 2, pinned: true, attached: true }), row("other", { project: "/other" })];
  const { screen, keys, sent, update } = fixture(rows);
  assert.match(screen(), /› Waiting +help.*3 agents · 2 waiting · pinned · attached\s+Error +oops.*\s+Working +run.*\s+Idle +rest/);
  assert.doesNotMatch(screen(), /other/);
  keys("\x1b[B", "\t");
  assert.match(screen(), /All projects.*\n[\s\S]*other/);
  update([...rows.filter(r => r.id !== "oops"), row("oops", { status: "done", updated: 1 })]);
  assert.match(screen(), /› Done +oops/);
  keys("\x1b[9u", "\x1b[C");
  assert.doesNotMatch(screen(), /other/);
  assert.deepEqual(sent, [{ type: "attach", id: "oops" }]);
});

test("native filter, paste, grapheme backspace, Kitty events, preview and empty matches", () => {
  const { picker, keys, sent, screen } = fixture([row("aaa"), row("Zulu 🦋")]);
  picker.focused = true;
  assert.ok(picker.render(70).join("").includes(CURSOR_MARKER));
  keys("\x1b[122u", "\x1b[200~UL🦋\x1b[201~", "\r");
  assert.match(screen(), /No matches/);
  keys("\x7f");
  assert.match(screen(), /› Idle +Zulu/);
  assert.doesNotMatch(screen(), /Private snippet/);
  keys("\x1b[111;5u", "\x1b[111;5:3u");
  assert.match(screen(), /Preview · Private snippet/);
  assert.deepEqual(sent, []);
  keys("\x1b[13u", "\x15", "\x1b[A", "\r");
  assert.deepEqual(sent, [{ type: "attach", id: "Zulu 🦋" }, { type: "attach", id: "aaa" }]);
});

test("origin determines checkout and escape even after filtering; empty scope can launch", () => {
  const { picker, keys, sent } = fixture([row("one"), row("two", { cwd: "/tree" })]);
  picker.select("two");
  keys("\x10", "one", "\x1b[110;5u", "\x1b[110;5:2u", "\x14", "\x1b");
  assert.deepEqual(sent, [
    { type: "pin", id: "two" }, { type: "new", cwd: "/tree" }, { type: "new", cwd: "/tree", worktree: true },
    { type: "attach", id: "two" },
  ]);
  picker.select(undefined);
  keys("\x1b");
  assert.equal(sent.at(-1), "close");
  const empty = fixture([]);
  empty.keys("\r", "\x10", "\x0e", "\x04");
  assert.deepEqual(empty.sent, [{ type: "new" }, "close"]);
});

test("only explicit approval takes over the prompted id; errors and disposal prevent stale actions", () => {
  const { picker, update, screen, keys, sent } = fixture([row("start"), row("busy", { attached: true })]);
  picker.confirm("busy");
  assert.match(screen(), /Take over\?.*\n.*busy/);
  keys("\r", "\x0e", "\x1b[B", "\x1b");
  assert.deepEqual(sent, []);
  picker.confirm("busy");
  update([row("first"), row("busy", { attached: true })]);
  keys("\x1b[121u");
  picker.confirm("busy");
  picker.error("Denied\x1b[2J\n\x07");
  assert.match(screen(), /! Denied/);
  assert.doesNotMatch(picker.render(72)[0], /\x1b\[2J|\n|\x07/);
  picker.dispose();
  keys("y", "\x0e", "\x1b");
  assert.deepEqual(sent, [{ type: "attach", id: "busy", force: true }]);
});

test("short screens keep previews and explicit takeover controls; closed targets cannot be approved", () => {
  const { picker, tui, keys, screen, update, sent } = fixture([row("local"), row("remote", { project: "/other" })]);
  tui.terminal.rows = 7;
  picker.select("remote");
  keys("\x0f");
  assert.match(screen(22), /Preview · Private/);
  picker.confirm("remote");
  assert.match(screen(22), /Y\/N Take over\?\s+remote/);
  keys("n");
  assert.match(screen(22), /› Idle +remote/);
  picker.confirm("remote");
  update([row("local")]);
  assert.match(screen(22), /Session closed/);
  keys("y");
  assert.deepEqual(sent, []);
});

test("full-screen bounds, safe external text and native themes across resize and paging", () => {
  const unsafe = "界👩‍💻é\x1b]0;title\x07\x1b[2J\r\n\u202e";
  const rows = Array.from({ length: 60 }, (_, i) => row(`item${100 + i}`, { branch: unsafe, preview: unsafe.repeat(8), name: `item${100 + i}${unsafe}` }));
  for (const variant of ["dark", "light"]) {
    const { picker, tui, keys, screen } = fixture(rows, solarized(variant));
    screen();
    keys("\x1b[6~");
    assert.match(screen(), /› Idle +item117/);
    keys("\x1b[200~\x1b[2J\x1b[201~", "\x0f");
    for (const height of [1, 3, 7, 16, 40]) {
      tui.terminal.rows = height;
      for (const width of [1, 2, 8, 17, 26, 34, 60, 120]) {
        picker.invalidate();
        const lines = picker.render(width);
        assert.equal(lines.length, height);
        for (const line of lines) {
          assert.ok(visibleWidth(line) <= width, `${width}: ${JSON.stringify(line)}`);
          assert.doesNotMatch(line, /\x1b\[2J|\x1b\]0;|[\r\n\u202e]/);
        }
      }
    }
    keys("\x1b[6~");
    assert.doesNotMatch(screen(), /› Idle +item117/);
  }
});
