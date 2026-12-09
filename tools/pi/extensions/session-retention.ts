import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { closeSync, constants, existsSync, lstatSync, openSync, readSync, readdirSync, realpathSync, unlinkSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";

const retentionMs = 7 * 24 * 60 * 60 * 1_000;
const previewFlag = "session-retention-dry-run";

function hasSessionHeader(path: string): boolean {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const chunk = Buffer.allocUnsafe(4096);
    const parts: Buffer[] = [];
    for (let scanned = 0; scanned < 1024 * 1024;) {
      const n = readSync(fd, chunk, 0, chunk.length, null);
      const end = chunk.subarray(0, n).indexOf(10);
      parts.push(Buffer.from(chunk.subarray(0, end < 0 ? n : end)));
      if (end >= 0 || !n) {
        try {
          const header = JSON.parse(Buffer.concat(parts).toString("utf8"));
          return header?.type === "session" && typeof header.id === "string";
        } catch { return false; }
      }
      scanned += n;
    }
    return false;
  } finally { closeSync(fd); }
}

async function isOnlyPi(pi: ExtensionAPI): Promise<boolean> {
  // Idle Pi processes don't keep their transcripts open.
  const { code, stdout } = await pi.exec("/usr/bin/pgrep", ["-a", "-u", String(userInfo().uid), "-x", "pi"], { timeout: 1_000 });
  return code === 0 && stdout.trim() === String(process.pid);
}

export default function (pi: ExtensionAPI) {
  pi.registerFlag(previewFlag, {
    description: "Report expired Pi sessions without deleting them",
    type: "boolean",
    default: false,
  });

  pi.on("session_start", async (event, ctx) => {
    if (event.reason !== "startup" || ctx.mode !== "tui") return;
    const dir = join(homedir(), ".pi", "agent", "sessions");
    const currentFile = ctx.sessionManager.getSessionFile();
    if (!currentFile || dirname(ctx.sessionManager.getSessionDir()) !== dir ||
        !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;

    const root = realpathSync(dir);
    const current = existsSync(currentFile) ? realpathSync(currentFile) : resolve(currentFile);
    const cutoff = Date.now() - retentionMs;
    const preview = pi.getFlag(previewFlag);
    let count = 0;

    try {
      for (const project of readdirSync(root, { withFileTypes: true })) {
        if (!project.isDirectory()) continue;
        const projectDir = join(root, project.name);
        for (const entry of readdirSync(projectDir, { withFileTypes: true })) {
          if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
          const path = join(projectDir, entry.name);
          if (path === current) continue;
          const before = lstatSync(path, { throwIfNoEntry: false });
          if (!before?.isFile() || before.mtimeMs >= cutoff || !hasSessionHeader(path)) continue;
          if (!preview) {
            if (!(await isOnlyPi(pi))) {
              ctx.ui.notify(`Session cleanup stopped: this must be the only running Pi. Deleted: ${count}.`, "info");
              return;
            }
            const after = lstatSync(path, { throwIfNoEntry: false });
            if (!after?.isFile() || after.ino !== before.ino || after.dev !== before.dev || after.ctimeMs !== before.ctimeMs || after.mtimeMs >= cutoff) continue;
            unlinkSync(path);
          }
          count++;
        }
      }
      if (preview || count > 0) {
        ctx.ui.notify(preview ? `Session cleanup dry run: ${count} expired.` : `Expired sessions deleted: ${count}.`, "info");
      }
    } catch (error) {
      ctx.ui.notify(`Session cleanup failed: ${String(error)}`, "warning");
    }
  });
}
