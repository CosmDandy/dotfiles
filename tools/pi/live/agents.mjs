import { randomUUID } from "node:crypto";

const fleetEvents = [
  "subagents:rpc:v1:ready",
  "subagent:jobs-changed",
  "subagent:async-started",
  "subagent:child-status",
  "task:subagent:lifecycle",
  "subagent:slash:update",
  "subagent:slash:response",
];

function waitingChildren({ pending }) {
  const children = new Set();
  for (const request of pending) {
    if (request.expectsReply && request.reason !== "progress_update") {
      children.add(JSON.stringify([request.runId, request.childIndex]));
    }
  }
  return children.size;
}

export function watchAgents(pi, ctx, publish) {
  const sessionId = ctx.sessionManager.getSessionId();
  let stopped = false;
  let total = 0;
  let waiting = 0;
  let previous;
  let scheduled;
  let recheck;
  let cancelStatus;
  let checkPending = true;
  let pendingRead = 0;
  let fleetLabel;

  function current() {
    return !stopped && ctx.sessionManager.getSessionId() === sessionId;
  }

  function report() {
    const agents = Math.max(total, waiting);
    if (previous?.agents === agents && previous.waiting === waiting) return;
    previous = { agents, waiting };
    publish(previous);
  }

  async function refreshPending() {
    clearTimeout(recheck);
    const read = ++pendingRead;
    const query = { sessionId };
    pi.events.emit("pi-live:supervisor", query);
    if (!query.result) return;
    let count;
    try {
      count = waitingChildren(await query.result);
    } catch {
      if (current() && read === pendingRead) recheck = setTimeout(attention, 2000).unref();
      return;
    }
    if (!current() || read !== pendingRead) return;
    waiting = count;
    if (waiting) recheck = setTimeout(attention, 1000).unref();
    report();
  }

  function refresh() {
    scheduled = undefined;
    if (!current()) return;
    if (checkPending) {
      checkPending = false;
      void refreshPending();
    }
    cancelStatus?.();
    const requestId = randomUUID();
    const unsubscribe = pi.events.on(`subagents:rpc:v1:reply:${requestId}`, reply => {
      if (!current() || reply?.requestId !== requestId) return;
      cancelStatus();
      const count = reply.data?.fleet?.totalActive;
      if (reply.success && Number.isSafeInteger(count) && count >= 0) {
        total = count;
        report();
      }
    });
    cancelStatus = () => {
      clearTimeout(timeout);
      unsubscribe();
      cancelStatus = undefined;
    };
    const timeout = setTimeout(cancelStatus, 2000).unref();
    pi.events.emit("subagents:rpc:v1:request", { version: 1, method: "status", requestId });
  }

  function schedule() {
    if (current()) scheduled ??= setTimeout(refresh, 50).unref();
  }

  function attention() {
    checkPending = true;
    schedule();
  }

  const unsubscribe = fleetEvents.map(name => pi.events.on(name, schedule));
  unsubscribe.push(
    pi.events.on("pi-intercom:detach-request", attention),
    pi.events.on("subagent:foreground-complete", attention),
    pi.events.on("subagent:async-complete", attention),
    pi.events.on("dotfiles:fleet-footer", update => {
      if (fleetLabel === update.label) return;
      fleetLabel = update.label;
      schedule();
    }),
    pi.on("tool_execution_update", event => {
      if (event.toolName === "subagent") schedule();
    }),
    pi.on("tool_execution_end", event => {
      if (event.toolName === "subagent_supervisor" || event.toolName === "subagent") attention();
    }),
  );
  schedule();
  return () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(scheduled);
    clearTimeout(recheck);
    cancelStatus?.();
    for (const off of unsubscribe) off();
  };
}
