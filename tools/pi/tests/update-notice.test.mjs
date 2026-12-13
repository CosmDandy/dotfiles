import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const moduleUrl = pathToFileURL(join(process.env.PI_TEST_MODULES, "@earendil-works/pi-coding-agent/dist/utils/version-check.js")).href;
const interval = 14 * 24 * 60 * 60 * 1000;

test("shows update notices at most once in 14 days across Pi launches", t => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-update-notice-"));
  t.after(() => rmSync(agentDir, { recursive: true, force: true }));
  const marker = join(agentDir, "cache", "pi-update-notice");
  const launch = () => execFileSync(process.execPath, ["--input-type=module", "-e",
    `import { claimPiUpdateNotice } from ${JSON.stringify(moduleUrl)}; console.log(claimPiUpdateNotice());`,
  ], { encoding: "utf8", env: { ...process.env, PI_CODING_AGENT_DIR: agentDir } }).trim();

  assert.equal(launch(), "true");
  const recent = new Date(Date.now() - interval + 60_000);
  utimesSync(marker, recent, recent);
  const lastNotice = statSync(marker).mtimeMs;
  assert.equal(launch(), "false");
  assert.equal(statSync(marker).mtimeMs, lastNotice);

  const expired = new Date(Date.now() - interval - 60_000);
  utimesSync(marker, expired, expired);
  assert.equal(launch(), "true");
  assert.equal(launch(), "false");
});
