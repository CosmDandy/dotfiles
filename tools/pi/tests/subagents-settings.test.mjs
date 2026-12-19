import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../install-subagents-settings.sh", import.meta.url));
const defaultsPath = fileURLToPath(new URL("../settings.json", import.meta.url));
const defaults = JSON.parse(readFileSync(defaultsPath)).subagents;

test("includes the idle timeout and terminal progress in a fresh profile", () => {
  const settings = JSON.parse(readFileSync(defaultsPath));
  assert.equal(settings.httpIdleTimeoutMs, 90000);
  assert.equal(settings.terminal.showTerminalProgress, true);
  assert.ok(settings.subagents.modelScope.allow.includes("litellm/gpt-6.3-astra"));
});

test("adds search tools to the managed profile without replacing custom tool choices", t => {
  const directory = mkdtempSync(join(tmpdir(), "pi-tools-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "settings.json");
  const managed = ["+codemode", "+grep", "+find", "+ls"];
  assert.deepEqual(JSON.parse(readFileSync(defaultsPath)).defaultTools, managed);
  for (const tools of [["+codemode"], ["bash", "read"], []]) {
    writeFileSync(path, JSON.stringify({ defaultTools: tools }));
    const result = spawnSync("bash", [script, defaultsPath, path], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(path)).defaultTools, tools[0] === "+codemode" ? managed : tools);
  }
});

test("upgrades the old managed agent tool lists, preserving other settings", t => {
  const directory = mkdtempSync(join(tmpdir(), "pi-subagents-settings-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "settings.json");
  const install = () => {
    const result = spawnSync("bash", [script, defaultsPath, path], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  const legacyTools = ["read", "grep", "find", "ls"];
  const customTools = ["read", "ls"];
  assert.equal(JSON.parse(readFileSync(defaultsPath)).compaction?.modelOverrides, undefined);
  writeFileSync(path, JSON.stringify({
    theme: "custom",
    httpIdleTimeoutMs: 30000,
    compaction: { enabled: false, modelOverrides: { "openai-codex/gpt-6.2-sol": { reserveTokens: 200000 }, custom: { reserveTokens: 400, keepRecentTokens: 600 } } },
    subagents: {
      modelScope: { allow: ["openai-codex/gpt-6.2-sol", "openai-codex/gpt-6.2-astra"] },
      agentOverrides: {
        scout: { tools: [...legacyTools, "bash"], thinking: "low" },
        reviewer: { tools: legacyTools },
        oracle: { tools: customTools },
        custom: { tools: legacyTools },
      },
    },
  }));
  install();
  assert.deepEqual(JSON.parse(readFileSync(path)), {
    theme: "custom",
    httpIdleTimeoutMs: 90000,
    compaction: { enabled: false, modelOverrides: { custom: { reserveTokens: 400, keepRecentTokens: 600 } } },
    subagents: {
      ...defaults,
      agentOverrides: {
        ...defaults.agentOverrides,
        scout: { ...defaults.agentOverrides.scout, thinking: "low" },
        reviewer: defaults.agentOverrides.reviewer,
        oracle: { ...defaults.agentOverrides.oracle, tools: customTools },
        custom: { tools: legacyTools },
      },
    },
  });
  const inode = statSync(path).ino;
  install();
  assert.equal(statSync(path).ino, inode, "an unchanged file should not be replaced");
});

test("removes the old model presentation without discarding custom overrides", t => {
  const directory = mkdtempSync(join(tmpdir(), "pi-native-models-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const settings = join(directory, "settings.json"), models = join(directory, "models.json");
  writeFileSync(settings, JSON.stringify({
    defaultProvider: "openai-codex", defaultModel: "sol-medium",
    enabledModels: ["openai-codex/gpt-6.2-sol:xhigh", "openai-codex/sol-medium:medium", "openai-codex/gpt-6.2-astra:xhigh"],
    subagents: {
      defaultModel: "openai-codex/sol-medium:medium",
      defaultExtensions: ["~/.pi/agent/extensions/sol-medium.ts", "custom.ts"],
      modelScope: { allow: ["openai-codex/sol-medium", "openai-codex/gpt-6.2-sol"] },
    },
  }));
  writeFileSync(models, JSON.stringify({ providers: {
    "openai-codex": { modelOverrides: {
      "gpt-6-astra": { name: "6 Astra" },
      "gpt-6.2-sol": { name: "6.2 Sol", contextWindow: 123000 },
      "gpt-6.2-astra": { name: "My Astra" },
    } },
    other: { baseUrl: "https://example.test" },
  } }));
  const install = () => {
    const result = spawnSync("bash", [script, defaultsPath, settings, models], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  install();
  const actual = JSON.parse(readFileSync(settings));
  assert.equal(actual.defaultModel, "gpt-6.3-astra");
  assert.equal(actual.defaultThinkingLevel, "medium");
  assert.equal(actual.enabledModels, undefined);
  assert.equal(actual.subagents.defaultModel, "openai-codex/gpt-6.3-astra:medium");
  assert.deepEqual(actual.subagents.defaultExtensions, ["custom.ts"]);
  assert.deepEqual(actual.subagents.modelScope.allow, ["openai-codex/gpt-6.2-sol", "openai-codex/gpt-6.3-astra"]);
  assert.deepEqual(JSON.parse(readFileSync(models)), { providers: {
    "openai-codex": { modelOverrides: {
      "gpt-6.2-sol": { contextWindow: 123000 },
      "gpt-6.2-astra": { name: "My Astra" },
    } },
    other: { baseUrl: "https://example.test" },
  } });
  const inode = statSync(models).ino;
  install();
  assert.equal(statSync(models).ino, inode);
});

test("adds Astra pins for the DevPod provider without changing local model choices", t => {
  const directory = mkdtempSync(join(tmpdir(), "pi-subagents-devpod-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "settings.json");
  const local = {
    defaultProvider: "devpod-ws",
    subagents: {
      defaultModel: "devpod-ws/gpt-6.2-sol:medium",
      modelScope: { enforce: true, strict: true, allow: ["devpod-ws/gpt-6.2-sol", "devpod-ws/gpt-6.2-astra"] },
      agentOverridesByProvider: {
        "devpod-ws": { "ux-audit": { model: "devpod-ws/gpt-6.2-astra:xhigh" }, skeptic: { model: "devpod-ws/gpt-6.2-sol:high" } },
      },
    },
  };
  writeFileSync(path, JSON.stringify(local));
  const result = spawnSync("bash", [script, defaultsPath, path], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const updated = JSON.parse(readFileSync(path));
  assert.equal(updated.httpIdleTimeoutMs, 90000);
  assert.equal(updated.defaultProvider, local.defaultProvider);
  assert.equal(updated.subagents.defaultModel, "devpod-ws/gpt-6.3-astra:medium");
  assert.deepEqual(updated.subagents.modelScope, { ...local.subagents.modelScope, allow: [...local.subagents.modelScope.allow, "devpod-ws/gpt-6.3-astra"] });
  assert.deepEqual(updated.subagents.agentOverridesByProvider, {
    "devpod-ws": {
      "code-reviewer": { model: "devpod-ws/gpt-6.3-astra:medium" },
      "compliance-audit": { model: "devpod-ws/gpt-6.3-astra:medium" },
      "devils-advocate": { model: "devpod-ws/gpt-6.3-astra:medium" },
      "performance-audit": { model: "devpod-ws/gpt-6.3-astra:medium" },
      skeptic: { model: "devpod-ws/gpt-6.2-sol:high" },
      "ux-audit": { model: "devpod-ws/gpt-6.3-astra:medium" },
    },
  });
});
