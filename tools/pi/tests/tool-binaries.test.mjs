import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const dist = join(process.env.PI_TEST_MODULES, "@earendil-works/pi-coding-agent/dist");
const manager = join(dist, "utils/tools-manager.js");
const source = fs.readFileSync(manager, "utf8");
const pin = name => {
  const match = source.match(new RegExp(`const ${name}Bin = "(/nix/store/[^/]+/bin)"`));
  assert.ok(match, `missing Nix substitution for ${name}`);
  return match[1];
};
const prefix = `${pin("fd")}:${pin("rg")}`;
const { getToolPath } = await import(pathToFileURL(manager));
const { createFindTool } = await import(pathToFileURL(join(dist, "core/tools/find.js")));
const { createGrepTool } = await import(pathToFileURL(join(dist, "core/tools/grep.js")));

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), "pi-binaries-"));
  const original = process.env;
  process.env = { ...original, PATH: prefix, PI_CODING_AGENT_DIR: root, PI_OFFLINE: "1" };
  t.after(() => {
    process.env = original;
    t.mock.restoreAll();
    syncBuiltinESMExports();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const probe = t.mock.method(childProcess, "spawnSync");
  const spawn = t.mock.method(childProcess, "spawn");
  syncBuiltinESMExports();
  const bin = join(root, "bin");
  fs.mkdirSync(bin);
  return { root, bin, spawn, probe };
}

test("agent directory always wins, including existing non-executable files", t => {
  const { root, bin, probe } = fixture(t);
  const local = join(bin, "fd");
  fs.writeFileSync(local, "");
  assert.equal(getToolPath("fd"), local);
  process.env.PI_CODING_AGENT_DIR = join(root, "other");
  assert.equal(getToolPath("fd"), "fd");
  process.env.PI_CODING_AGENT_DIR = root;
  fs.unlinkSync(local);
  fs.symlinkSync("missing", local);
  assert.equal(getToolPath("fd"), "fd");
  assert.equal(probe.mock.callCount(), 0);
});

test("PATH changes, shadowing, broken links, misses and fdfind keep upstream probes", t => {
  const { root, probe } = fixture(t);
  process.env.PATH = root;
  fs.symlinkSync("missing", join(root, "fd"));
  fs.writeFileSync(join(root, "rg"), "");
  assert.equal(getToolPath("fd"), null);
  assert.equal(getToolPath("rg"), null);
  fs.symlinkSync(process.execPath, join(root, "fdfind"));
  assert.equal(getToolPath("fd"), "fdfind");
  process.env.PATH = `${prefix}-other`;
  assert.equal(getToolPath("fd"), "fd");
  process.env.PATH = `${root}:${prefix}`;
  fs.unlinkSync(join(root, "rg"));
  fs.symlinkSync(process.execPath, join(root, "rg"));
  assert.equal(getToolPath("rg"), "rg");
  process.env.PATH = `${prefix}:${root}`;
  assert.equal(getToolPath("rg"), "rg");
  assert.deepEqual(probe.mock.calls.map(({ arguments: [cmd, args] }) => {
    assert.deepEqual(args, ["--version"]);
    return cmd;
  }), ["fd", "fdfind", "rg", "fd", "fdfind", "fd", "rg"]);
});

test("uncertain pinned executable falls back to original lookup", t => {
  const { probe } = fixture(t);
  t.mock.method(fs, "accessSync", () => { throw new Error("denied"); });
  syncBuiltinESMExports();
  assert.equal(getToolPath("rg"), "rg");
  assert.equal(probe.mock.callCount(), 1);
  probe.mock.mockImplementation(() => { throw new Error("spawn failed"); });
  assert.equal(getToolPath("fd"), null);
  assert.equal(probe.mock.callCount(), 3);
});

test("pinned grep and find keep results with one process each", async t => {
  const { root, spawn, probe } = fixture(t);
  fs.writeFileSync(join(root, "fixture.txt"), "needle\n");
  for (const [tool, pattern, cmd] of [[createGrepTool(root), "needle", "rg"], [createFindTool(root), "*.txt", "fd"]]) {
    process.env.PATH = `${root}:${prefix}`;
    const reference = await tool.execute("reference", { pattern });
    assert.match(reference.content[0].text, /fixture\.txt/);
    assert.equal(probe.mock.callCount(), 1);
    assert.equal(spawn.mock.callCount(), 1);
    probe.mock.resetCalls();
    spawn.mock.resetCalls();
    process.env.PATH = prefix;
    assert.deepEqual(await tool.execute("pinned", { pattern }), reference);
    assert.equal(probe.mock.callCount(), 0);
    assert.deepEqual(spawn.mock.calls.map(call => call.arguments[0]), [cmd]);
    spawn.mock.resetCalls();
  }
});
