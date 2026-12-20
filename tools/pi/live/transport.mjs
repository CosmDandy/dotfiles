import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export function workerEnvironment(env) {
  const result = { ...env };
  for (const key of Object.keys(result)) if (key.startsWith("PI_LIVE_")) delete result[key];
  for (const [key, value] of [["PI_OFFLINE", env.PI_LIVE_OFFLINE], ["PI_SKIP_VERSION_CHECK", env.PI_LIVE_SKIP_CHECK]]) {
    if (value) result[key] = value;
    else delete result[key];
  }
  return result;
}

export function socketPath() {
  const agentDir = resolve(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi/agent"));
  const profile = createHash("sha256").update(agentDir).update("\0")
    .update(realpathSync(process.env.PI_LIVE_BIN)).update("\0")
    .update(readFileSync(join(process.env.PI_LIVE_DIR, "daemon.py"))).digest("hex").slice(0, 16);
  const dir = `/tmp/pi-live-${process.getuid()}-${profile}`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw new Error(`Unsafe live session directory: ${dir}`);
  }
  return join(dir, "pi.sock");
}

function connect(path) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    socket.once("error", reject);
    socket.once("connect", () => resolve(socket));
  });
}

export async function openDaemon(signal) {
  const path = socketPath();
  const dir = process.env.PI_LIVE_DIR;
  let daemon, failure;
  for (let attempt = 0; attempt < 80; attempt++) {
    signal.throwIfAborted();
    if (failure) throw failure;
    try {
      return await connect(path);
    } catch (error) {
      if (!["ENOENT", "ECONNREFUSED"].includes(error.code)) throw error;
    }
    if (!daemon) {
      daemon = spawn(process.env.PI_LIVE_PYTHON || "python3", ["-B", join(dir, "daemon.py"), path], {
        cwd: "/", detached: true, stdio: "ignore",
        env: {
          PATH: process.env.PATH, HOME: homedir(), PI_LIVE_BIN: process.env.PI_LIVE_BIN,
          PI_LIVE_WORKER: join(dir, "worker.ts"), PI_LIVE_SOCKET: path,
        },
      });
      daemon.once("error", error => { failure = error; });
      daemon.unref();
    }
    await delay(50, undefined, { signal });
  }
  throw new Error(`Cannot start the live session daemon at ${path}`);
}
