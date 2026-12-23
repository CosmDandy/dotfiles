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
  status: "idle", agents: 0, waiting: 0, unread: false, pinned: false, attached: false, ...fields,
});
const solarized = variant => loadThemeFromPath(fileURLToPath(new URL(`../../themes/solarized-${variant}.json`, import.meta.url)), "truecolor");

function fixture(rows, theme = solarized("dark"), loadHistory = async () => {}) {
  const sent = [];
  const tui = { terminal: { rows: 24 }, requestRender() {} };
  const picker = createPicker({ tui, theme, send: m => sent.push(m), loadHistory, close: () => sent.push("close") });
  const update = rows => picker.update({ project, rows, unread: rows.filter(r => r.unread).length });
  update(rows);
  return {
    picker, sent, update, tui,
    keys: (...keys) => keys.forEach(picker.handleInput),
    screen: (width = 95) => picker.render(width).map(stripTerminalSequences).join("\n"),
  };
}

const saved = (name, root = project) => ({ name, project: root, cwd: root, updated: Date.now(), sessionFile: `/${name}.jsonl` });

test("launch focuses attention without moving a pin; local and global counts follow scope", () => {
  const rows = [row("pin", { pinned: true, status: "done" }), row("oops", { status: "error" }),
    row("answer", { unread: true, status: "done" }), row("question", { status: "blocked" }),
    row("elsewhere", { unread: true, status: "done", project: "/sandbox" })];
  const { picker, keys, screen, update } = fixture(rows);
  assert.match(screen(), /main  ◉ 1.*Tab All projects  ◉ 2[\s\S]*pin 󰐃.*\n.*› question.*Needs input/);
  keys("\t");
  assert.match(screen(), /All projects  ◉ 2.*Tab main  ◉ 1[\s\S]*elsewhere +sandbox +◉ Unread/);
  keys("\t", "\x1b[A");
  update(rows);
  assert.match(screen(), /› pin/);
  update(rows.filter(r => r.id !== "question"));
  picker.select(undefined);
  assert.match(screen(), /› oops/);
  update(rows.filter(r => r.status === "done"));
  picker.select(undefined);
  assert.match(screen(), /› answer/);
  picker.select("pin");
  assert.match(screen(), /› pin/);
});

test("empty board starts explicitly and offers three distinct recent sessions in the project", async () => {
  const entries = [saved("outside", "/sandbox"), ...["one", "one", "two", "three", "four"].map(name => saved(name))];
  const { screen, keys, sent, tui } = fixture([], undefined, async (_, publish) => publish(entries));
  await Promise.resolve();
  assert.deepEqual(sent, []);
  assert.match(screen(), /› \+  New session.*Ctrl\+N[\s\S]*Recent[\s\S]*one.*\n.*two.*\n.*three/);
  assert.doesNotMatch(screen(), /outside|four|↵ Open/);
  assert.match(screen().split("\n").at(-1), /↵ Start.*Alt\+S History/);
  keys("\x1b[B");
  assert.match(screen(), /› +one/);
  assert.match(screen().split("\n").at(-1), /↵ Resume/);
  tui.terminal.rows = 4;
  keys("\x1b[B", "\x1b[B");
  assert.match(screen(46), /› +three.*\n.*↵ Resume/);
  keys("\r");
  assert.deepEqual(sent, [{ type: "new", sessionFile: "/three.jsonl" }]);
});

test("one query searches live and saved, and history preserves scope, filter and selection on return", async () => {
  let calls = 0;
  const { screen, keys, sent, update } = fixture([row("rex live", { sessionFile: "/duplicate.jsonl" })], undefined,
    async (_, publish) => {
      calls++;
      publish([saved("duplicate"), saved("rex archived"), saved("foreign", "/other")]);
    });
  assert.equal(calls, 0);
  keys("rex");
  await Promise.resolve();
  assert.match(screen(), /› rex live.*\n.*rex archived.*Saved/);
  keys("\x1b[B", "\x1bs");
  assert.match(screen(), /main  \/ History[\s\S]*› rex archived/);
  assert.doesNotMatch(screen(), /duplicate|foreign|rex live|delete/);
  keys("\t");
  assert.match(screen(), /foreign +other/);
  keys("\x18", "\x12", "\x10");
  assert.match(screen(), /read-only/);
  assert.deepEqual(sent, []);
  keys("\x1b");
  assert.match(screen(), /main  \/ rex[\s\S]*› rex archived.*Saved/);
  update([row("rex live", { sessionFile: "/duplicate.jsonl" }), row("rex archived", { sessionFile: "/rex archived.jsonl" })]);
  assert.doesNotMatch(screen(), /Saved/);
  keys("\x1b", "\x1bs");
  assert.match(screen(), /No saved sessions/);
  keys("\x0e");
  assert.deepEqual(sent, [{ type: "new" }]);
  assert.equal(calls, 1);
});

