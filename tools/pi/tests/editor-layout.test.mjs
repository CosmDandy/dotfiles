import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const install = join(homedir(), ".pi", "agent", "install");
const modules = process.env.PI_TEST_MODULES ?? join(install, "releases",
  readFileSync(join(install, "current-version"), "utf8").trim(), "node_modules");
const { Editor } = await import(pathToFileURL(join(modules, "@earendil-works/pi-tui/dist/components/editor.js")));

function editor() {
  const instance = new Editor({ terminal: { rows: 24 }, requestRender() {} }, { borderColor: text => text });
  instance.focused = true;
  return instance;
}

function compareEditors() {
  const cached = editor();
  const fresh = editor();
  return (width, change = () => {}) => {
    fresh.invalidate();
    change(fresh);
    change(cached);
    fresh.invalidate();
    const expected = fresh.render(width);
    assert.deepEqual(cached.render(width), expected);
    assert.deepEqual(cached.render(width), expected);
    assert.deepEqual(cached.getCursor(), fresh.getCursor());
    assert.equal(cached.getExpandedText(), fresh.getExpandedText());
    return cached;
  };
}

test("only the last wrap is reused across renders and navigation", () => {
  const draft = "длинная строка ".repeat(80);
  const e = editor();
  e.setText(draft);
  let wraps = 0;
  const segment = e.segment.bind(e);
  e.segment = (text, mode) => {
    if (text === draft && mode === "grapheme") wraps++;
    return segment(text, mode);
  };
  e.render(42);
  e.render(42);
  e.buildVisualLineMap(e.lastWidth);
  e.render(42);
  assert.equal(wraps, 1);
  e.render(43);
  e.render(42);
  assert.equal(wraps, 3);
  e.invalidate();
  e.render(42);
  assert.equal(wraps, 4);
});

test("Unicode, navigation, viewport, focus, edits and undo match fresh layout", () => {
  const check = compareEditors();
  const draft = "кириллица 👩‍💻 世界 e\u0301  ".repeat(18) + "\n\n" + "界🙂".repeat(30);
  check(20, e => e.setText(draft));
  for (const width of [20, 9, 33, 20]) {
    for (const key of ["\x1b[A", "\x1b[D", "\x1b[B", "\x1b[C"]) check(width, e => e.handleInput(key));
  }
  check(20, e => { e.tui.terminal.rows = 54; });
  check(20, e => { e.focused = false; });
  check(20, e => { e.focused = true; });
  check(20, e => e.setPaddingX(2));
  for (const type of ["press", "drag", "release", "click"]) {
    check(20, e => {
      const result = e.handleMouse({ type, button: "left", x: 7, y: 2, width: 20 });
      if (type !== "click") assert.equal(result, undefined);
    });
  }
  for (const key of "непрерывный набор текста") check(20, e => e.handleInput(key));
  check(20, e => e.handleInput("\x7f"));
  check(20, e => e.insertTextAtCursor("\n新しい"));
  check(20, e => e.undo());
  check(20, e => e.setText(draft.replaceAll("界", "я")));
  check(20, e => e.setText(""));
  check(20, e => e.undo());
});

test("paste deletion, undo and identical literal marker text reflow correctly", () => {
  const check = compareEditors();
  const paste = "貼".repeat(3000);
  check(25, e => e.setText("prefix "));
  const e = check(25, e => e.handleInput(`\x1b[200~${paste}\x1b[201~`));
  const literal = e.getText();
  assert.match(literal, /\[paste #1/);
  check(25, e => e.handleInput("\x7f"));
  assert.equal(e.getText(), "prefix ");
  check(25, e => e.undo());
  assert.equal(e.getExpandedText(), `prefix ${paste}`);
  const atomic = e.render(25);
  check(25, e => e.setText(literal));
  assert.equal(e.getExpandedText(), literal);
  assert.notDeepEqual(e.render(25), atomic);
});
