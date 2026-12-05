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
  assert.equal(settings.httpIdleTimeoutMs, 30000);
  assert.equal(settings.terminal.showTerminalProgress, true);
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
    httpIdleTimeoutMs: 300000,
    compaction: { enabled: false, modelOverrides: { "openai-codex/gpt-6.2-sol": { reserveTokens: 200000 }, custom: { reserveTokens: 400, keepRecentTokens: 600 } } },
    subagents: {
      agentOverrides: {
        scout: { tools: legacyTools, thinking: "low" },
        reviewer: { tools: legacyTools },
        oracle: { tools: customTools },
        custom: { tools: legacyTools },
      },
    },
  }));
  install();
  assert.deepEqual(JSON.parse(readFileSync(path)), {
    theme: "custom",
    httpIdleTimeoutMs: 30000,
    compaction: { enabled: false, modelOverrides: { custom: { reserveTokens: 400, keepRecentTokens: 600 } } },
    subagents: {
      ...defaults,
      agentOverrides: {
        ...defaults.agentOverrides,
        scout: { ...defaults.agentOverrides.scout, tools: [...legacyTools, "bash"], thinking: "low" },
        reviewer: { ...defaults.agentOverrides.reviewer, tools: [...legacyTools, "bash"] },
        oracle: { ...defaults.agentOverrides.oracle, tools: customTools },
        custom: { tools: legacyTools },
      },
    },
  });
  const inode = statSync(path).ino;
  install();
  assert.equal(statSync(path).ino, inode, "an unchanged file should not be replaced");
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
        "devpod-ws": { skeptic: { model: "devpod-ws/gpt-6.2-sol:high" } },
      },
    },
  };
  writeFileSync(path, JSON.stringify(local));
  const result = spawnSync("bash", [script, defaultsPath, path], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const updated = JSON.parse(readFileSync(path));
  assert.equal(updated.httpIdleTimeoutMs, 30000);
  assert.equal(updated.defaultProvider, local.defaultProvider);
  assert.equal(updated.subagents.defaultModel, local.subagents.defaultModel);
  assert.deepEqual(updated.subagents.modelScope, local.subagents.modelScope);
  assert.deepEqual(updated.subagents.agentOverridesByProvider, {
    "devpod-ws": {
      "code-reviewer": { model: "devpod-ws/gpt-6.2-astra:xhigh" },
      "compliance-audit": { model: "devpod-ws/gpt-6.2-astra:xhigh" },
      "devils-advocate": { model: "devpod-ws/gpt-6.2-astra:xhigh" },
      "performance-audit": { model: "devpod-ws/gpt-6.2-astra:xhigh" },
      skeptic: { model: "devpod-ws/gpt-6.2-sol:high" },
      "ux-audit": { model: "devpod-ws/gpt-6.2-astra:xhigh" },
    },
  });
});
