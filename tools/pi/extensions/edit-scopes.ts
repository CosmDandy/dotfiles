import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";

const snapshotLimit = 256 * 1024;
const scopeScript = fileURLToPath(new URL("./edit-scopes.lua", import.meta.url));
const languages = new Map(Object.entries({
  ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".jsx": "javascript",
  ".ts": "typescript", ".mts": "typescript", ".cts": "typescript", ".tsx": "tsx",
  ".py": "python", ".go": "go", ".rs": "rust", ".lua": "lua", ".sh": "bash", ".bash": "bash",
  ".md": "markdown", ".markdown": "markdown", ".toml": "toml",
}));

type Range = [start: number, end: number];
type DiffBlock = { old?: Range; new?: Range };
export type DiffScopeLabels = Record<string, string>;

export function editScopeLanguage(path: string): string | undefined {
  return languages.get(extname(path).toLowerCase());
}

export async function readEditSnapshot(path: string): Promise<string | undefined> {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > snapshotLimit) return undefined;
      const bytes = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== stat.size) return undefined;
      return bytes.subarray(0, offset).toString("utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

function verifiedBlocks(diff: string, before: string, after: string): DiffBlock[] | undefined {
  const oldLines = before.split("\n"), newLines = after.split("\n");
  const blocks: DiffBlock[] = [];
  let block: DiffBlock | undefined;
  let old = 0, next = 0;
  // The result can race another write. Require the stored diff to explain both snapshots,
  // including unchanged runs outside the hunks, before attributing a change to any scope.
  for (const line of diff.split("\n")) {
    if (/^ +\.\.\.$/.test(line)) { block = undefined; continue; }
    const match = /^([+\- ]) *(\d+) (.*)$/.exec(line);
    if (!match) return undefined;
    const [, sign, number, text] = match;
    const index = Number(number) - 1;
    const gap = index - (sign === "+" ? next : old);
    if (gap < 0 || old + gap > oldLines.length || next + gap > newLines.length) return undefined;
    if (gap) block = undefined;
    for (let i = 0; i < gap; i++) if (oldLines[old++] !== newLines[next++]) return undefined;
    if (sign !== "+" && oldLines[old++] !== text) return undefined;
    if (sign !== "-" && newLines[next++] !== text) return undefined;
    if (sign === " ") { block = undefined; continue; }
    if (!block) { block = {}; blocks.push(block); }
    const side = sign === "+" ? "new" : "old";
    const range = block[side] ??= [index, index];
    range[1] = index;
  }
  // The display diff omits newline-at-EOF markers.
  if (oldLines.slice(old).join("\n") !== newLines.slice(next).join("\n")) return undefined;
  return blocks;
}

export async function resolveEditScopes(diff: string, before: string, after: string, language: string,
    signal?: AbortSignal): Promise<DiffScopeLabels | undefined> {
  const blocks = verifiedBlocks(diff, before, after)?.slice(0, 6);
  if (!blocks?.length || signal?.aborted) return undefined;
  const payload = JSON.stringify({ before, after, language, blocks });
  return new Promise(done => {
    const child = execFile("nvim", ["--headless", "-u", "NONE", "-i", "NONE", "-l", scopeScript], {
      encoding: "utf8", timeout: 800, maxBuffer: 8 * 1024, signal,
    }, (error, output) => {
      if (error) { done(undefined); return; }
      try {
        const labels = JSON.parse(output) as (string | false)[];
        const scopes: DiffScopeLabels = {};
        for (const [i, block] of blocks.entries()) {
          const label = labels[i];
          if (typeof label !== "string" || !label) continue;
          if (block.old) scopes[`-${block.old[0] + 1}`] = label;
          if (block.new) scopes[`+${block.new[0] + 1}`] = label;
        }
        done(Object.keys(scopes).length ? scopes : undefined);
      } catch {
        done(undefined);
      }
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(payload);
  });
}