test("delayed history never steals focus, survives reordering and cannot publish after cancellation", async () => {
  const loads = [];
  const { picker, screen, keys, sent } = fixture([row("live")], undefined, (signal, publish) => {
    const { promise, resolve } = Promise.withResolvers();
    loads.push({ signal, publish, resolve });
    return promise;
  });
  keys("\x1bs", "\r");
  assert.match(screen(), /Loading history/);
  assert.deepEqual(sent, []);
  loads[0].publish([saved("chosen")]);
  loads[0].publish([saved("latest"), saved("chosen")]);
  assert.match(screen(), /latest.*\n.*› chosen/);
  keys("\x1b");
  assert.ok(loads[0].signal.aborted);
  keys("\x1bs");
  loads[0].publish([saved("stale")]);
  loads[0].resolve();
  loads[1].publish([saved("correct")]);
  loads[1].resolve();
  await Promise.resolve();
  assert.doesNotMatch(screen(), /Loading|stale|chosen/);
  keys("\r");
  assert.deepEqual(sent, [{ type: "new", sessionFile: "/correct.jsonl" }]);
  picker.hide();
  assert.ok(loads[1].signal.aborted);
});

test("board uses one column per side and preserves the footer margins", () => {
  const { screen, keys } = fixture([row("login", { updated: Date.now() })]);
  for (const width of [46, 48, 82, 110]) {
    const lines = screen(width).split("\n");
    assert.match(lines[0], /^ main +Tab All(?: projects)? $/);
    assert.match(lines[2], /^ › login .*\d+s $/);
    const margin = width >= 48 ? "   " : " ";
    assert.ok(lines.at(-1).startsWith(margin + "↵ Open"));
    assert.ok(lines.at(-1).endsWith("? Keys" + margin));
  }
  keys("?");
  assert.match(screen().split("\n").at(-1), /^   Esc Back/);
});

test("footer stays on the last row in each view; inline rename keeps a single cursor", async () => {
  const { picker, tui, screen, keys } = fixture([row("devpod startup", { agents: 2, status: "working" }), row("devpod shell")],
    undefined, async (_, publish) => publish([saved("archived")]));
  picker.focused = true;
  for (const [command, hint] of [["", "↵ Open"], ["\t", "↵ Open"], ["devpod", "Esc Clear"], ["\x12", "↵ Save"],
    ["\x1b", "Esc Clear"], ["\x1bs", "↵ Resume"], ["?", "Esc Back"]]) {
    if (command) keys(command);
    await Promise.resolve();
    for (const [width, height] of [[46, 14], [82, 17], [110, 26]]) {
      tui.terminal.rows = height;
      const lines = screen(width).split("\n");
      assert.equal(lines.length, height);
      assert.ok(lines.at(-1).includes(hint), lines.at(-1));
      assert.ok(lines.slice(0, -1).every(line => !line.includes(hint)));
      if (command === "\t") assert.match(screen(width), /devpod startup +main/);
      if (command === "\x12") {
        assert.match(screen(width), /devpod shell/);
        assert.equal(picker.render(width).join("").split(CURSOR_MARKER).length, 2);
      }
    }
  }
});

test("priority groups, agent state and stable selection across updates, projects and worktrees", () => {
  const rows = [row("rest"), row("run", { status: "working" }), row("oops", { status: "error" }),
    row("help", { cwd: "/git/tree", agents: 3, waiting: 2, pinned: true, attached: true }), row("other", { project: "/other" })];
  const { screen, keys, sent, update } = fixture(rows);
  assert.match(screen(), /› help 󰐃.*\? Needs input.*2 waiting.*\n.*oops.*! Error.*\n.*run.*● Working.*\n.*rest.*○ Idle/);
  assert.doesNotMatch(screen(), /other/);
  keys("\x1b[B", "\t");
  assert.match(screen(), /All projects.*\n[\s\S]*other/);
  update([...rows.filter(r => r.id !== "oops"), row("oops", { status: "done", updated: 1 })]);
  assert.match(screen(), /run.*● Working.*\n.*› oops.*✓ Done/);
  keys("\x1b[9u", "\x1b[C");
  assert.doesNotMatch(screen(), /other/);
  assert.deepEqual(sent, [{ type: "attach", id: "oops" }]);
});

