import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const pkg = join(process.env.PI_TEST_SUBAGENTS, "pi-subagents");
assert.ok(existsSync(join(pkg, "bundle", "native.mjs")), "Expected the Nix-built native subagent entry");
const root = mkdtempSync(join(tmpdir(), "pi-native-"));
const agent = join(root, "agent");
const legacy = join(root, "legacy", "pi-subagents");
const probe = join(root, "probe.ts");
const output = join(root, "probe.json");
try {
  mkdirSync(join(agent, "extensions", "subagent"), { recursive: true });
  mkdirSync(join(legacy, "bundle"), { recursive: true });
  for (const name of readdirSync(pkg)) {
    if (name !== "bundle") symlinkSync(join(pkg, name), join(legacy, name));
  }
  for (const name of readdirSync(join(pkg, "bundle"))) {
    if (name !== "native.mjs" && name !== "node_modules") symlinkSync(join(pkg, "bundle", name), join(legacy, "bundle", name));
  }
  writeFileSync(probe, `import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Agent } from "@earendil-works/pi-agent-core";
import { getCurrentTools } from "@earendil-works/pi-ai";
import { AgentSession } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { Compile } from "typebox/compile";
import { Value } from "typebox/value";
import workMode from ${JSON.stringify(new URL("../extensions/work-mode.ts", import.meta.url).href)};
export default async pi => {
  const commands = new Map();
  await workMode(new Proxy(pi, { get(target, key) {
    if (key === "registerCommand") return (name, def) => {
      commands.set(name, def);
      target.registerCommand(name, def);
    };
    return target[key];
  }}));
  pi.on("session_start", async (_, ctx) => {
    const result = { commands: [...commands.keys()], tools: pi.getAllTools().map(({name, description, parameters}) => ({name, description, parameters})), active: pi.getActiveTools() };
    const snapshot = () => {
      const require = createRequire(${JSON.stringify(join(pkg, "bundle", "native.mjs"))});
      if (Agent !== require("@earendil-works/pi-agent-core").Agent || getCurrentTools !== require("@earendil-works/pi-ai").getCurrentTools ||
          AgentSession !== require("@earendil-works/pi-coding-agent").AgentSession || Text !== require("@earendil-works/pi-tui").Text ||
          Type !== require("typebox").Type || Compile !== require("typebox/compile").Compile || Value !== require("typebox/value").Value) {
        throw new Error("Native peers differ from the Pi extension runtime");
      }
      const id = ctx.sessionManager.getSessionId();
      return { limit: require("../execute-capacity.mjs").getExecuteLimit(id), ceiling: require("./capability-ceiling.js").resolveCurrentSubagentCapabilityCeiling(id) };
    };
    if (process.env.NATIVE) result.on = snapshot();
    const toggle = commands.get("toggle-agents");
    if (toggle) {
      for (let i = 0; i < 6 && pi.getActiveTools().includes("subagent"); i++) await toggle.handler("", ctx);
      result.disabled = pi.getActiveTools();
      if (process.env.NATIVE) result.off = snapshot();
      await toggle.handler("", ctx);
      result.enabled = pi.getActiveTools();
    }
    writeFileSync(${JSON.stringify(output)}, JSON.stringify(result));
  });
};`);
  function run(native, child = false) {
    const link = join(agent, "subagent-package");
    rmSync(link, { force: true });
    symlinkSync(native ? process.env.PI_TEST_SUBAGENTS : join(root, "legacy"), link);
    rmSync(output, { force: true });
    const proc = spawnSync(process.env.PI_TEST_BIN ?? "pi", ["--offline", "--no-mcp", "--no-session", "--no-extensions", "-e", probe, "--mode", "rpc"], {
      cwd: root, input: '{"type":"get_state"}\n', encoding: "utf8", timeout: 10000,
      env: { HOME: root, TMPDIR: root, PATH: process.env.PATH, PI_OFFLINE: "1", PI_TELEMETRY: "0", PI_CODING_AGENT_DIR: agent,
        PI_SUBAGENTS_TEMP_ROOT: join(root, "runs"), NATIVE: native ? "1" : "", PI_SUBAGENT_CHILD: child ? "1" : "" },
    });
    assert.equal(proc.status, 0, proc.error?.message ?? proc.stderr);
    assert.match(proc.stdout, /"success":true/, proc.stderr);
    return JSON.parse(readFileSync(output, "utf8"));
  }
  for (const toolActivation of ["auto", "dynamic", "eager"]) {
    writeFileSync(join(agent, "extensions", "subagent", "config.json"), JSON.stringify({ toolActivation }));
    const { on, off, ...result } = run(true);
    assert.deepEqual(result, run(false));
    assert.ok(result.commands.includes("agents") && result.commands.includes("run"));
    assert.ok(result.active.includes("subagent") && !result.disabled.includes("subagent"));
    assert.deepEqual(result.enabled.toSorted(), result.active.toSorted());
    assert.equal(on.limit, 10);
    assert.equal(off.limit, 0);
    assert.deepEqual(on.ceiling.allowedTools, ["bash", "contact_supervisor", "edit", "find", "grep", "ls", "read", "report_progress", "write"]);
    assert.equal(on.ceiling.allowedAgents, undefined);
    assert.deepEqual(off.ceiling.allowedAgents, []);
  }
  const child = run(true, true);
  assert.deepEqual(child.commands, []);
  assert.deepEqual(child.on, {});
  assert.ok(!child.tools.some(tool => tool.name === "subagent"));
} finally {
  rmSync(root, { recursive: true, force: true });
}
