import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const load = (pkg, path) => import(pathToFileURL(join(process.env.PI_TEST_MODULES, "@earendil-works", pkg, "dist", path + ".js")));
const { createCodemodeExtension } = await load("pi-coding-agent", "extensions/codemode/index");
const { limitMcpContent, MCP_OUTPUT_MAX_BYTES } = await load("pi-mcp", "output-limit");

const tool = name => ({ name, description: "Look up pages.", parameters: { type: "object", properties: {} } });
const namespace = { name: "mcp__docs", aliases: ["docs"] };
const find = { ...tool("mcp__docs__find"), namespace, promptGuidelines: ["Check sources."] };
const secret = { ...tool("mcp__docs__secret"), namespace, exposure: "hidden" };
const signature = "// mcp__docs\n// Look up pages.\n// - Check sources.\ntools.mcp__docs__find(args: {}): Promise<string>;";

function fixture(tools) {
  let definition;
  const state = { tools, metadata: [...tools, secret], getPendingNamespaces: () => [], scans: 0 };
  createCodemodeExtension({ models: false })({
    registerTool(value) { definition = value; },
    on() {},
    getPendingNamespaces: () => state.getPendingNamespaces(),
    getAllTools() {
      state.scans++;
      return state.metadata.map(info => ({ ...info }));
    },
  });
  state.run = async code => {
    const result = await definition.execute("test", { code }, undefined, undefined, {
      sessionManager: { getBranch: () => [] },
      get tools() { return state.tools; },
      executeTool: state.executeTool,
    });
    assert.match(result.content[0].text, /^Script completed/, JSON.stringify(result.content));
    return JSON.parse(result.content[1].text);
  };
  return state;
}

test("one snapshot per lazy catalog, without exposing registry-only tools", async () => {
  const state = fixture([find, ...Array.from({ length: 263 }, (_, i) => tool(`lookup_${i}`))]);
  assert.deepEqual(await state.run("return [ALL_TOOLS.length, ALL_TOOLS[0].description.includes('Check sources.')]"), [264, true]);
  assert.equal(state.scans, 1);
  state.scans = 0;
  assert.deepEqual(await state.run(`
    let hidden;
    try { await tools.mcp__docs__secret({}); } catch (error) { hidden = error.message.includes('does not exist'); }
    return [await api('mcp__docs__find'), await api('docs.find'), await describeNamespace('docs'),
    await describeTool('mcp__docs__secret'), hidden,
    (await searchTools('pages', {namespace:'docs'})).map(t => t.name)
  ]`), [signature, signature, { name: namespace.name, tools: [find.name] }, null, true, [find.name]]);
  assert.equal(state.scans, 2);
  state.tools = [];
  assert.deepEqual(await state.run("return [await describeTool('mcp__docs__find'), ALL_TOOLS]"), [null, []]);
});

test("settlement refreshes metadata and nested calls still pass through live permissions", async () => {
  const state = fixture([tool("connect")]);
  const gate = Promise.withResolvers();
  state.getPendingNamespaces = () => [{ namespace, ready: gate.promise }];
  const calls = [];
  state.executeTool = async name => {
    calls.push(name);
    if (name === "connect") {
      state.tools.push(find);
      state.metadata.push(find);
      gate.resolve();
    }
    const denied = calls.length === 3;
    return { toolCall: { id: String(calls.length) }, isError: denied, result: { content: [{ type: "text", text: denied ? "blocked" : "ok" }] } };
  };
  assert.deepEqual(await state.run(`
    const before = await searchTools('pages');
    await tools.connect({});
    const after = await api('docs.find');
    const first = await tools.mcp__docs__find({});
    const second = await tools.mcp__docs__find({}).catch(e => e.message);
    return [before.map(t => t.name), after, first, second, await describeTool('mcp__docs__secret')];
  `), [["connect"], signature, "ok", "blocked", null]);
  assert.deepEqual(calls, ["connect", find.name, find.name]);
  assert.equal(state.scans, 3);
});

test("a failed namespace does not mask a later connection", async () => {
  const state = fixture([]);
  state.getPendingNamespaces = () => [{ namespace, ready: Promise.reject(new Error("offline")) }];
  state.executeTool = assert.fail;
  const [message] = await state.run("return [await tools.mcp__docs__find({}).catch(e => e.message)]");
  assert.match(message, /failed to connect: offline/);
  state.getPendingNamespaces = () => [];
  state.tools.push(find);
  state.metadata.push(find);
  assert.deepEqual(await state.run("return [await api('docs.find')]"), [signature]);
});

test("MCP preserves exact text, code points, line totals, images and full output", async () => {
  const half = MCP_OUTPUT_MAX_BYTES / 2;
  const head = "a".repeat(half - 2) + "\r\n";
  const tail = "b".repeat(half - 1) + "\n";
  const fits = [{ type: "text", text: head + tail }];
  assert.equal((await limitMcpContent(fits, assert.fail)).content, fits);
  const image = { type: "image", mimeType: "image/png", data: "AA==" };
  for (const [prefix, middle, suffix] of [
    [head, "x", tail],
    [head, "\n".repeat(1024 * 1024), tail],
    [head, "a".repeat(1024 * 1024), tail.trimEnd() + "z"],
    [head.slice(0, -1), "😀e\u0301\n\r\n\ud800界😀", tail.slice(2)],
    [head.slice(0, -3), "😀".repeat(262144), tail.slice(3)],
  ]) {
    const full = prefix + middle + suffix;
    const saves = [];
    const result = await limitMcpContent([{ type: "text", text: full }, image], async (...args) => {
      saves.push(args);
      return "out.txt";
    });
    assert.deepEqual(saves, [[full, ".txt"]]);
    const lines = full.split("\n").length - Number(full.endsWith("\n"));
    const tokens = Math.ceil(Buffer.byteLength(full) / 4);
    const text = `Warning: truncated output (original token count: ${tokens})\nTotal output lines: ${lines}\n\n${prefix}…${Array.from(middle).length} chars truncated…${suffix}\n\n[Full output: out.txt (read it with offset/limit)]`;
    assert.deepEqual(result, { content: [{ type: "text", text }, image], fullOutputPath: "out.txt" });
  }
});