test("ready sessions move above work without changing the removal target", () => {
  const busy = row("busy", { status: "working" });
  const other = row("other");
  const { screen, keys, sent, update } = fixture([busy, other]);
  keys("\x18");
  assert.match(screen(), /Remove\?.*\n.*busy[\s\S]*Saved history/);
  keys("\x1b");
  update([busy, { ...other, status: "done", unread: true }]);
  assert.match(screen(), /other.*◉ Unread.*\n.*› busy.*● Working/);
  keys("\x18");
  update([busy, other]);
  keys("y");
  assert.deepEqual(sent, [{ type: "close", id: "busy" }]);
});

test("background notice names the task without changing selection and clears on resume", () => {
  const a = row("active", { pinned: true });
  const b = row("background", { status: "done" });
  const { picker, screen, update } = fixture([a, b]);
  picker.notify({ ...b, name: "fix login" });
  assert.match(screen(), /✓ Done · fix login[\s\S]*› active.*○ Idle/);
  update([a, { ...b, status: "working" }]);
  assert.doesNotMatch(screen(), /fix login/);
});

test("fork labels follow live parents without changing priority or selection", () => {
  const parent = row("parent", { sessionFile: "/a" });
  const child = row("branch", { sessionFile: "/b", parentSession: "/a", status: "working" });
  const leaf = row("leaf", { sessionFile: "/c", parentSession: "/b", status: "blocked" });
  const { screen, update, keys, sent } = fixture([parent, child, leaf]);
  assert.match(screen(), /› leaf.*\? Needs input.*↳ branch.*\n.*branch.*● Working.*↳ parent.*\n.*parent.*○ Idle/);
  keys("\x1b[B");
  update([{ ...parent, name: "renamed" }, child, leaf]);
  assert.match(screen(), /› branch.*● Working.*↳ renamed/);
  update([child, leaf]);
  assert.doesNotMatch(screen(), /↳ renamed/);
  assert.match(screen(), /leaf.*↳ branch/);
  keys("\r");
  assert.deepEqual(sent, [{ type: "attach", id: "branch" }]);
});

test("native filter, paste, grapheme backspace, Kitty events and empty matches", async () => {
  const { picker, keys, sent, screen } = fixture([row("aaa"), row("Zulu 🦋")]);
  picker.focused = true;
  assert.ok(!picker.render(70).join("").includes(CURSOR_MARKER));
  keys("\x1b[122u", "\x1b[200~UL🦋\x1b[201~", "\r");
  await Promise.resolve();
  assert.match(screen(), /No matches/);
  keys("\x7f");
  assert.ok(picker.render(70).join("").includes(CURSOR_MARKER));
  assert.match(screen(), /› Zulu.*○ Idle/);
  assert.deepEqual(sent, []);
  keys("\x1b[13u", "\x15", "\x1b[A", "\r");
  assert.deepEqual(sent, [{ type: "attach", id: "Zulu 🦋" }, { type: "attach", id: "aaa" }]);
});

