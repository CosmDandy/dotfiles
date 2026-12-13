import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const agentDir = join(homedir(), ".pi", "agent");
const modules = process.env.PI_TEST_MODULES ?? join(agentDir, "install", "releases",
  readFileSync(join(agentDir, "install", "current-version"), "utf8").trim(), "node_modules");
const load = path => import(pathToFileURL(join(modules, path)).href);
const { loadMcpConfig } = await load("@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js");
const { createDefaultTransport } = await load("@earendil-works/pi-coding-agent/dist/extensions/mcp/runtime.js");
const { resolveHeadersOrThrow } = await load("@earendil-works/pi-coding-agent/dist/core/resolve-config-value.js");
const { McpClient } = await load("@earendil-works/pi-mcp/dist/client.js");
const template = readFileSync(new URL("../mcp.json", import.meta.url), "utf8");
const config = JSON.parse(template).mcpServers.knowledge;
const sandbox = mkdtempSync(join(tmpdir(), "pi-knowledge-"));
try {
  const testAgentDir = join(sandbox, "agent");
  const cwd = join(sandbox, "project");
  mkdirSync(testAgentDir);
  mkdirSync(cwd);
  writeFileSync(join(testAgentDir, "mcp.json"), template);
  const loaded = loadMcpConfig({ agentDir: testAgentDir, cwd, projectTrusted: false });
  assert.deepEqual(loaded.errors, []);
  const servers = new Map(loaded.servers.map(({ name, config }) => [name, config]));
  assert.deepEqual([...servers.keys()].sort(), ["context7", "exa", "itsaplan", "knowledge"]);
  assert.equal(servers.get("context7").url, "https://mcp.context7.com/mcp");
  assert.equal(servers.get("context7").exposure, "deferred");
  assert.equal(servers.get("knowledge").exposure, "deferred");
  assert.equal(servers.get("knowledge").url, "https://knowledge.ai.cosmdandy.dev/mcp");
  assert.equal(servers.get("exa").exposure, "deferred");
  const itsaplan = servers.get("itsaplan");
  assert.equal(itsaplan.url, "https://plan.cosmdandy.dev/api/mcp");
  assert.equal(itsaplan.enabled, false);
  assert.equal(itsaplan.exposure, "deferred");

  for (const [name, variable] of [["knowledge", "KNOWLEDGE_TOKEN_FILE"], ["itsaplan", "ITSAPLAN_TOKEN_FILE"]]) {
    const tokenFile = join(sandbox, `${name} token`);
    const previous = process.env[variable];
    const authorization = () => resolveHeadersOrThrow(servers.get(name).headers, name).Authorization;
    try {
      process.env[variable] = tokenFile;
      writeFileSync(tokenFile, "fixture-token\n", { mode: 0o600 });
      assert.equal(authorization(), "Bearer fixture-token");
      writeFileSync(tokenFile, "rotated-fixture-token\n");
      assert.equal(authorization(), "Bearer rotated-fixture-token");
      writeFileSync(tokenFile, " \n\t");
      assert.throws(authorization, /Failed to resolve/);
      rmSync(tokenFile);
      assert.throws(authorization, /Failed to resolve/);
    } finally {
      if (previous === undefined) delete process.env[variable];
      else process.env[variable] = previous;
    }
  }
  console.log("PASS: native MCP config loader; deferred exposure; external token; rotation on resolution; missing/empty token fails closed");
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}

if (process.argv.includes("--live")) {
  const loaded = loadMcpConfig({ agentDir, cwd: process.cwd(), projectTrusted: false });
  assert.deepEqual(loaded.errors, []);
  const entry = loaded.servers.find(server => server.name === "knowledge");
  assert.ok(entry, "knowledge must be configured globally");
  assert.deepEqual(entry.config, config, "live knowledge configuration must match the template");
  const client = new McpClient({ name: "pi-knowledge-verification", version: "1.0.0", requestTimeoutMs: 10000 });
  try {
    await client.connect(createDefaultTransport(entry, process.cwd()));
    const tools = await client.listTools();
    for (const name of ["search", "read", "propose_note", "propose_edit"]) {
      assert.ok(tools.some(tool => tool.name === name), `missing tool: ${name}`);
    }
    const result = await client.callTool("search", { text: "Pi", limit: 1 });
    assert.notEqual(result.isError, true, "read-only search must succeed");
    assert.ok(result.content?.length, "search must return content");
    console.log(`PASS: live native Pi transport; ${tools.length} tools discovered; read-only search succeeded; no vault writes`);
  } finally {
    await client.close();
  }
}
