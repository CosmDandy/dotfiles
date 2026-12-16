import { setTimeout as delay } from "node:timers/promises";

const profiles = new Map();
const foreground = new Map();

export function executeAgentLimits(totalBytes, constrainedBytes) {
  const gib = Math.round(Math.min(totalBytes, constrainedBytes || Infinity) / 2 ** 30);
  if (gib < 8) return [0, 10];
  if (gib < 16) return [0, 10, 25];
  if (gib < 31) return [0, 10, 25, 50];
  if (gib < 64) return [0, 10, 50, 100];
  return [0, 10, 50, 100, 250];
}

export function setExecuteLimit(sessionId, limit) {
  profiles.set(sessionId, limit);
}

export function getExecuteLimit(sessionId) {
  return profiles.get(sessionId);
}

export async function acquireExecuteCapacity({ sessionId, poolId, signal, queued, startAsync, countAsync, isFull }) {
  for (;;) {
    signal?.throwIfAborted();
    const limit = getExecuteLimit(sessionId);
    if (!limit) throw new Error("Enable Agents with Option+G before launching a subagent.");
    const running = foreground.get(poolId) ?? 0;
    if (running < limit) {
      if (startAsync) {
        try {
          return startAsync(limit - running);
        } catch (error) {
          if (!isFull(error)) throw error;
        }
      } else if (countAsync() + running < limit) {
        foreground.set(poolId, running + 1);
        return () => {
          const count = foreground.get(poolId);
          if (count === 1) foreground.delete(poolId);
          else foreground.set(poolId, count - 1);
        };
      }
    }
    if (!queued) throw new Error(`Agents ${limit} is at capacity. Wait for an agent to finish or select a higher limit.`);
    await delay(150, undefined, { signal });
  }
}