test("origin determines checkout and escape even after filtering; empty scope can launch", () => {
  const { picker, keys, sent } = fixture([row("one"), row("two", { cwd: "/tree" })]);
  picker.select("two");
  keys("\x10", "one", "\x1bs", "\x1b[110;5u", "\x1b[110;5:2u", "\x14", "\x1b", "\x1b", "\x1b");
  assert.deepEqual(sent, [
    { type: "pin", id: "two" }, { type: "new", cwd: "/tree" }, { type: "new", cwd: "/tree", worktree: true },
    { type: "attach", id: "two" },
  ]);
  picker.select(undefined);
  keys("\x1b");
  assert.equal(sent.at(-1), "close");
  const empty = fixture([]);
  empty.keys("\r", "\x10", "\x0e", "\x04");
  assert.deepEqual(empty.sent, [{ type: "new" }, { type: "new" }, "close"]);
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

test("short screens keep explicit takeover controls; closed targets cannot be approved", () => {
  const { picker, tui, keys, screen, update, sent } = fixture([row("local"), row("remote", { project: "/other" })]);
  tui.terminal.rows = 7;
  picker.select("remote");
  assert.match(screen(22), /remote/);
  picker.confirm("remote");
  assert.match(screen(22), /Y\/N Take over\?\s+remote/);
  keys("n");
  assert.match(screen(22), /› remote/);
  picker.confirm("remote");
  update([row("local")]);
  assert.match(screen(22), /Session closed/);
  keys("y");
  assert.deepEqual(sent, []);
});

test("compact hints, full shortcuts and rename keep selection across reordering", () => {
  const a = row("one"), b = row("two");
  const { picker, keys, screen, update, sent } = fixture([a, b]);
  picker.focused = true;
  assert.match(screen(), /Ctrl\+N New.*Alt\+S History.*\? Keys/);
  assert.doesNotMatch(screen(), /Ctrl\+P|Ctrl\+X|Ctrl\+O|│/);
  keys("?");
  assert.match(screen(), /Shortcuts[\s\S]*Ctrl\+T[\s\S]*Ctrl\+P[\s\S]*Ctrl\+R[\s\S]*Ctrl\+X/);
  keys("\x1b", "\x12");
  assert.match(screen(), /› one.*○ Idle[\s\S]*two.*○ Idle[\s\S]*↵ Save.*Esc Cancel/);
  assert.equal(picker.render(95).join("").split(CURSOR_MARKER).length, 2);
  keys("\x15", "\r");
  assert.match(screen(), /1–80/);
  update([a, { ...b, pinned: true }]);
  keys("\x1b[200~new name\x1b[201~", "\r");
  keys("\x12", "\x1b");
  assert.deepEqual(sent, [{ type: "rename", id: "one", name: "new name" }]);
  keys("\x12");
  update([b]);
  assert.match(screen(), /Session closed/);
});

test("paged help preserves the filter and attached sessions reject edits", () => {
  const { keys, tui, screen, sent } = fixture([row("local"), row("remote", { attached: true })]);
  tui.terminal.rows = 7;
  keys("rem", "?");
  assert.match(screen(), /Shortcuts/);
  keys("\x1b[6~");
  assert.match(screen(), /Ctrl\+R/);
  keys("\x1b[6~");
  assert.match(screen(), /Ctrl\+D/);
  keys("?", "\x12");
  assert.match(screen(), /another terminal[\s\S]*› remote/);
  assert.doesNotMatch(screen(), /local/);
  assert.deepEqual(sent, []);
});

test("unread count, pin, elapsed times and a muted read result", t => {
  const now = 1_000_000_000;
  t.mock.method(Date, "now", () => now);
  const theme = solarized("dark");
  const { picker, screen } = fixture([
    row("build", { status: "working", updated: now - 11_000 }),
    row("seen", { status: "done", updated: now - 3 * 86400_000 }),
    row("ready", { status: "done", updated: now - 120_000, unread: true, pinned: true }),
  ], theme);
  assert.match(screen(), /main  ◉ 1.*Tab All projects  ◉ 1[\s\S]*› ready 󰐃.*◉ Unread +2m *\n.*build.*● Working +11s *\n.*seen.*✓ Done +3d/);
  assert.doesNotMatch(screen(), /▎/);
  const lines = picker.render(95);
  assert.ok(lines.some(line => line.includes(theme.fg("dim", "seen"))));
  assert.ok(lines.some(line => line.includes(theme.fg("thinkingMedium", "Working"))));
});

test("a new operation does not hide an unread answer or break search", () => {
  const { screen, keys } = fixture([row("active", { status: "working", unread: true }), row("other")]);
  keys("unread");
  assert.match(screen(), /› active.*● ◉ Working/);
  assert.doesNotMatch(screen(), /other/);
});

test("full-screen bounds, safe external text and native themes across resize and paging", () => {
  const unsafe = "界👩‍💻é\x1b]0;title\x07\x1b[2J\r\n\u202e";
  const rows = Array.from({ length: 60 }, (_, i) => row(`item${100 + i}`, { branch: unsafe, name: `item${100 + i}${unsafe}` }));
  for (const variant of ["dark", "light"]) {
    const { picker, tui, keys, screen } = fixture(rows, solarized(variant));
    screen();
    keys("\x1b[6~");
    assert.match(screen(), /› item120/);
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
    assert.doesNotMatch(screen(), /› item120/);
  }
});
