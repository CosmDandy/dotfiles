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
  const sent = [], previews = [];
  const tui = { terminal: { rows: 24 }, requestRender() {} };
  const picker = createPicker({ tui, theme, send: m => (m.type === "preview" ? previews : sent).push(m), close: () => sent.push("close") });
  const update = rows => picker.update({ project, rows });
  update(rows);
  return {
    picker, sent, previews, update, tui,
    keys: (...keys) => keys.forEach(picker.handleInput),
    screen: (width = 95) => picker.render(width).map(stripTerminalSequences).join("\n"),
  };
}

test("priority groups, agent state and stable selection across updates, projects and worktrees", () => {
  const rows = [row("rest"), row("run", { status: "working" }), row("oops", { status: "error" }),
    row("help", { cwd: "/git/tree", agents: 3, waiting: 2, pinned: true, attached: true }), row("other", { project: "/other" })];
  const { screen, keys, sent, update } = fixture(rows);
  assert.match(screen(), /▎› \? help.*2 waiting.*\n.*──.*\n.*! oops.*\n.*● run.*\n.*○ rest/);
  assert.doesNotMatch(screen(), /other/);
  keys("\x1b[B", "\t");
  assert.match(screen(), /All projects.*\n[\s\S]*other/);
  update([...rows.filter(r => r.id !== "oops"), row("oops", { status: "done", updated: 1 })]);
  assert.match(screen(), /› ✓ oops.*\n.*● run/);
  keys("\x1b[9u", "\x1b[C");
  assert.doesNotMatch(screen(), /other/);
  assert.deepEqual(sent, [{ type: "attach", id: "oops" }]);
});

test("fork labels follow live parents without changing priority or selection", () => {
  const parent = row("parent", { sessionFile: "/a" });
  const child = row("branch", { sessionFile: "/b", parentSession: "/a", status: "working" });
  const leaf = row("leaf", { sessionFile: "/c", parentSession: "/b", status: "blocked" });
  const { screen, update, keys, sent } = fixture([parent, child, leaf]);
  assert.match(screen(), /› \? leaf.*↳ branch.*\n.*● branch.*↳ parent.*\n.*○ parent/);
  keys("\x1b[B");
  update([{ ...parent, name: "renamed" }, child, leaf]);
  assert.match(screen(), /› ● branch.*↳ renamed/);
  update([child, leaf]);
  assert.doesNotMatch(screen(), /from renamed/);
  assert.match(screen(), /leaf.*↳ branch/);
  keys("\r");
  assert.deepEqual(sent, [{ type: "attach", id: "branch" }]);
});

test("native filter, paste, grapheme backspace, Kitty events, preview and empty matches", () => {
  const { picker, keys, sent, screen } = fixture([row("aaa"), row("Zulu 🦋")]);
  picker.focused = true;
  assert.ok(!picker.render(70).join("").includes(CURSOR_MARKER));
  keys("\x1b[122u", "\x1b[200~UL🦋\x1b[201~", "\r");
  assert.match(screen(), /No matches/);
  keys("\x7f");
  assert.ok(picker.render(70).join("").includes(CURSOR_MARKER));
  assert.match(screen(), /› ○ Zulu/);
  assert.doesNotMatch(screen(), /Private snippet/);
  keys("\x1b[111;5u", "\x1b[111;5:3u");
  assert.doesNotMatch(screen(), /│/);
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

test("Ctrl+C leaves a takeover prompt without attaching", () => {
  const { picker, keys, sent } = fixture([row("busy", { attached: true })]);
  picker.confirm("busy");
  keys("\x03");
  assert.deepEqual(sent, ["close"]);
});

test("short screens keep previews and explicit takeover controls; closed targets cannot be approved", () => {
  const { picker, tui, keys, screen, update, sent } = fixture([row("local"), row("remote", { project: "/other" })]);
  tui.terminal.rows = 7;
  picker.select("remote");
  picker.preview({ id: "remote", messages: [{ role: "user", text: "Private snippet" }] });
  assert.match(screen(22), /Private snippet/);
  picker.confirm("remote");
  assert.match(screen(22), /Y\/N Take over\?\s+remote/);
  keys("n");
  assert.match(screen(22), /› ○ remote/);
  picker.confirm("remote");
  update([row("local")]);
  assert.match(screen(22), /Session closed/);
  keys("y");
  assert.deepEqual(sent, []);
});

test("preview follows selection without attaching, ignores stale replies and stacks on narrow screens", () => {
  const { picker, keys, screen, previews, sent } = fixture([row("a"), row("b", { attached: true })]);
  keys("\x1b[B");
  assert.deepEqual(previews.map(m => m.id), ["a", "b"]);
  picker.preview({ id: "b", messages: [{ role: "user", text: "Please check" }, { role: "assistant", text: "Checking" }], activity: "Running read" });
  picker.preview({ id: "a", activity: "Stale" });
  assert.match(screen(), /Live sessions[\s\S]*│ You[\s\S]*│ Please check[\s\S]*│ Assistant[\s\S]*│ Checking[\s\S]*Running read/);
  assert.doesNotMatch(screen(), /Stale/);
  assert.match(screen(58), /› ○ b.*\n.*──[\s\S]*Please check[\s\S]*Checking/);
  assert.doesNotMatch(screen(58), /│/);
  keys("\x0f");
  assert.equal(previews.at(-1).id, undefined);
  assert.doesNotMatch(screen(), /Checking/);
  assert.deepEqual(sent, []);
});

test("full-screen bounds, safe external text and native themes across resize and paging", () => {
  const unsafe = "界👩‍💻é\x1b]0;title\x07\x1b[2J\r\n\u202e";
  const rows = Array.from({ length: 60 }, (_, i) => row(`item${100 + i}`, { branch: unsafe, preview: unsafe.repeat(8), name: `item${100 + i}${unsafe}` }));
  for (const variant of ["dark", "light"]) {
    const { picker, tui, keys, screen } = fixture(rows, solarized(variant));
    screen();
    keys("\x1b[6~");
    assert.match(screen(), /› ○ item120/);
    picker.preview({ id: "item120", activity: unsafe, messages: [{ role: "assistant", text: unsafe.repeat(8) }] });
    keys("\x1b[200~\x1b[2J\x1b[201~");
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
    assert.doesNotMatch(screen(), /› ○ item120/);
  }
});
