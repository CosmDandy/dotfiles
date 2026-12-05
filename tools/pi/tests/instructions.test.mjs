import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const liveAgentDir = join(homedir(), ".pi", "agent");
const modules = process.env.PI_TEST_MODULES ?? join(liveAgentDir, "install", "releases",
  readFileSync(join(liveAgentDir, "install", "current-version"), "utf8").trim(), "node_modules");
const load = path => import(pathToFileURL(join(modules, path)).href);
const { loadProjectContextFiles } = await load("@earendil-works/pi-coding-agent/dist/core/resource-loader.js");
const { loadSkills } = await load("@earendil-works/pi-coding-agent/dist/core/skills.js");
const { buildSystemPromptSections } = await load("@earendil-works/pi-coding-agent/dist/core/system-prompt.js");
const sourcePath = fileURLToPath(new URL("../AGENTS.md", import.meta.url));
const source = readFileSync(sourcePath, "utf8");
const claude = readFileSync(new URL("../../claude/CLAUDE.md", import.meta.url), "utf8");
for (const rules of [source, claude]) {
  assert.match(rules, /`propose_edit` takes `expected_revision`/);
  assert.match(rules, /`staged` as queued, not an opened PR/);
  assert.match(rules, /`list_proposals` shows open reviews, not merges/);
  assert.doesNotMatch(rules, /stage_section/);
}
const skillNames = ["ops-metal", "ops-net", "ops-remote", "ops-vm"];
assert.ok(lstatSync(sourcePath).isFile());
assert.equal(lstatSync(sourcePath).isSymbolicLink(), false);
const sandbox = mkdtempSync(join(tmpdir(), "pi-instructions-"));
try {
  const agentDir = join(sandbox, "agent");
  const cwd = join(sandbox, "project");
  mkdirSync(agentDir);
  mkdirSync(cwd);
  const globalPath = join(agentDir, "AGENTS.md");
  const repoFile = join(sandbox, "repo-AGENTS.md");
  writeFileSync(repoFile, source);
  symlinkSync(repoFile, globalPath);
  let contexts = loadProjectContextFiles({ cwd, agentDir });
  assert.deepEqual(contexts, [{ path: globalPath, content: source }]);
  writeFileSync(repoFile, source + "\nUpdated in dotfiles.\n");
  assert.match(loadProjectContextFiles({ cwd, agentDir })[0].content, /Updated in dotfiles/);

  const claudePath = join(agentDir, "CLAUDE.md");
  renameSync(globalPath, claudePath);
  assert.equal(loadProjectContextFiles({ cwd, agentDir })[0].path, claudePath, "Pi natively accepts CLAUDE.md too");
  renameSync(claudePath, globalPath);
  writeFileSync(join(cwd, "AGENTS.md"), "Lower-priority project instructions.");
  writeFileSync(join(cwd, "AGENTS.override.md"), "Project override instructions.");
  contexts = loadProjectContextFiles({ cwd, agentDir });
  assert.equal(contexts.length, 2);
  assert.equal(contexts[1].content, "Project override instructions.");
  const skills = loadSkills({ cwd, agentDir, skillPaths: [], includeDefaults: true });
  assert.deepEqual(skills.skills, []);
  const sections = buildSystemPromptSections({ cwd, contextFiles: contexts, skills: skills.skills });
  assert.match(sections.preamble, /coding assistant running inside pi/);
  assert.ok(sections.project_context.includes(readFileSync(globalPath, "utf8")), "the full file must reach the prompt");
  assert.equal(sections.addendum, undefined);
  assert.equal(sections.skills, undefined);

  const skillsDir = join(agentDir, "skills");
  mkdirSync(skillsDir);
  for (const name of skillNames) {
    symlinkSync(fileURLToPath(new URL(`../skills/${name}`, import.meta.url)), join(skillsDir, name));
  }
  const installed = loadSkills({ cwd, agentDir, skillPaths: [], includeDefaults: true });
  assert.deepEqual(installed.skills.map(skill => skill.name).sort(), skillNames);

  if (process.argv.includes("--live")) {
    const liveContexts = loadProjectContextFiles({ cwd: process.cwd(), agentDir: liveAgentDir });
    assert.equal(liveContexts[0].path, join(liveAgentDir, "AGENTS.md"));
    assert.equal(realpathSync(liveContexts[0].path), realpathSync(sourcePath));
    assert.equal(liveContexts[0].content, source);
    const live = loadSkills({ cwd: process.cwd(), agentDir: liveAgentDir, skillPaths: [], includeDefaults: true });
    for (const name of skillNames) assert.ok(live.skills.some(skill => skill.name === name), `missing skill: ${name}`);
    for (const name of ["CLAUDE.md", "APPEND_SYSTEM.md", "SYSTEM.md", "claude-rules"]) {
      assert.equal(existsSync(join(liveAgentDir, name)), false, `legacy resource remains: ${name}`);
    }
  }
  console.log("PASS: native AGENTS.md, project priority, standalone Pi skills and no addendum");

  // Run a real Pi turn offline. The fake provider reads the actual rules and tool results.
  const probe = join(sandbox, "knowledge-probe.ts");
  writeFileSync(probe, `import assert from "node:assert/strict";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { Type } from "typebox";
export default function(pi) {
  const stage = "mcp__knowledge__propose_note", list = "mcp__knowledge__list_proposals";
  const draft = { state: "staged", path: "Notes/Fixture.md", topic: "fixture" };
  const reviews = [{ topic: "fixture", pr: "https://example.test/pull/42" }];
  for (const [name, result] of [[stage, draft], [list, reviews]]) {
    const payload = JSON.stringify(result);
    pi.registerTool({ name, label: name, description: "Synthetic MCP result", parameters: Type.Object({}),
      async execute() {
        return { content: [{ type: "text", text: payload }], structuredContent: { result: payload }, details: undefined };
      } });
  }
  let turn = 0;
  pi.on("before_agent_start", (_event, ctx) => {
    assert.match(ctx.getSystemPrompt(), /as queued, not an opened PR/);
  });
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  pi.registerProvider("fixture", { baseUrl: "http://127.0.0.1:1", apiKey: "fixture", api: "fixture",
    models: [{ id: "local", name: "Fixture", reasoning: false, input: ["text"], contextWindow: 100000,
      maxTokens: 1024, cost }], streamSimple(_model, context) {
      turn++;
      const results = context.messages.filter(message => message.role === "toolResult");
      if (turn >= 2) assert.deepEqual(JSON.parse(results[0].content[0].text), draft);
      if (turn === 3) assert.deepEqual(JSON.parse(results[1].content[0].text), reviews);
      assert.ok(turn <= 3);
      const content = turn === 3 ? [{ type: "text", text: "Fixture: staged, then confirmed by a separate review lookup." }]
        : [{ type: "toolCall", id: "fixture_" + turn, name: turn === 1 ? stage : list, arguments: {} }];
      const stopReason = turn === 3 ? "stop" : "toolUse";
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "done", reason: stopReason, message: { role: "assistant", content, api: "fixture",
        provider: "fixture", model: "local", timestamp: Date.now(), stopReason,
        usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } } } });
      stream.end();
      return stream;
    } });
}
`);
  const cli = process.env.PI_TEST_BIN ?? "pi";
  const child = spawnSync(cli, ["--offline", "--no-mcp", "--no-session", "--no-extensions", "-e", probe,
    "--model", "fixture/local", "-p", "Check the staged draft and open review"], {
    cwd, encoding: "utf8", timeout: 15000,
    env: { HOME: sandbox, PATH: process.env.PATH, PI_CODING_AGENT_DIR: agentDir, PI_TELEMETRY: "0" },
  });
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  assert.match(child.stdout, /Fixture: staged, then confirmed by a separate review lookup/);
  console.log("PASS: offline Pi fake-provider turn sees staged result separately from open reviews");
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
