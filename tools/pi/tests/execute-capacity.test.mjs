import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { acquireExecuteCapacity, executeAgentLimits, setExecuteLimit } from "../subagents/execute-capacity.mjs";

const gib = 2 ** 30;
assert.deepEqual(executeAgentLimits(8 * gib, 0), [0, 10, 25]);
assert.deepEqual(executeAgentLimits(7.7 * gib, undefined), [0, 10, 25]);
assert.deepEqual(executeAgentLimits(32 * gib, 8 * gib), [0, 10, 25]);
assert.deepEqual(executeAgentLimits(32 * gib, 4 * gib), [0, 10]);
assert.deepEqual(executeAgentLimits(8 * gib, 32 * gib), [0, 10, 25]);
assert.deepEqual(executeAgentLimits(16 * gib, 0), [0, 10, 25, 50]);
assert.deepEqual(executeAgentLimits(30 * gib, 0), [0, 10, 25, 50]);
assert.deepEqual(executeAgentLimits(32_839_068 * 1024, 0), [0, 10, 50, 100]);
assert.deepEqual(executeAgentLimits(32 * gib, 0), [0, 10, 50, 100]);
assert.deepEqual(executeAgentLimits(64 * gib, 32 * gib), [0, 10, 50, 100]);
assert.deepEqual(executeAgentLimits(64 * gib, 0), [0, 10, 50, 100, 250]);

const sessionId = "execute-capacity-test";
const poolId = "test-session-file";
const running = new Set();
const limitError = new Error("Native pool is full");
const reserve = (options = {}) => acquireExecuteCapacity({
  sessionId, poolId, countAsync: () => running.size, isFull: error => error === limitError, ...options,
});
const background = () => reserve({ startAsync(available) {
  if (running.size >= available) throw limitError;
  const child = Symbol();
  running.add(child);
  return () => running.delete(child);
} });

for (const limit of [10, 25, 50, 100, 250]) {
  setExecuteLimit(sessionId, limit);
  const releaseForeground = await reserve();
  const exits = await Promise.all(Array.from({ length: limit - 1 }, background));
  assert.equal(running.size, limit - 1);
  await assert.rejects(background(), new RegExp(`Agents ${limit} is at capacity`));
  await assert.rejects(reserve(), new RegExp(`Agents ${limit} is at capacity`));
  const other = await reserve({ sessionId, poolId: "independent-pool", countAsync: () => 0 });
  other();
  releaseForeground();
  const finalExit = await background();
  assert.equal(running.size, limit);
  finalExit();
  for (const exit of exits) exit();
}

setExecuteLimit(sessionId, 10);
const exits = await Promise.all(Array.from({ length: 10 }, background));
let started = false;
const queued = reserve({ queued: true }).then(release => { started = true; return release; });
await delay(200);
assert.equal(started, false);
exits.pop()();
(await queued)();
exits.push(await background());
const signal = AbortSignal.timeout(25);
await assert.rejects(reserve({ queued: true, signal }), { name: "AbortError" });
setExecuteLimit(sessionId, 0);
await assert.rejects(reserve({ queued: true }), /Enable Agents/);
assert.equal(running.size, 10, "disabling new work does not terminate active children");
for (const exit of exits) exit();
console.log("PASS: memory-aware profiles, shared foreground/background capacity, slot reuse, queue, and cancellation");
