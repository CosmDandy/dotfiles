import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { formatReadLineRange, getLanguageFromPath, getMarkdownTheme, highlightCode, isEditToolResult, isToolCallEventType } from "@earendil-works/pi-coding-agent";
import type { CodemodeToolDetails, ExtensionAPI, Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { type Color, colorToRgb, foregroundAnsi, mixColors, parseColor, rgbColor, Markdown, Text, sliceByColumn, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { BatchCall } from "./bash-batch.ts";
import type { ProgressReport } from "../agents/progress.ts";
import { registerSubagentChat } from "../subagents/chat-card.ts";
import { editScopeLanguage, readEditSnapshot, resolveEditScopes } from "./edit-scopes.ts";
import type { DiffScopeLabels } from "./edit-scopes.ts";
import { stripToolControls, toolStatusStyle } from "../tool-status.ts";
import { commandPreview, type CommandPreview } from "../command-preview.ts";

const pulseInterval = 120;
const coastMs = 360;
const flashMs = 420;
const glowMs = 1500;
const revealMs = 210;
const timingInset = 3;
const minToolTimingMs = 10_000;
const bashPreviewDelayMs = 250;
const codemodePreviewDelayMs = 600;
const codemodePreviewRows = 8;
const shellLabel = "shell";
const shellSeparator = " · ";
const bashTailRows = 5;
const sshTailRows = 10;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// Keep contrast subtle: lighter than the Solarized dark canvas, darker than the light canvas.
const expandedBackgrounds = { dark: rgbColor(10, 51, 62), light: rgbColor(241, 234, 215) };
const lightTimingBackground = rgbColor(255, 249, 234);

function progressRows(reports: ProgressReport[], theme: Theme, expanded: boolean, padding: string, width: number) {
  const lines: string[] = [];
  const add = (text: string, indent = "") => {
    if (expanded) lines.push(...indentedLines(text, padding + " " + indent, width));
    else lines.push(truncateToWidth(padding + "  " + text, width));
  };
  const priority = ({ plan }: ProgressReport) => plan.decision ? 0 : plan.blocker ? 1
    : plan.items.some(item => item.state === "active") ? 2 : plan.items.some(item => item.state === "pending") ? 3 : 4;
  const ordered = reports.toSorted((a, b) => priority(a) - priority(b));
  for (const { label, plan } of expanded ? ordered : ordered.slice(0, 8)) {
    const { items, blocker, decision } = plan;
    const current = items.find(item => item.state === "active") ?? items.find(item => item.state === "pending");
    const done = items.filter(item => item.state === "done").length;
    const title = clean(label).replace(/\s+/g, " ");
    const mark = decision ? theme.fg("warning", "?") : blocker ? theme.fg("warning", "!")
      : !current ? theme.style("✓", toolStatusStyle(theme, "success")) : theme.fg("muted", current.state === "active" ? "●" : "◌");
    const summary = decision?.question ?? blocker ?? current?.outcome;
    add(mark + " " + theme.fg("muted", done + "/" + items.length) + " " + theme.fg("toolOutput", title) +
      (!expanded && summary ? theme.fg(blocker ? "warning" : "muted", " · " + clean(summary)) : ""));
    if (!expanded) continue;
    for (const item of items) {
      const icon = item.state === "done" ? "✓" : item.state === "active" ? "●" : "◌";
      add(theme.fg("toolOutput", icon + " " + clean(item.outcome)), "  ");
      if (item.evidence) add(theme.fg("muted", "Evidence: " + clean(item.evidence)), "    ");
      if (item.nextCheck) add(theme.fg("muted", "Next: " + clean(item.nextCheck)), "    ");
    }
    if (blocker) add(theme.fg("warning", "Blocked: " + clean(blocker)), "  ");
    if (decision) {
      add(theme.fg("warning", "Decision: " + clean(decision.question)), "  ");
      add(theme.fg("muted", "Alternative: " + clean(decision.alternative)), "  ");
    }
  }
  if (!expanded && reports.length > 8) add(theme.fg("muted", "… " + (reports.length - 8) + " more"));
  if (!reports.length) add(theme.fg("muted", "No progress reported"));
  return expandedRows(lines, expanded, width, theme);
}

function compactToolWidth(width: number): number {
  return Math.max(1, Math.floor(width * 0.7));
}

function expandedRows(rows: string[], expanded: boolean, width: number, theme: Theme): string[] {
  if (!expanded) return rows;
  const bg = expandedBackgrounds[theme.appearance];
  const open = theme.style("", { bg }).replace(/\x1b\[49m$/, "");
  return rows.map(row => {
    const padding = " ".repeat(Math.max(0, width - visibleWidth(row)));
    return theme.style(row.replace(/\x1b\[(?:0|49)?m/g, reset => reset + open) + padding, { bg });
  });
}

function argumentColor(theme: Theme) {
  return theme.appearance === "dark" ? rgbColor(88, 110, 117) : theme.colors.dim;
}

function toolNameStyle(name: string, theme: Theme, normal = theme.colors.toolTitle) {
  if (name === "read" || listTools.has(name)) return { fg: argumentColor(theme), bold: false };
  if (name === "edit" || name === "write") return { fg: theme.appearance === "dark" ? rgbColor(181, 137, 0) : rgbColor(150, 110, 0), bold: true };
  return { fg: normal, bold: true };
}

type Finish = { step: number; age: number; rows: string[]; heading?: Color };

function finishColor(theme: Theme, base: Color, age: number, failed: boolean) {
  const flash = (peak: number) => Math.max(0, 1 - Math.abs(age - peak) / 120);
  const strength = failed ? flash(60) + 0.8 * flash(300) : 0.6 * (1 - age / glowMs) ** 2;
  const light = theme.appearance === "light";
  const ink = failed ? light ? rgbColor(215, 25, 30) : rgbColor(255, 67, 60)
    : light ? rgbColor(0, 110, 97) : rgbColor(135, 231, 195);
  return mixColors(base, ink, strength, "srgb");
}

function runningPulse(title: string, theme: Theme, step: number, strongLightPulse: boolean, nameLength = 0, sweepColumns?: number, toolName = "", finish?: Finish): string {
  const text = stripVTControlCharacters(title);
  const start = text.match(/^ */)![0];
  const content = text.slice(start.length);
  const segments = [...graphemes.segment(content)];
  if (segments.length === 0) return text;
  const length = sweepColumns ?? visibleWidth(text) - start.length;
  const detailColor = colorToRgb(finish?.heading ?? (sweepColumns === undefined ? argumentColor(theme) : theme.colors.toolOutput));
  const style = finish?.heading ? { fg: finish.heading, bold: false }
    : finish && toolName === "codemode" ? { fg: metadataColor(theme, sweepColumns !== undefined), bold: false }
    : toolNameStyle(toolName, theme, sweepColumns === undefined ? theme.colors.toolTitle : theme.colors.toolOutput);
  const nameColor = colorToRgb(finish && toolName !== "bash" ? finishColor(theme, style.fg, finish.age, false) : style.fg);
  const offset = toolName === "bash" ? commandPrefix.exec(content)?.[0].length ?? 0 : 0;
  // Compact calls need a complete sweep before they disappear; wide rows need small steps between frames.
  const duration = Math.max(8, Math.round(6 + length / 3));
  const cycle = sweepColumns === undefined ? Math.min(36, duration) : duration;
  const phase = (step % cycle) / cycle;
  const position = 1 - Math.abs(2 * phase - 1);
  const coast = finish ? Math.min(1, finish.age / coastMs) : 0;
  const edge = phase < 0.5 ? 1 : 0;
  const peak = (position + (edge - position) * (1 - (1 - coast) ** 2)) * ((sweepColumns ?? segments.length) - 1);
  const spread = Math.max(1.5, sweepColumns === undefined ? Math.min(16, length * 0.26) : length / 3);
  const contrast = Math.max(18, 34 - Math.round(length / 3)) * (sweepColumns === undefined ? 0.45 : 1);
  let output = start, run = "", previous = 0, inName = false;
  const paint = (value: string, shade: number) => {
    const { r, g, b } = inName ? nameColor : detailColor;
    const shift = (channel: number) => Math.max(0, Math.min(255, channel + shade));
    return theme.style(value, { fg: rgbColor(shift(r), shift(g), shift(b)), bold: inName && style.bold });
  };
  let column = sweepColumns === undefined ? 0 : start.length;
  for (const { index, segment } of segments) {
    const cells = sweepColumns === undefined ? 1 : visibleWidth(segment);
    const distance = Math.min(1, Math.abs(column + (cells - 1) / 2 - peak) / spread);
    const wave = Math.cos(distance * Math.PI);
    const separator = segment === "·" && (index === 0 || content[index - 1] === " ")
      && (index + 1 === content.length || content[index + 1] === " " || content.slice(index + 1) === "…");
    const shade = separator ? 0 : Math.round((1 - coast) * contrast * (strongLightPulse ? -1.5 * (wave + 1) : wave));
    const nextName = index >= offset && index < offset + nameLength;
    if ((shade !== previous || nextName !== inName) && run) { output += paint(run, previous); run = ""; }
    run += segment;
    column += cells;
    previous = shade;
    inName = nextName;
  }
  return output + paint(run, previous);
}

function clean(text: string): string {
  return stripToolControls(text).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

function shellLog(text: string): string {
  // Keep SGR colors, not cursor moves, window commands or other terminal controls.
  return text.split(/(\x1b\[[0-9;:]{0,64}m)/g)
    .map((part, index) => index % 2 ? part : clean(part).replace(/[\x80-\x9f]/g, ""))
    .join("");
}

function preview(args: Record<string, unknown>): string {
  const value = args.path ?? args.file_path ?? args.command ?? args.pattern ?? args.query ?? args.url ?? args.title;
  return clean(typeof value === "string" ? value : "").replace(/\s+/g, " ").trim();
}

function shortenPath(path: string, marker: string, minWidth: number, maxWidth: number): string {
  const prefix = maxWidth - visibleWidth(marker) >= minWidth ? marker : "";
  const room = maxWidth - visibleWidth(prefix);
  const width = visibleWidth(path);
  if (width <= room) return prefix + path;
  return prefix + "…" + (room > 1 ? sliceByColumn(path, width - room + 1, room - 1, true) : "");
}

function resolveToolPath(path: string, cwd: string): string | undefined {
  let target = path.replace(/^@/, "").replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ");
  if (target === "~" || target.startsWith(`~${sep}`)) target = join(homedir(), target.slice(1));
  if (target.startsWith("file://")) {
    try { target = fileURLToPath(target); } catch { return undefined; }
  }
  return resolve(cwd, target);
}

const listTools = new Set(["grep", "find", "ls"]);

function listTarget(name: string, args: Record<string, unknown>, expanded: boolean, project: ProjectPaths): string {
  const path = typeof args.path === "string" ? args.path : ".";
  const scope = !expanded && isAbsolute(path) ? projectPath(path, project) : path;
  const pattern = typeof args.pattern === "string" ? args.pattern : "";
  const options = [args.literal && "literal", args.ignoreCase && "ignore case", args.context && `context ${args.context}`, args.limit && `limit ${args.limit}`];
  return [name !== "ls" && pattern, scope, args.glob, ...options].filter(value => typeof value === "string" && value)
    .map(value => clean(String(value)).replace(/\s+/g, " ")).join(" · ");
}

function listOutput(name: string, output: string, theme: Theme): string {
  return output.split("\n").map(line => {
    if (name === "grep") {
      const hit = /^(.+?:\d+: )(.*)$/.exec(line);
      return hit ? quietMetadata(theme, hit[1], true) + theme.fg("toolOutput", hit[2]) : quietMetadata(theme, line, true);
    }
    if (line.endsWith("/")) return theme.fg("accent", line);
    const split = line.lastIndexOf("/") + 1;
    return quietMetadata(theme, line.slice(0, split), true) + theme.fg("toolOutput", line.slice(split));
  }).join("\n");
}

function listSummary(name: string, output: string, details?: Record<string, unknown>): string {
  const limited = Boolean(details?.truncation || details?.matchLimitReached || details?.resultLimitReached || details?.entryLimitReached);
  const rows = (limited ? output.split("\n\n[")[0] : output).trimEnd().split("\n");
  const count = name === "grep" ? rows.filter(row => /^.+?:\d+: /.test(row)).length
    : !output || (name === "find" ? output === "No files found matching pattern" : output === "(empty directory)") ? 0 : rows.length;
  const noun = name === "grep" ? (count === 1 ? "match" : "matches") : name === "find" ? (count === 1 ? "file" : "files") : (count === 1 ? "entry" : "entries");
  return `${count} ${noun}${limited ? " (limited)" : ""}`;
}

type ShellSearch = { noun: "match line" | "path"; scope: string };

function shellSearch(command: unknown): ShellSearch | undefined {
  // Recognize only direct invocations; output from a pipeline or script has no reliable search count.
  if (typeof command !== "string" || /[\n\r|;&<>`$\\]/.test(command)) return undefined;
  const words = command.trim().match(/'(?:[^']*)'|"(?:[^"]*)"|[^\s'"]+/g) ?? [];
  const [name, ...args] = words;
  const unquote = (word: string) => word.replace(/^(?:'(.*)'|"(.*)")$/, "$1$2");
  if (name === "find") {
    const stop = args.findIndex(word => word.startsWith("-"));
    const paths = stop < 0 ? args : args.slice(0, stop);
    for (let i = Math.max(0, stop); stop >= 0 && i < args.length; i++) {
      if (args[i] === "-print") continue;
      if (!/^-((i?name)|(i?path)|type|maxdepth|mindepth)$/.test(args[i]) || !args[i + 1]) return undefined;
      i++;
    }
    if (paths.length) return { noun: "path", scope: paths.map(unquote).join(" ") };
  }
  if (name === "rg") {
    let files = false, explicitPattern = false;
    const operands: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const word = args[i];
      if (word === "--") { operands.push(...args.slice(i + 1)); break; }
      if (word === "--files" || word === "-l" || word === "--files-with-matches") { files = true; continue; }
      if (/^-[nHiFwsS]+$/.test(word) || /^--(?:line-number|no-heading|hidden|fixed-strings|ignore-case|smart-case|with-filename)$/.test(word)) continue;
      if (["-g", "--glob", "-t", "--type", "-e", "--regexp"].includes(word) && args[i + 1]) {
        if (word === "-e" || word === "--regexp") explicitPattern = true;
        i++;
        continue;
      }
      if (word.startsWith("-")) return undefined;
      operands.push(word);
    }
    const listFiles = args.includes("--files");
    if (!listFiles && !explicitPattern && !operands.length) return undefined;
    const paths = operands.slice(listFiles || explicitPattern ? 0 : 1);
    return { noun: files ? "path" : "match line", scope: paths.map(unquote).join(" ") || "." };
  }
  return undefined;
}


function shellProgram(command: string): string | undefined {
  const word = /^[ \t]*(?:sudo[ \t]+)?([\w./-]+)(?=[ \t]|\\\r?\n|$)/.exec(command.trimEnd())?.[1];
  return word && basename(word);
}


type ShellLink = ";" | "&&" | "||" | "|" | "|&";
type ShellStep = { link: ShellLink; words: string[]; redirected: boolean; heredoc?: string };
type BashPreview = { prefix?: string; steps: ({ link: ShellLink; text: string; head: string } & Partial<CommandPreview>)[]; badges: string[] };

const compoundShellWords = /^(?:\{|\}|!|\[\[|\]\]|if|then|elif|else|fi|for|while|until|select|case|esac|do|done|function|coproc|time)$/;

type BashPreviewMode = "local" | "remote" | "prefix" | "generating";

function scanShellSteps(source: string, mode: BashPreviewMode = "local", argument?: (token: string, offset: number) => void): { steps: ShellStep[]; heredoc?: number; tail?: ShellLink } | undefined {
  // This is a display-only lexer, not a shell parser. Unsupported syntax keeps the original preview.
  const space = /(?:[ \t\r]|\\\r?\n)+/y;
  const word = /(?:[^\s'"\\|;&<>()\x60$]+|\$\{[A-Za-z_]\w*\}|\$(?![({\[])|'[^']*'|"(?:[^"\\\x60$]|\$\{[A-Za-z_]\w*\}|\$(?![({\[])|\\[\s\S])*"|\\(?:\r?\n|[^\r\n]))+/y;
  const operator = /&&|\|\||\|&|[;|]/y;
  const redirect = /(?:&>>?|[0-9]*(?:<<<|<<-|<<|<&|<>|>>|>&|>\||[<>]))/y;
  const eat = (pattern: RegExp, at: number) => {
    pattern.lastIndex = at;
    return pattern.exec(source)?.[0];
  };
  const steps: ShellStep[] = [];
  let tail: ShellLink | undefined;
  let current: ShellStep = { link: ";", words: [], redirected: false };
  const docs: { delimiter: string; stripTabs: boolean; quoted: boolean }[] = [];
  let heredoc: number | undefined;
  const end = (link: ShellLink) => {
    steps.push(current);
    current = { link, words: [], redirected: false };
  };
  let i = 0;
  while (i < source.length) {
    const whitespace = eat(space, i);
    if (whitespace) { i += whitespace.length; continue; }
    if (source[i] === "#") {
      const newline = source.indexOf("\n", i);
      i = newline < 0 ? source.length : newline;
      continue;
    }
    if (source[i] === "\n") {
      if (current.redirected && !current.words.length) return;
      if (current.words.length) end(";");
      i++;
      for (const { delimiter, stripTabs, quoted } of docs) {
        let closed = false;
        while (i < source.length) {
          const newline = source.indexOf("\n", i);
          const next = newline < 0 ? source.length : newline;
          const line = source.slice(i, next);
          i = next + 1;
          // In an unquoted heredoc, a line continuation can join a would-be closing delimiter.
          if (!quoted && /(?:^|[^\\])(?:\\\\)*\\$/.test(line)) return;
          if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) { closed = true; break; }
          heredoc = (heredoc ?? 0) + 1;
        }
        if (!closed) return;
      }
      docs.length = 0;
      continue;
    }
    const sep = eat(operator, i) as ShellLink | undefined;
    if (sep) {
      if (!current.words.length) return;
      if (mode === "generating" && !source.slice(i + sep.length).trim()) break;
      if (mode === "prefix" && !["cd", "set", "umask", "export"].includes(current.words[0])) {
        if (docs.length || sep !== "&&" && !(sep === "|" && current.words[0] === "ssh")) return;
        tail = sep;
        break;
      }
      end(sep);
      i += sep.length;
      continue;
    }
    const op = eat(redirect, i);
    if (op) {
      i += op.length;
      i += eat(space, i)?.length ?? 0;
      const target = source[i] !== "#" && eat(word, i);
      if (!target) return;
      i += target.length;
      current.redirected = true;
      if (/(?:^|\d)<<-?$/.test(op)) {
        const marker = /^(['"]?)([\w-]+)\1$/.exec(target);
        if (!marker) return;
        docs.push({ delimiter: marker[2], stripTabs: op.endsWith("-"), quoted: Boolean(marker[1]) });
        current.heredoc = (current.heredoc ?? "") + " " + op + target;
        heredoc ??= 0;
      } else {
        if (/[&]$/.test(op)) current.words.push(op + target);
        else current.words.push(op, target);
      }
      continue;
    }
    const temporary = "UserKnownHostsFile=$(mktemp)";
    let token = current.words[0] === "ssh" && current.words.at(-1) === "-o" && source.startsWith(temporary, i)
      && /\s/.test(source[i + temporary.length] ?? "") ? temporary : eat(word, i);
    if (mode === "generating") {
      const unfinished = eat(/(?:'[^']*|"(?:[^"\\]|\\[\s\S])*)$/y, i + (token?.length ?? 0));
      if (unfinished) token = (token ?? "") + unfinished;
    }
    if (!token) return;
    // A continued word can include the file descriptor for the following redirect.
    if (/\\\r?\n/.test(token) && /[<>]/.test(source[i + token.length] ?? "")) return;
    if (argument && current.words.length && !current.words.every(word => shellAssignment.test(word))) argument(token, i);
    current.words.push(token);
    i += token.length;
  }
  if (current.words.length) end(";");
  if (docs.length || current.link !== ";" || !steps.length) return;
  for (const { words } of steps) {
    const program = words.find(token => !shellAssignment.test(token));
    if (!words.length || program && compoundShellWords.test(program)) return;
  }
  return { steps, heredoc, tail };
}

const shellAssignment = /^([A-Za-z_]\w*)=(.*)$/s;
const shellLiteral = (word: string): string | undefined => /^'[^']*'$/.test(word) || /^"[^"$\\\x60]*"$/.test(word)
  ? word.slice(1, -1) : /^[\w./:@%,+= -]+$/.test(word) && !word.includes(" ") ? word : undefined;

function shellDisplayWord(word: string, vars?: Map<string, string>): string {
  const reference = /^"\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})(\/[\w./-]*)?"$/.exec(word);
  const value = reference && vars?.get(reference[1] ?? reference[2]);
  const literal = value !== undefined && value !== null ? value + (reference?.[3] ?? "") : shellLiteral(word);
  if (literal && /^(?:\/|\.\.?\/)/.test(literal) && visibleWidth(literal) > 36) {
    const path = shortenPath(literal, "", 0, 32).replace(/^…[^/]*\//, "…/");
    return word.startsWith('"') || word.startsWith("'") ? word[0] + path + word[0] : path;
  }
  return word.replace(/\\\r?\n/g, "").replace(/\s*\r?\n\s*/g, " ");
}

function shellSetup(words: string[]): boolean {
  if (words[0] !== "set" || words.length < 2) return false;
  for (let i = 1; i < words.length; i++) {
    if (/^[+-][eEufx]+$/.test(words[i])) continue;
    if (!/^[+-][eEufx]*o$/.test(words[i]) || words[++i] !== "pipefail") return false;
  }
  return true;
}

function wrappedCommand(source: string) {
  const start = /^(?:export \w+=(?:"\$[\w/.-]+"|[\w/.-]+)\n)?(?:\w+=\$\(mktemp\) (&&) \(|\(\w+=\$\(mktemp -d\) \|\| exit 1; )trap 'rm -f [^'\n]+' EXIT; /.exec(source);
  if (!start || !source.trimEnd().endsWith(")")) return;
  const inner = source.trimEnd().slice(start[0].length, -1);
  const setup = /^(?:(?:timeout \d+ )?ssh-add -L \| awk '[^'\n]+'|printf '%s\\n' '[^'\n]+') > "\$[\w./-]+"; (?:test -s "\$\w+" && )?/.exec(inner);
  if (!setup) return;
  const command = inner.slice(setup[0].length).replace(/^if ! test -s "\$\w+"; then ssh-add -L \| awk '[^'\n]+' > "\$\w+"; fi; /, "");
  if (/^(?:ssh |ANSIBLE_SSH_ARGS="[^"\\\n]+" ansible-playbook )/.test(command)) {
    const prefix = start[1] || setup[0].endsWith("&& ") ? "… && " : "… || exit 1; ";
    return { command, prefix };
  }
}

function bashPreview(command: string, mode: BashPreviewMode = "local"): BashPreview | undefined {
  const remote = mode === "remote";
  const wrapped = remote ? undefined : wrappedCommand(command);
  const subshell = !remote && command.startsWith("(ssh ") && command.trimEnd().endsWith(")");
  const parsed = scanShellSteps(subshell ? command.trimEnd().slice(1, -1) : wrapped?.command ?? command, mode);
  if (!parsed || (wrapped || subshell) && parsed.steps.length !== 1) {
    if (mode !== "local" || !/^\s*\(?ssh\s/.test(wrapped?.command ?? command)) return;
    return { steps: [{ link: ";", text: "ssh …", brief: "ssh …", head: "ssh" }], badges: [] };
  }
  const { steps, heredoc, tail } = parsed;
  if (mode === "prefix" && !tail) return;
  const vars = new Map<string, string>();
  let i = 0, cwd = "", setup = false, env = false, partialGuard = false;
  for (; i + 1 < steps.length; i++) {
    const { words, link, redirected } = steps[i];
    const next = steps[i + 1].link;
    if (redirected || ![";", "&&"].includes(link) || ![";", "&&"].includes(next)) break;
    const dir = words[0] === "cd" && words.length === 2 && !words[1].startsWith("-") && shellLiteral(words[1]);
    const exporting = words[0] === "export" && words.length > 1 && words.slice(1).every(word => shellAssignment.test(word));
    // A single badge cannot describe a fallback or a later unconditional command.
    if (next === "&&" && steps.slice(i + 2).some(step => step.link === "||")) break;
    const mask = words[0] === "umask" && words.length === 2 && /^0?[0-7]{3}$/.test(words[1]);
    if (next === "&&" && steps.slice(i + 2).some(step => step.link === ";")) {
      if (!dir && !exporting && !mask) break;
      partialGuard = true;
    } else if (partialGuard) break;
    const assignments = words.slice(exporting ? 1 : 0).map(word => shellAssignment.exec(word));
    if (assignments.every(Boolean)) {
      for (const match of assignments) {
        const value = exporting ? undefined : shellLiteral(match![2]);
        if (value === undefined) vars.delete(match![1]);
        else vars.set(match![1], value);
      }
      env ||= !exporting || !cwd;
    } else if (mask || shellSetup(words)) {
      setup = true;
    } else if (dir) {
      if (!partialGuard) cwd = shellDisplayWord(words[1], vars);
    } else if (next !== "&&" || !(words[0] === "test" || words[0] === "[" && words.at(-1) === "]")) {
      break;
    }
  }
  const inlineScript = (words: string[]) => words.some(word => /^(?:.*\/)?(?:ba|da|z|fi|k)?sh$|^(?:.*\/)?(?:python[\d.]*|node|ruby|perl|php|lua)$/.test(word))
    && words.some(word => /^(?:-[a-zA-Z]*[ceEp]|--eval|--print|--command)/.test(word));
  if ((remote || tail && steps[i].words[0] !== "ssh") && steps.slice(i).some(({ words }) =>
    words.some(word => shellAssignment.test(word)) || inlineScript(words))) return;
  let shortened = false;
  const summarized = steps.slice(i).map<BashPreview["steps"][number]>(({ words, link, heredoc: suffix = "" }, index) => {
    let start = 0;
    if (index === 0) {
      const wrapper = words[0] === "env" && shellAssignment.test(words[1]);
      start = words.findIndex((word, at) => !(wrapper && at === 0) && !shellAssignment.test(word));
      if (start > 0 && !(wrapper && words[start].startsWith("-"))) env = true;
      else start = 0;
    }
    if (mode === "generating" && (words[start] === "export" || words[start] === "env" || shellAssignment.test(words[start]) || inlineScript(words))) {
      const text = words[start].split("=", 1)[0];
      return { link, text, head: text };
    }
    const display = words.slice(start).map(word => {
      const text = shellDisplayWord(word, index === 0 ? vars : undefined);
      shortened ||= text !== word;
      return text;
    });
    const detail = commandPreview(display, remote ? undefined : source => {
      const nested = bashPreview(source, "remote");
      if (!nested) return;
      const [first, ...rest] = nested.steps;
      if (rest.some(step => step.scope)) return;
      const tail = rest.map(step => " " + step.link + " " + step.text).join("");
      const scope = [first.scope, ...nested.badges].filter(Boolean).join(" · ");
      const short = rest.map(step => " " + step.link + " " + (step.link === "|" && /^(?:awk|cut|grep|head|tail) /.test(step.text) ? "…" : step.brief ?? step.text)).join("");
      const prefix = nested.prefix ?? "";
      return { text: prefix + first.text + tail, brief: prefix + (first.brief ?? first.text) + short, scope, priority: first.priority, change: first.change };
    }, words.slice(start));
    if (mode === "generating" && !detail) return { link, text: display[0], head: display[0] };
    if ((remote || tail && display[0] !== "ssh") && (!detail || display.some(word => /^(?:.*\/)?(?:g?awk|mawk|sed)$/.test(word)))) {
      const text = detail ? display[0] + " …" : "…";
      return { link, text, brief: text, head: text };
    }
    const path = display.findIndex(word => /^['"]?…\//.test(word));
    const text = (detail?.text ?? display.join(" ")) + suffix;
    const brief = detail && detail.brief + suffix;
    const head = (detail?.target || detail?.priority?.length) && brief || display.slice(0, path < 0 ? 1 : path + 1).join(" ");
    return { ...detail, link, text, brief, head };
  });
  if (tail) {
    const [first] = summarized;
    if (summarized.length !== 1 || !first.brief || first.brief === "…" || /^(?:cd|export|set|umask) /.test(first.brief)) return;
    first.text += " " + tail + " …";
    first.brief += " " + tail + " …";
    first.head = first.brief;
    first.target = true;
  }
  const lines = heredoc !== undefined && heredoc + (heredoc === 1 ? " line" : " lines");
  const prefix = wrapped?.prefix ?? (summarized[0].link === "&&" ? "… && " : "");
  const badges = [cwd && "cwd " + cwd, lines, env && "env", setup && !cwd && "setup"].filter((item): item is string => Boolean(item));
  if (mode === "local" && !summarized[0].brief && summarized.length === 1 && !prefix && !badges.length && !shortened && !command.includes("\n")) return;
  return { prefix, steps: summarized, badges };
}

function fitCommand(text: string, width: number, priority?: string[]) {
  const suffix = / …\/[^/\s]+(\.[a-z0-9]{1,6})$/i.exec(text);
  if (suffix && visibleWidth(text) > width && visibleWidth(text.slice(0, suffix.index)) + 6 + suffix[1].length <= width) {
    return truncateToWidth(text, width - suffix[1].length, "…") + suffix[1];
  }
  const clipped = truncateToWidth(text, width);
  if (!priority?.length || clipped === text || priority.every(flag => clipped.includes(" " + flag))) return clipped;
  const offset = text.indexOf(" " + priority[0]);
  if (offset < 0) return clipped;
  const mode = priority.find(flag => /^(?:--dry-run|--?(?:syntax-)?check|--list-hosts|--list-tasks|-[vD]*C|-[avrihHz]*n)/.test(flag));
  const choices = [text.slice(offset), " " + priority.join(" "), " " + (mode ?? priority[0])];
  const head = visibleWidth(text.split(" ", 1)[0]) + 1;
  const keep = choices.find(suffix => visibleWidth(suffix) + Math.max(6, head) <= width)
    ?? choices.find(suffix => visibleWidth(suffix) + 6 <= width);
  return keep ? truncateToWidth(text.slice(0, offset), width - visibleWidth(keep), "…") + keep : clipped;
}

function focusIndex(steps: BashPreview["steps"]) {
  const change = steps.findLastIndex(step => step.change);
  if (change >= 0) return change;
  const check = steps.findLastIndex(step => step.target && step.priority?.length);
  if (check >= 0) return check;
  return steps[0].target ? 0 : Math.max(0, steps.findLastIndex(step => step.priority?.length));
}

function bashPreviewLine(preview: BashPreview, width: number) {
  const { steps } = preview;
  const first = steps[0];
  const important = focusIndex(steps);
  const second = steps[Math.max(1, important)];
  const link = important > 1 ? " " + steps[1].link + " … " + second.link + " " : " " + second?.link + " ";
  const leading = preview.prefix ?? "";
  const extra = (shown: number) => {
    const count = steps.length - shown;
    return count > 0 ? ` · +${count} ${count === 1 ? "step" : "steps"}` : "";
  };
  const room = width - leading.length;
  const before = first.scope && first.scope !== second?.scope ? " · " + first.scope : "";
  const after = second?.scope ? " · " + second.scope : "";
  const joined = second && first.text + before + link + second.text;
  const brief = second && (first.brief ?? first.text) + before + link + (second.brief ?? second.text);
  const pair = joined && [joined, brief].find(value => visibleWidth(value + after) + extra(2).length <= room);
  const focus = !pair && important > 0;
  const step = focus ? second : first;
  const operator = focus ? "… " + step.link + " " : leading;
  const minimum = step.priority?.reduce((size, flag) => Math.max(size, visibleWidth(flag) + 7), 8) ?? 8;
  const prefix = !pair && width - operator.length < minimum ? "" : operator;
  const more = pair ? extra(2) : Math.max(minimum, visibleWidth(step.head), Math.min(20, visibleWidth(step.brief ?? step.text))) + extra(1).length + prefix.length <= width ? extra(1) : "";
  const available = Math.max(0, width - more.length - prefix.length);
  const scoped = step.scope ? visibleWidth(step.scope) + 3 : 0;
  const compact = step.brief && (visibleWidth(step.text) > available || scoped && visibleWidth(step.text) + scoped > available
    && !step.brief.includes("…") && visibleWidth(step.brief) + scoped <= available);
  const text = pair ? leading + pair : prefix + fitCommand(compact && step.brief ? step.brief : step.text, available, step.priority);
  let badges = "";
  for (const badge of [pair ? second.scope : step.scope, ...preview.badges]) {
    if (!badge) continue;
    const next = badges + " · " + badge;
    if (visibleWidth(text) + visibleWidth(next) + more.length <= width) badges = next;
  }
  return { text, badges, more };
}

const commandPrefix = /^… (?:\|\| exit 1;|&&|\|\||;|\|&?) /;

function commandLine(preview: BashPreview, width: number, theme: Theme, error?: ReturnType<typeof toolStatusStyle>) {
  const { text, badges, more } = bashPreviewLine(preview, Math.max(0, width));
  const prefix = commandPrefix.exec(text)?.[0] ?? "";
  const title = text.slice(prefix.length).split(" ", 1)[0];
  const line = quietMetadata(theme, prefix) + (error ? theme.style(title, error) : theme.fg("toolTitle", theme.bold(title)))
    + theme.style(text.slice(prefix.length + title.length), { fg: argumentColor(theme) });
  return { line: truncateToWidth(line + quietMetadata(theme, badges), Math.max(0, width - more.length)), more, title };
}

function elapsedLabel(durationMs: number | undefined, limit?: number): string {
  if (durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= minToolTimingMs)
    return `${(durationMs / 1000).toFixed(1)}${limit === undefined ? "" : ` / ${limit}`} s`;
  return limit === undefined ? "" : `limit ${limit} s`;
}

function mcpSummary(output: string, structured: unknown): string {
  let data = structured;
  if (data === undefined && /^[\[{]/.test(output.trimStart())) {
    try { data = JSON.parse(output); } catch { /* Unstructured text has no reliable count. */ }
  }
  const record = data as Record<string, unknown> | null | undefined;
  const items = Array.isArray(data) ? data : [record?.results, record?.items, record?.matches].find(Array.isArray);
  return Array.isArray(items) ? `${items.length} ${items.length === 1 ? "result" : "results"}` : "Done";
}

function knowledgeResponse(output: string, structured: unknown): Record<string, unknown> | undefined {
  const parse = (value: unknown): unknown => {
    if (typeof value !== "string") return value;
    try { return JSON.parse(value); } catch { return undefined; }
  };
  const data = parse(structured ?? output);
  if (!data || typeof data !== "object") return undefined;
  const record = data as Record<string, unknown>;
  const result = "result" in record ? parse(record.result) : record;
  return result && typeof result === "object" ? result as Record<string, unknown> : undefined;
}

type KnowledgeCard = { summary: string; fields: [string, string][] };

function knowledgeCard(action: string, data: Record<string, unknown> | undefined): KnowledgeCard | undefined {
  if (!data) return undefined;
  const proposal = action === "propose_note" || action === "propose_edit" || action === "stage_section";
  if (proposal || action === "resolve_target") {
    const status = proposal ? data.state : data.state ?? data.source;
    const states: Record<string, string> = { staged: "Draft staged", unchanged: "No change", withdrawn: "Draft withdrawn",
      conflict: "Conflict", disabled: "Writing disabled", ambiguous: "Ambiguous target", unknown: "Unknown target",
      draft: "Draft", publishing: "Pending delivery", published: "Published note", review: "Open review" };
    const summary = typeof status === "string" && Object.hasOwn(states, status) ? states[status] : undefined;
    const fields: KnowledgeCard["fields"] = [];
    if (typeof data.error === "string") fields.push(["Reason", data.error]);
    if (typeof data.path === "string") fields.push(["Note", data.path]);
    if (typeof data.heading === "string") fields.push(["Section", data.heading]);
    if (typeof data.topic === "string") fields.push(["Topic", data.topic]);
    if (action === "resolve_target") {
      if (typeof data.body === "string" && data.body) fields.push(["Body", data.body]);
      if (typeof data.pr === "string") fields.push(["Existing review", data.pr]);
      if (data.can_create_child === true && !data.body) return { summary: "Eligible for first fact", fields };
    }
    if (summary || typeof data.error === "string") return { summary: summary ?? "Not applied", fields };
    // Use legacy synchronous PR fields only when no queue state is present.
    if (!proposal || status !== undefined || typeof data.new_pr !== "boolean"
        || typeof data.pr !== "string" || typeof data.path !== "string") return undefined;
    const number = /\/pull\/(\d+)\/?$/.exec(data.pr)?.[1];
    fields.push(["Pull request", data.pr]);
    if (typeof data.branch === "string") fields.push(["Branch", data.branch]);
    return { summary: `${data.new_pr ? "Opened" : "Updated"} PR${number ? ` #${number}` : ""}`, fields };
  }
  if (action === "list_proposals" && Array.isArray(data)) {
    const fields: KnowledgeCard["fields"] = [];
    for (const item of data) {
      if (typeof item?.topic !== "string" || typeof item.pr !== "string") return undefined;
      fields.push([item.topic, item.pr]);
    }
    return { summary: `${data.length} open ${data.length === 1 ? "PR" : "PRs"}`, fields };
  }
  if (action === "related") {
    const fields: KnowledgeCard["fields"] = [];
    let total = 0;
    for (const [key, label] of [["parents", "Parents"], ["children", "Children"], ["links_out", "Outgoing"], ["backlinks", "Backlinks"]]) {
      const items = data[key];
      if (!Array.isArray(items)) return undefined;
      const paths = items.map(item => item?.path ?? item?.name);
      if (!paths.every(path => typeof path === "string")) return undefined;
      total += items.length;
      if (paths.length) fields.push([label, paths.join("\n")]);
    }
    return { summary: `${total} ${total === 1 ? "relation" : "relations"}`, fields };
  }
  if (action === "status" && typeof data.notes === "number") {
    const fields: KnowledgeCard["fields"] = [];
    for (const [key, label] of [["notes", "Notes"], ["chunks", "Chunks"], ["edges", "Edges"], ["unresolved_links", "Unresolved links"], ["multi_parent_notes", "Multi-parent notes"], ["last_sync", "Last sync"]]) {
      const value = data[key];
      if (typeof value === "number" || typeof value === "string") fields.push([label, String(value)]);
    }
    if (Array.isArray(data.parent_cycles)) fields.push(["Parent cycles", data.parent_cycles.length ? JSON.stringify(data.parent_cycles) : "None"]);
    if (Array.isArray(data.drafts)) for (const draft of data.drafts) {
      if (typeof draft?.topic === "string" && typeof draft.state === "string") fields.push([draft.topic, draft.failure || draft.state]);
    }
    if (data.routes && typeof data.routes === "object") fields.push(["Draft routes", JSON.stringify(data.routes)]);
    const delayed = Array.isArray(data.drafts) && data.drafts.some(d => d?.failure);
    return { summary: `${data.notes} ${data.notes === 1 ? "note" : "notes"}${delayed ? " · delivery delayed" : ""}`, fields };
  }
  return undefined;
}

const services = new Map([["tool_search", "find tools"], ["list_mcp_resources", "list resources"], ["list_mcp_resource_templates", "list templates"], ["read_mcp_resource", "read resource"]]);

function serviceItems(tool: string, result: { content: readonly { type: string; text?: string }[]; details?: unknown; structuredContent?: unknown }) {
  let data = result.structuredContent as Record<string, unknown> | undefined;
  if (!data && tool.startsWith("list_") && result.content[0]?.type === "text") {
    try { data = JSON.parse(result.content[0].text ?? ""); } catch { return undefined; }
  }
  const items = tool === "tool_search" ? (result.details as { loaded?: unknown })?.loaded : tool === "list_mcp_resources" ? data?.resources : tool === "read_mcp_resource" ? result.content : data?.resourceTemplates;
  if (!Array.isArray(items)) return undefined;
  const noun = tool === "tool_search" ? "tool" : tool === "list_mcp_resources" ? "resource" : tool === "read_mcp_resource" ? "part" : "template";
  const errors = Array.isArray(data?.errors) ? data.errors : [];
  return { items, errors, cursor: data?.nextCursor, summary: `${items.length} ${noun}${items.length === 1 ? "" : "s"}${errors.length ? ` · ${errors.length} failed` : ""}` };
}

function exaMatches(output: string) {
  if (!output.startsWith("Title: ")) return undefined;
  const hits = output.split(/\n---\n(?=\s*Title: )/).map(block => {
    const match = block.trim().match(/^Title: ([^\n]+)\nURL: (https?:\/\/[^\s]+)(?=\n|$)/);
    if (!match) return undefined;
    return { title: match[1], heading: match[2], snippet: block.match(/\nHighlights:\s*([\s\S]*)/)?.[1] };
  });
  return hits.every(hit => hit !== undefined) ? hits : undefined;
}

function searchExcerpt(snippet: string, knowledge: boolean): string {
  const lines = clean(snippet).split("\n")
    .filter(line => !/^\s*(?:[~`]{3}|(?:\*\s*){3,}$|(?:-\s*){3,}$|(?:_\s*){3,}$)/.test(line))
    .map(line => line.replace(/^\s*(?:>\s*)+/, "").replace(/^\s*#{1,6}\s+/, "")
      .replace(/\[([^\[\]\n]+)\]\([^\s)]+\)/g, "$1")
      .replace(/\*\*|__|`/g, "").trim())
    .filter(Boolean);
  const text = lines.join("\n");
  return knowledge ? text.replace(/(?<!\[)\[([\p{L}\p{N}_-]+)\](?!\])/gu, "$1") : text;
}

type FileScope = "project" | "tmp" | "external";
type PathScopeCache = { cwd: string; path: string; scope: FileScope };

function canonicalPath(path: string): string {
  // A write target may not exist yet, but an existing parent can still be a symlink.
  const suffix: string[] = [];
  for (;;) {
    try { return join(realpathSync(path), ...suffix.reverse()); } catch { /* Try the parent. */ }
    const parent = dirname(path);
    if (parent === path) return join(path, ...suffix.reverse());
    suffix.push(basename(path));
    path = parent;
  }
}

function within(root: string, path: string): boolean {
  const child = relative(root, path);
  return child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

type ProjectPaths = { root: string; display: string; cwd: string };

function projectPath(path: string, project: ProjectPaths): string {
  const target = resolveToolPath(path, project.cwd);
  if (!target) return path;
  if (within(project.root, target)) return relative(project.root, target) || ".";
  if (within(project.display, target)) return relative(project.display, target) || ".";
  return isAbsolute(path) && within(homedir(), path) ? "~/" + relative(homedir(), path) : path;
}

const editPreviewLines = 12;
const highlightLimit = 16_000;

function highlighted(text: string, language: string | undefined, plain: (text: string) => string): string {
  return language && text.length <= highlightLimit ? highlightCode(text, language).join("\n") : plain(text);
}

function emphasizeArguments(source: string, styled: string, header: string | undefined, theme: Theme): string {
  if (!header || source.length > highlightLimit || stripVTControlCharacters(styled) !== source) return styled;
  const preview = " " + stripVTControlCharacters(header).trim() + " ";
  if (preview.includes(" " + source + " ")) return styled;
  const ranges: [number, number][] = [];
  const parsed = scanShellSteps(source, "local", (word, start) => {
    if (word.includes("\n") || preview.includes(" " + word + " ")) return;
    if (word.includes(" ") && /^(?:['"]|.*=)/.test(word)) return;
    ranges.push([start, start + word.length]);
  });
  if (!parsed || !ranges.length) return styled;
  const contrast = theme.appearance === "dark" ? rgbColor(255, 255, 255) : rgbColor(0, 0, 0);
  const fg = mixColors(theme.colors.text, contrast, 0.32, "srgb");
  let offset = 0, index = 0, restore = "";
  return styled.replace(/\x1b\[[0-9;:]*m|[^\x1b]+/g, span => {
    if (span.startsWith("\x1b")) {
      if (/^\x1b\[(?:3[0-9]|9[0-7])(?:;|m)/.test(span)) restore = span;
      else if (/^\x1b\[0?m$/.test(span)) restore = "";
      return span;
    }
    const end = offset + span.length;
    let result = "", from = 0;
    while (index < ranges.length && ranges[index][0] < end) {
      const [left, right] = ranges[index];
      const start = Math.max(0, left - offset);
      result += span.slice(from, start) + theme.style(span.slice(start, right - offset), { fg }) + restore;
      from = right - offset;
      if (right > end) break;
      index++;
    }
    offset = end;
    return result + span.slice(from);
  });
}

function diffTokens(line: string): string[] {
  return line.match(/[\p{L}\p{M}\p{N}_$]+|\s+|[^\s]/gu) ?? [];
}

function changedTokens(before: string, after: string): [Set<number>, Set<number>] | undefined {
  if (before.length + after.length > highlightLimit) return undefined;
  const left = diffTokens(before), right = diffTokens(after);
  // Keep intraline comparison bounded for minified files and generated diffs.
  if (left.length > 128 || right.length > 128) return undefined;
  const lcs = Array.from({ length: left.length + 1 }, () => new Uint8Array(right.length + 1));
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      lcs[i][j] = left[i] === right[j] ? 1 + lcs[i + 1][j + 1] : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const removed = new Set<number>(), added = new Set<number>();
  let i = 0, j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) { i++; j++; }
    else if (i < left.length && (j === right.length || lcs[i + 1][j] >= lcs[i][j + 1])) removed.add(i++);
    else added.add(j++);
  }
  return [removed, added];
}

type DiffRow = { text: string; number?: string } | { sign: "+" | "-" | "~"; number: string; code: string; changed?: Set<number> };

function prepareDiff(diff: string) {
  const lines = diff.split("\n");
  const parsed = lines.map(line => /^([+\-])([ \t]*\d+[ \t])(.*)$/.exec(line));
  const fragments = new Map<number, Set<number>>();
  const inlineInsertions = new Set<number>();
  const hidden = new Set<number>();
  for (let i = 0; i < lines.length;) {
    if (parsed[i]?.[1] !== "-") { i++; continue; }
    const start = i;
    while (parsed[i]?.[1] === "-") i++;
    const added = i;
    while (parsed[i]?.[1] === "+") i++;
    if (added - start !== i - added) continue;
    for (let offset = 0; offset < added - start; offset++) {
      const oldIndex = start + offset, newIndex = added + offset;
      const pair = changedTokens(parsed[oldIndex]![3], parsed[newIndex]![3]);
      if (pair) {
        fragments.set(oldIndex, pair[0]);
        fragments.set(newIndex, pair[1]);
        if (pair[0].size === 0 && pair[1].size > 0) {
          hidden.add(oldIndex);
          inlineInsertions.add(newIndex);
        }
      }
    }
  }
  const full: DiffRow[] = [], compact: DiffRow[] = [];
  const stats = { added: 0, removed: 0, modified: 0 };
  for (let i = 0; i < lines.length; i++) {
    const match = parsed[i];
    if (!match) {
      const context = /^ [ \t]*(\d+)[ \t](.*)$/.exec(lines[i]);
      const row = context ? { number: context[1], text: context[2] } : { text: "…" };
      full.push(row);
      compact.push(row);
      continue;
    }
    const [, marker, number, code] = match;
    const row = { sign: marker === "+" ? "+" as const : "-" as const, number: number.trim(), code, changed: fragments.get(i) };
    full.push(row);
    if (hidden.has(i)) continue;
    const sign = inlineInsertions.has(i) ? "~" : row.sign;
    stats[sign === "~" ? "modified" : sign === "+" ? "added" : "removed"]++;
    compact.push({ ...row, sign });
  }
  return { diff, full, compact, stats, digits: full.reduce((max, row) => Math.max(max, row.number?.length ?? 0), 0) };
}

type PreparedDiff = ReturnType<typeof prepareDiff>;
type DeltaRow = { number?: string; kind: string; text: string };
type DeltaOutput = { full: DeltaRow[]; digits: number };
type DeltaView = { patch: string; appearance: Theme["appearance"]; visible: boolean; output?: DeltaOutput; colors?: Map<string, string> };

function editPreview<Row extends { number?: string }>(source: Row[], kind: (row: Row) => string,
    format: (row: Row) => string, labels: DiffScopeLabels | undefined, metadata: (text: string) => string): string[] {
  type Block = { start: number; end: number; label?: string };
  const blocks: Block[] = [];
  for (let i = 0; i < source.length; i++) {
    const sign = kind(source[i]);
    if (sign !== "+" && sign !== "-" && sign !== "~") continue;
    const block = blocks.at(-1);
    const label = labels?.[`${sign === "~" ? "+" : sign}${source[i].number}`];
    if (block?.end === i) {
      block.end++;
      block.label ??= label;
    } else blocks.push({ start: i, end: i + 1, label });
  }
  if (!blocks.length) return source.slice(0, editPreviewLines).map(format);

  function split(previous: Block, current: Block): boolean {
    return previous.label !== current.label || current.start - previous.end > 3
      || source.slice(previous.end, current.start).some(row => kind(row) !== " ");
  }
  const needed = blocks.reduce((sum, block, i) => sum + block.end - block.start
    + (i > 0 && split(blocks[i - 1], block) ? 1 : 0), 0);
  let spare = editPreviewLines - (needed > editPreviewLines ? 1 : 0);
  const rows: string[] = [];
  let first: Block | undefined, previous: Block | undefined;
  let hidden = 0;
  for (const block of blocks) {
    const divider = previous && split(previous, block);
    const cost = block.end - block.start + (divider ? 1 : 0);
    if (cost > spare) { hidden++; continue; }
    if (divider) rows.push(metadata(block.label && block.label !== previous?.label ? `… ${block.label}` : "…"));
    rows.push(...source.slice(block.start, block.end).map(format));
    first ??= block;
    previous = block;
    spare -= cost;
  }
  if (first?.label && spare > 0) rows.unshift(metadata(`↳ ${first.label}`));
  else if (first && blocks.length === 1) {
    for (let i = first.start - 1; i >= 0 && kind(source[i]) === " " && i >= first.start - Math.min(spare, 2); i--) {
      rows.unshift(format(source[i]));
    }
  }
  if (hidden) rows.push(metadata(`… ${hidden} hidden ${hidden === 1 ? "block" : "blocks"}`));
  return rows;
}

const diffPalette = {
  light: {
    add: { bg: "#e7eccf", emphasis: "#cedd9e", text: "#445812", number: "#425b16" },
    remove: { bg: "#f2dfce", emphasis: "#e6b49a", text: "#733d24", number: "#962e24" },
  },
  dark: {
    add: { bg: "#243321", emphasis: "#40572a", text: "#a6b58b", number: "#acca79" },
    remove: { bg: "#392620", emphasis: "#65372a", text: "#c69e89", number: "#ef9b8b" },
  },
};

function renderDelta(patch: string, cwd: string, appearance: Theme["appearance"]): Promise<DeltaOutput | undefined> {
  const { add, remove } = diffPalette[appearance];
  return new Promise(done => {
    const child = execFile("delta", [
      "--no-gitconfig", "--paging=never", "--true-color=always", `--${appearance}`,
      "--file-style=omit", "--hunk-header-style=omit", "--keep-plus-minus-markers",
      "--syntax-theme=none", "--zero-style=normal", "--line-numbers",
      "--line-numbers-left-format={nm}|", "--line-numbers-right-format={np}|",
      `--plus-style="${add.text}" "${add.bg}"`, `--plus-emph-style="${add.text}" "${add.emphasis}"`,
      `--minus-style="${remove.text}" "${remove.bg}"`, `--minus-emph-style="${remove.text}" "${remove.emphasis}"`,
    ], {
      cwd, encoding: "utf8", timeout: 2_000, maxBuffer: 1024 * 1024,
    }, (error, output) => {
      if (error || !output.trim()) { done(undefined); return; }
      // Keep color attributes, not cursor movement or erase-to-end commands.
      const lines = output.trimEnd().split(/(\x1b\[[0-9;:]*m)/).map((part, i) => i % 2 ? part : clean(part)).join("")
        .replace(/^\n+/, "").split("\n");
      const full: DeltaRow[] = lines.map(line => {
        const [left, right] = line.split("|", 2);
        if (right === undefined) return { kind: "", text: stripVTControlCharacters(line) };
        const text = line.slice(left.length + right.length + 2).replace(/^\x1b\[0m/, "");
        const kind = stripVTControlCharacters(text)[0];
        return { number: stripVTControlCharacters(kind === "-" ? left : right).trim(), kind,
          text: text.replace(/^((?:\x1b\[[0-9;:]*m)*)([+-])/, "$1$2 ") };
      });
      done({ full, digits: full.reduce((max, row) => Math.max(max, row.number?.length ?? 0), 0) });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(clean(patch));
  });
}

function metadataColor(theme: Theme, expanded = false) {
  return theme.appearance === "light" ? mixColors(theme.colors.borderMuted,
    expanded ? expandedBackgrounds.light : lightTimingBackground, expanded ? 0.12 : 0.20, "srgb") : expanded ? rgbColor(89, 102, 106) : rgbColor(70, 93, 101);
}

function metadataStyle(theme: Theme, expanded = false) {
  return { fg: metadataColor(theme, expanded), dim: !expanded && theme.appearance === "light" };
}

function quietMetadata(theme: Theme, text: string, expanded = false): string {
  return theme.style(text, metadataStyle(theme, expanded));
}

function withRightMetadata(left: string, meta: string, width: number): string {
  if (!meta) return left;
  const gap = width - timingInset - visibleWidth(left) - visibleWidth(meta);
  return left + " ".repeat(Math.max(1, gap)) + meta + " ".repeat(timingInset);
}

function subagentTimedLine(left: string, time: string, width: number, theme: Theme): string {
  const available = width - timingInset;
  if (!time || available < 16) return truncateToWidth(left, width);
  const label = truncateToWidth(time, Math.floor(available * 0.5));
  return withRightMetadata(truncateToWidth(left, available - visibleWidth(label) - 1), quietMetadata(theme, label), width);
}

function diffNumber(number: string, digits: number, kind: string, theme: Theme, expanded: boolean): string {
  const label = number.padEnd(digits) + " ";
  if (kind === " ") return quietMetadata(theme, label, expanded);
  const palette = diffPalette[theme.appearance][kind === "-" ? "remove" : "add"];
  return theme.style(label, { fg: parseColor(palette.number), bg: parseColor(palette.bg) });
}

function quietDiff(row: DiffRow, digits: number, theme: Theme, expanded: boolean): string {
  if ("text" in row) {
    const prefix = row.number ? diffNumber(row.number, digits, " ", theme, expanded) + "  " : "";
    return prefix + (row.number ? theme.fg("toolDiffContext", row.text) : quietMetadata(theme, row.text, expanded));
  }
  const { sign, code, changed } = row;
  const color = sign === "-" ? "toolDiffRemoved" : "toolDiffAdded";
  const palette = diffPalette[theme.appearance][sign === "-" ? "remove" : "add"];
  const text = changed ? diffTokens(code).map((part, index) => changed.has(index) ? theme.fg(color, part) : part).join("") : code;
  return diffNumber(row.number, digits, sign, theme, expanded)
    + theme.style(theme.fg(sign === "~" ? "warning" : color, sign) + " " + text, { bg: parseColor(palette.bg) });
}

function indentedLines(text: string, padding: string, width: number): string[] {
  const indent = padding + " ";
  return new Text(text, 0, 0).render(Math.max(1, width - indent.length)).map(row => {
    const line = indent + row;
    if (row.includes("\x1b[") && !/[^ -~\x1b]|\x1b(?!\[[0-9;:]*m)/.test(row) && visibleWidth(line) <= width) return line;
    return truncateToWidth(line, width);
  });
}

type CodemodeCall = CodemodeToolDetails["calls"][number];
type BashInput = { command: string; summary?: BashPreview | null; argsHead?: string };

function bashInput(command: string, args?: Record<string, unknown>): BashInput {
  return { command: clean(command).replace(/[\x80-\x9f]/g, ""), argsHead: args && JSON.stringify(args).slice(0, 200) };
}

function storedBashPreview(input: BashInput): BashPreview | null {
  return input.summary === undefined ? input.summary = bashPreview(input.command) ?? null : input.summary;
}

function bashExtraLines(count: number, width: number): string {
  return count > 1 && width >= 18 ? ` · +${count - 1} ${count === 2 ? "line" : "lines"}` : "";
}

function bashCommandFromArgs(args: string): string | undefined {
  try {
    const command = JSON.parse(args)?.command;
    if (typeof command === "string") return command;
  } catch { /* A truncated preview is not a complete shell command. */ }
}

function nestedBashInputs(calls: readonly CodemodeCall[], parentId: string, recorded?: Map<string, BashInput>): Map<CodemodeCall, BashInput> {
  const inputs = new Map<CodemodeCall, BashInput>();
  let slot = 0;
  for (const call of calls) {
    if (call.id.startsWith(parentId + "/models.")) continue;
    slot++;
    if (call.name !== "bash") continue;
    const candidate = call.id === parentId + "/?" ? recorded?.get(parentId + "/" + slot) : undefined;
    const preview = call.args.endsWith("...") ? call.args.slice(0, -3) : call.args;
    // Pi assigns native child IDs in dispatch order, before event handlers can reorder delivery.
    const pending = preview && candidate?.argsHead?.startsWith(preview) ? candidate : undefined;
    const known = recorded?.get(call.id) ?? pending;
    if (known) { inputs.set(call, known); continue; }
    const command = bashCommandFromArgs(call.args);
    if (command !== undefined) inputs.set(call, bashInput(command));
  }
  return inputs;
}

function codemodeLabel(name: string): string {
  if (name === "bash") return shellLabel;
  if (name === "codex_web_search") return "search · codex";
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  return mcp ? `${mcp[2].replaceAll("_", " ")} · ${mcp[1]}` : name;
}

const codemodeTargetKeys = ["path", "file_path", "command", "query", "text", "title", "url", "pattern", "uri", "server"];

function codemodeTarget(call: Pick<CodemodeCall, "name" | "args">, expanded: boolean, project?: ProjectPaths): string {
  if (!call.args.startsWith("{")) return clean(call.args).replace(/[\x80-\x9f]/g, ""); // Model calls carry a provider/model ID instead of JSON.
  let args: Record<string, unknown>;
  try { args = JSON.parse(call.args); } catch {
    // Pi can cut the JSON preview in the middle of an escape. Keep only complete characters in the first field.
    const head = call.args.endsWith("...") ? call.args.slice(0, -3) : call.args;
    const first = /^\{"([^"\\]+)":("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*)(")?/.exec(head);
    args = first ? { [first[1]]: JSON.parse(first[2] + '"') + (first[3] ? "" : "...") } : {};
  }
  if (project && listTools.has(call.name)) return listTarget(call.name, args, expanded, project);
  const target = codemodeTargetKeys.map(key => args[key]).find(value => typeof value === "string")
    ?? (Array.isArray(args.urls) ? args.urls[0] : undefined);
  if (typeof target !== "string") return "";
  const range = call.name === "read" ? formatReadLineRange(args.offset, args.limit) : "";
  if (call.name === "bash") return clean(expanded ? target : target.split("\n", 1)[0]).replace(/[\x80-\x9f]/g, "");
  const display = !expanded && project && ["read", "edit", "write"].includes(call.name) ? projectPath(target, project) : target;
  return preview({ query: display }).replace(/[\x80-\x9f]/g, "") + range;
}

function subagentToolPreview(name: string, args: string | undefined, target: string | undefined, theme: Theme, width: number): string {
  const label = clean(codemodeLabel(name));
  const separator = name === "bash" ? shellSeparator : " ";
  const room = width - visibleWidth(label) - visibleWidth(separator);
  let preview = target ?? "";
  let more = "";
  if (args) {
    if (name === "bash") {
      const raw = args.startsWith("{") ? bashCommandFromArgs(args) : args;
      if (raw === undefined) preview = codemodeTarget({ name, args }, false) || preview;
      else {
        const command = bashInput(raw).command;
        const summary = bashPreview(command);
        if (summary?.steps[0].brief) {
          const { line, more } = commandLine(summary, width, theme);
          return line + quietMetadata(theme, more);
        } else if (summary) {
          const result = bashPreviewLine(summary, Math.max(0, room));
          preview = result.text + result.badges;
          more = result.more;
        } else {
          const lines = command.split("\n");
          more = bashExtraLines(lines.length, room);
          preview = truncateToWidth(lines[0], Math.max(0, room - more.length));
        }
      }
    } else preview = codemodeTarget({ name, args }, false) || preview;
  }
  const title = theme.style(label, toolNameStyle(name, theme));
  const detail = preview && room > 0 ? theme.style(separator + clean(preview).replace(/[\p{Cc}\p{Cf}]/gu, " "),
    { fg: argumentColor(theme) }) : "";
  return truncateToWidth(title + detail + (more ? quietMetadata(theme, more) : ""), width);
}

function diffFound(command: string | undefined, outcome: CodemodeCall["shellOutcome"], output?: string): boolean {
  if (!command || outcome?.kind !== "exit" || outcome.exitCode !== 1 || !output) return false;
  if (!/^diff --git [^\n]+\n(?:index [0-9a-f]+\.\.[0-9a-f]+|--- |(?:old|new|new file|deleted file) mode \d+)/.test(output)) return false;
  const steps = scanShellSteps(command)?.steps;
  if (!steps || steps.length > 2 || steps.some(step => step.redirected)) return false;
  const last = steps.at(-1)!;
  if (steps.length === 2 && (steps[0].words[0] !== "cd" || last.link !== "&&")) return false;
  const [program, action, ...args] = last.words;
  const end = args.indexOf("--");
  return program === "git" && action === "diff" && args.slice(0, end < 0 ? args.length : end).includes("--no-index");
}

function failedChain(summary: BashPreview): BashPreview {
  const { steps } = summary;
  if (steps.length < 2 || steps.some((step, i) => !step.brief || step.scope || step.priority?.length || step.change || i > 0 && step.link !== "&&")) return summary;
  const first = steps[0], last = steps.at(-1)!;
  const title = (step: typeof first) => /^(?:ruff (?:check|format)|uv run)(?= |$)/.exec(step.text)?.[0];
  const start = title(first), end = title(last);
  if (!start || !end || start === end) return summary;
  const brief = start + (steps.length > 2 ? " … && … && " : " … && ") + end + " …";
  return { prefix: summary.prefix, steps: [{ ...first, text: steps.map(step => step.text).join(" && "), brief, head: brief, target: true }], badges: summary.badges };
}

function commandColumn(width: number, codemode: boolean, count = 1) {
  const narrow = width < 64;
  const origin = codemode ? narrow ? "cm" : "codemode" : narrow ? "sh" : shellLabel;
  const label = count > 1 ? origin + " ×" + count : origin;
  return label.padEnd(Math.max(label.length + 1, narrow ? 7 : 13));
}

function finishLabel(theme: Theme, column: string, expanded: boolean, failed: boolean, finish?: Finish) {
  const style = failed ? toolStatusStyle(theme, "error") : metadataStyle(theme, expanded);
  return theme.style(column, finish ? { ...style, fg: finishColor(theme, style.fg, finish.age, failed) } : style);
}

function finishTiming(theme: Theme, timing: string, expanded: boolean, finish?: Finish) {
  const style = metadataStyle(theme, expanded);
  if (finish && finish.age < coastMs) {
    const bg = expanded ? expandedBackgrounds[theme.appearance] : theme.colors.toolPendingBg;
    style.fg = mixColors(style.fg, bg, 0.68 * (1 - finish.age / coastMs), "srgb");
  }
  return theme.style(timing, style);
}

function commandMeta(theme: Theme, width: number, status: string, failed: boolean, timing: string, expanded: boolean, finish?: Finish) {
  const room = Math.max(0, width - timingInset - 1);
  const left = !status ? "" : failed ? theme.style(status, toolStatusStyle(theme, "error")) : quietMetadata(theme, status, expanded);
  const suffix = (status ? " · " : "") + timing;
  return timing && visibleWidth(status + suffix) + 10 <= room
    ? left + finishTiming(theme, suffix, expanded, finish) : truncateToWidth(left, room, "…");
}

function codemodeCommand(call: CodemodeCall, input?: BashInput): BashPreview | undefined {
  if (call.name !== "bash") return;
  if (input) {
    const summary = storedBashPreview(input);
    if (summary?.steps[0].brief) return call.status === "error" ? failedChain(summary) : summary;
    if (!summary) return bashPreview(input.command, "prefix");
  } else if (call.args.endsWith("...")) {
    const header = /^(node (?:--input-type=module )?(?:--check )?- <<(['"]?)[\w-]+\2)\r?\n/.exec(codemodeTarget(call, true));
    if (header) {
      const text = header[1].replace("--input-type=module ", "") + " …";
      return { steps: [{ link: ";", text, brief: text, head: "node" }], badges: [] };
    }
  }
}

type ReadBatch = {
  path: string;
  calls: CodemodeCall[];
  ranges: { start: number; end?: number }[];
};

function readRequest(call: CodemodeCall) {
  if (call.name !== "read" || call.status !== "ok" || call.error || call.cost || elapsedLabel(call.durationMs)) return;
  try {
    const { path, offset, limit } = JSON.parse(call.args);
    if (typeof path !== "string" || !path) return;
    if ([offset, limit].some(value => value != null && typeof value !== "number" && typeof value !== "string")) return;
    const start = Number(offset ?? 1);
    const end = limit == null ? undefined : start + Number(limit) - 1;
    if (!Number.isSafeInteger(start) || start < 1 || end !== undefined && (!Number.isSafeInteger(end) || end < start)) return;
    return { path, start, end };
  } catch { return; }
}

function batchReads(calls: CodemodeCall[]) {
  const rows: (CodemodeCall | ReadBatch)[] = [];
  for (const call of calls) {
    const request = readRequest(call);
    if (!request) { rows.push(call); continue; }
    const { path, start, end } = request;
    const last = rows.at(-1);
    if (!last || !("ranges" in last) || last.path !== path) {
      rows.push({ path, calls: [call], ranges: [{ start, end }] });
      continue;
    }
    last.calls.push(call);
    const previous = last.ranges.at(-1)!;
    if (previous.end !== undefined && previous.end + 1 === start) previous.end = end;
    else if (previous.start !== start || previous.end !== end) last.ranges.push({ start, end });
  }
  return groupNumberedReads(rows);
}

function groupNumberedReads(rows: (CodemodeCall | ReadBatch)[]) {
  const result: (CodemodeCall | ReadBatch)[] = [];
  let series: ReadBatch[] = [];
  let parent = "", pattern = "";
  const directories = new Set<string>();
  function flush() {
    if (new Set(series.map(item => item.path)).size < 3) result.push(...series);
    else {
      const directory = directories.size === 1 ? [...directories][0] : "{" + [...directories].join(",") + "}";
      result.push({ path: parent + directory + pattern, calls: series.flatMap(item => item.calls), ranges: [] });
    }
    series = [];
    directories.clear();
  }
  for (const row of rows) {
    const match = "ranges" in row && row.calls.length === 1 &&
      /^(?:(.*\/)?([\w.-]+)\/)?([\w.-]+[-_])\d+((?:\.[\w-]+)*)$/.exec(row.path);
    if (!match || !("ranges" in row)) {
      if (series.length) flush();
      result.push(row);
      continue;
    }
    const [, root = "", folder = "", stem, extension] = match;
    const relative = folder === "." || folder === "..";
    const base = relative ? root + folder + "/" : root;
    const directory = relative ? "" : folder;
    const name = (directory ? "/" : "") + stem + "*" + extension;
    const first = series[0]?.ranges[0];
    if (first && (parent !== base || pattern !== name || first.start !== row.ranges[0].start || first.end !== row.ranges[0].end)) flush();
    parent = base;
    pattern = name;
    directories.add(directory);
    series.push(row);
  }
  if (series.length) flush();
  return result;
}

function readBatchLine(batch: ReadBatch, project: ProjectPaths, prefix: string, width: number, theme: Theme) {
  const path = preview({ path: projectPath(batch.path, project) }).replace(/[\x80-\x9f]/g, "");
  const count = " ×" + batch.calls.length;
  const room = width - visibleWidth(prefix) - 5 - count.length;
  const ranges = batch.ranges.map(({ start, end }) => start + "-" + (end ?? "…")).join(", ");
  const shown = ranges && ranges !== "1-…" && visibleWidth(basename(path)) + 2 + ranges.length <= room ? ":" + ranges : "";
  const file = shortenPath(path, "", 0, room - shown.length);
  return truncateToWidth(prefix + theme.style("read", toolNameStyle("read", theme)) + theme.style(" " + file, { fg: argumentColor(theme) })
    + quietMetadata(theme, shown + count), width);
}

function batchTrace(id: string, commands: unknown, details: BatchCall[], output: string) {
  const logs = new Map<CodemodeCall, string>();
  const calls = details.map((item, index): CodemodeCall => {
    const call: CodemodeCall = {
      id: id + "/" + (index + 1), name: "bash", args: JSON.stringify(Array.isArray(commands) ? commands[index] ?? {} : {}),
      status: item.isError === undefined ? "running" : item.isError ? "error" : "ok",
      shellOutcome: item.shellOutcome, durationMs: item.durationMs,
    };
    if (item.outputRange) {
      const log = output.slice(...item.outputRange);
      logs.set(call, log);
      if (item.isError) call.error = log;
    }
    return call;
  });
  return { calls, logs };
}

type CodemodeTrace = {
  logs?: Map<CodemodeCall, string>;
  rows: (CodemodeCall | ReadBatch)[];
  project: ProjectPaths;
  calls: CodemodeCall[];
  inputs: Map<CodemodeCall, BashInput>;
  commands: Map<CodemodeCall, BashPreview | undefined>;
  differences: Set<CodemodeCall>;
  failure?: string;
};

function codemodeCallLines(call: CodemodeCall, theme: Theme, prefix: string, width: number, expanded: boolean,
  elapsed: number | undefined, trace: CodemodeTrace, commandOnly = false, header?: string, timing?: string, finish?: Finish): string[] {
  const bash = trace.inputs.get(call);
  const difference = trace.differences.has(call);
  const failed = call.status === "error" && !difference && call.shellOutcome?.kind !== "cancelled";
  const status = difference ? expanded ? "≠ exit 1" : "Differences" : failed ? call.shellOutcome?.kind === "timeout" ? "Timed out" : "Failed"
    : call.status === "cancelled" || call.shellOutcome?.kind === "cancelled" ? "Cancelled" : call.status === "running" ? "…" : "";
  const cost = call.cost ? `$${call.cost >= 0.01 ? call.cost.toFixed(2) : call.cost.toPrecision(2)}` : "";
  const time = [timing ?? elapsedLabel(call.durationMs), cost].filter(Boolean).join(" · ");
  const meta = commandMeta(theme, width, status, failed, time, expanded, finish);
  const failure = failed ? toolStatusStyle(theme, "error", true) : undefined;
  if (failure && finish) failure.fg = finishColor(theme, failure.fg, finish.age, true);
  const prefixWidth = visibleWidth(prefix);
  const room = meta ? width - timingInset - visibleWidth(meta) - 1 : width;
  const separate = expanded && !!meta && room - prefixWidth < 6;
  const available = separate ? width : room;
  const limit = Math.max(1, available - prefixWidth);
  const summary = trace.commands.get(call);
  let title = clean(codemodeLabel(call.name)), heading: string;
  if (!expanded && summary) {
    const compact = commandLine(summary, limit, theme, failure);
    title = compact.title;
    heading = compact.line + quietMetadata(theme, compact.more);
  } else if (!expanded && call.name === "bash") {
    const source = bash?.command.trimStart() ?? "";
    const afterCd = /^cd[ \t]+(?:'[^'\n]+'|"[^"$\x60\\\n]+"|[\w./:@%,+=~-]+)[ \t]*(&&|;|\n)\s*([\w./-]+)(?=[\s;|&<>]|$)/.exec(source);
    const skip = afterCd && !compoundShellWords.test(afterCd[2]);
    const link = skip ? "… " + (afterCd[1] === "\n" ? ";" : afterCd[1]) + " " : "";
    title = skip ? afterCd[2] : /^([\w.-]+)(?=\s|$)/.exec(source)?.[1] ?? shellLabel;
    const more = skip ? source.length > afterCd[0].length : source !== title;
    heading = quietMetadata(theme, link) + (failure ? theme.style(title, failure) : theme.fg("toolTitle", theme.bold(title)))
      + (more ? quietMetadata(theme, " …") : "");
  } else if (expanded && bash && commandOnly) {
    heading = emphasizeArguments(bash.command, highlighted(bash.command, "bash", text => theme.fg("toolOutput", text)), header, theme);
  } else {
    const target = bash?.command ?? codemodeTarget(call, expanded, trace.project);
    if (bash && summary) title = target.split(/\s/, 1)[0];
    const room = limit - visibleWidth(title) - 1;
    const display = bash && summary ? target.slice(title.length) : !target ? "" : (call.name === "bash" ? shellSeparator : " ") +
      (!expanded && room > 0 && ["read", "edit", "write"].includes(call.name) ? shortenPath(target, "", 0, room) : target);
    const error = expanded && failed;
    const label = theme.style(title, failure ?? toolNameStyle(call.name, theme));
    heading = label + theme.style(display, error ? toolStatusStyle(theme, "error") : { fg: expanded ? theme.colors.toolOutput : argumentColor(theme) });
    if (bash && !error) heading = emphasizeArguments(bash.command, heading, header, theme);
  }
  const rows = expanded ? wrapTextWithAnsi(heading, limit) : [truncateToWidth(heading, limit)];
  if (call.status === "running" && elapsed !== undefined) {
    const step = elapsed / pulseInterval;
    if (expanded) {
      // Wrap first so every continuation shares a horizontal sweep instead of chasing one long argument.
      const columns = rows.reduce((max, row) => Math.max(max, visibleWidth(row)), 0);
      for (let i = 0; i < rows.length; i++) {
        const bold = rows[i].match(/\x1b\[1m(.*?)(?:\x1b\[(?:0|22)?m|$)/)?.[1];
        const length = i === 0 && !bold && stripVTControlCharacters(rows[i]).startsWith(title) ? title.length
          : bold ? stripVTControlCharacters(bold).length : 0;
        rows[i] = runningPulse(rows[i], theme, step, theme.appearance === "light", length, columns, call.name);
      }
    } else rows[0] = runningPulse(rows[0], theme, step, theme.appearance === "light", title.length, undefined, call.name);
  }
  const lines = rows.map((row, i) => {
    const left = (i === 0 ? prefix : " ".repeat(prefixWidth)) + row;
    return truncateToWidth(i === 0 && meta && !separate ? withRightMetadata(truncateToWidth(left, Math.max(0, available)), meta, width) : left, width);
  });
  if (separate) lines.push(truncateToWidth(withRightMetadata("", meta, width), width));
  const output = trace.logs?.get(call) ?? call.error;
  if (expanded && !commandOnly && output) {
    const text = clean(output);
    const log = failed ? theme.style(text, toolStatusStyle(theme, "error")) : theme.fg("toolOutput", text);
    for (const line of indentedLines(log, " ".repeat(prefixWidth), width)) lines.push(line);
  }
  return lines;
}

function codemodeRows(trace: CodemodeTrace | undefined, batch: boolean, width: number, padding: string, theme: Theme, timing: string,
  running: boolean, partial: boolean, expanded: boolean, folded: boolean, selected: number | undefined, step: number | undefined, finish?: Finish) {
  const calls = trace?.calls ?? [];
  const column = commandColumn(width, !batch, calls.length);
  const failed = trace?.failure !== undefined;
  const coasting = finish && !failed && finish.age < coastMs;
  const prefix = padding + (coasting ? runningPulse(column.trimEnd(), theme, finish.step, theme.appearance === "light", column.trimEnd().length,
    expanded ? column.length : undefined, "codemode", finish) + column.slice(column.trimEnd().length) : finishLabel(theme, column, expanded, failed, finish));
  const indent = padding + " ".repeat(column.length);
  const details = expanded && selected === undefined;
  const summary = partial || details || folded || !calls.length;
  const lines: string[] = [];
  if (summary || trace?.failure !== undefined) {
    let failures = 0, cancelled = 0;
    const counts = new Map<string, number>();
    if (folded || partial) for (const call of calls) {
      if (call.status === "cancelled" || call.shellOutcome?.kind === "cancelled") cancelled++;
      else if (call.status === "error" && !trace?.differences.has(call)) failures++;
      const name = clean(codemodeLabel(call.name));
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const activity = batch ? (partial && calls.length ? `${calls.filter(call => call.status === "running").length} running` : "")
      : [...counts].map(([label, count]) => count + " " + label).join(", ");
    const problem = trace?.failure !== undefined ? "Failed" : failures ? failures + " failed" : "";
    const status = [problem, cancelled ? cancelled + " cancelled" : ""].filter(Boolean).join(" · ");
    const right = commandMeta(theme, width, status || (partial && !(batch && calls.length) ? running ? "Running" : "Preparing" : ""), !!problem, timing, expanded, finish);
    const room = right ? width - timingInset - visibleWidth(right) - 1 : width;
    const description = !details && trace?.failure !== undefined ? trace.failure : !partial && !calls.length ? "No tool calls" : activity;
    const label = step !== undefined ? padding + runningPulse(column.trimEnd(), theme, step, theme.appearance === "light", 0, expanded ? column.length : undefined)
      + " ".repeat(column.length - column.trimEnd().length) : prefix;
    const title = description ? label + theme.style(truncateToWidth(description, Math.max(0, room - indent.length), "…"), { fg: argumentColor(theme) }) : label.trimEnd();
    const row = withRightMetadata(truncateToWidth(title, Math.max(0, room)), right, width);
    lines.push(...expandedRows([truncateToWidth(row, width)], details, width, theme));
  }
  if (!summary && trace) {
    const offset = lines.length;
    for (const [index, item] of trace.rows.entries()) {
      const row = index + offset;
      if (finish && row > 0 && (finish.age >= flashMs || "ranges" in item ||
          item.status !== "error" && !elapsedLabel(item.durationMs) && !item.cost)) {
        lines.push(finish.rows[row]);
        continue;
      }
      const leading = row === 0 ? prefix : indent;
      if ("ranges" in item && item.calls.length > 1 && row !== selected) {
        lines.push(readBatchLine(item, trace.project, leading, width, theme));
        continue;
      }
      const group = "ranges" in item ? item.calls : [item];
      for (const [i, call] of group.entries()) {
        const start = i ? indent : leading;
        const preview = codemodeCallLines(call, theme, start, width, false, undefined, trace, false, undefined,
          calls.length === 1 && row === 0 && timing ? timing : undefined, finish);
        if (row === selected) {
          const detail = codemodeCallLines(call, theme, start, width, true, undefined, trace, false, preview[0]);
          for (const line of expandedRows(detail, true, width, theme)) lines.push(line);
        } else lines.push(preview[0]);
      }
    }
  }
  return lines;
}

function bashTail(output: string, columns: number, limit: number): string[] {
  if (!output.trim()) return [];
  const lines = output.replace(/\n+$/, "").split("\n");
  const rows: string[] = [];
  let total = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.length <= columns && !/[^ -~]/.test(line)) {
      total++;
      if (rows.length < limit) rows.push(line);
    } else if (line.length > columns && !/[^!-~]/.test(line)) {
      const count = Math.ceil(line.length / columns);
      total += count;
      for (let j = count - 1; j >= 0 && rows.length < limit; j--) {
        rows.push(line.slice(j * columns, (j + 1) * columns));
      }
    } else {
      const wrapped = wrapTextWithAnsi(line, columns);
      total += wrapped.length;
      for (let j = wrapped.length - 1; j >= 0 && rows.length < limit; j--) rows.push(wrapped[j]);
    }
  }
  if (total <= limit) return rows.reverse();
  rows.pop();
  const hidden = total - rows.length;
  return [...rows.reverse(), `… ${hidden} earlier ${hidden === 1 ? "line" : "lines"}`];
}

type BashLayout = {
  log: string;
  width: number;
  padding: string;
  colors: Theme["colors"];
  appearance: Theme["appearance"];
  background: string;
  rows: string[];
};

function cacheLines(render: (width: number) => string[]) {
  let cached: { width: number; lines: string[] } | undefined;
  return {
    render(width: number) {
      if (cached?.width !== width) cached = { width, lines: render(width) };
      return cached.lines;
    },
    invalidate() { cached = undefined; },
  };
}

function finishHeading(line: string, theme: Theme, finish: Finish, failed: boolean) {
  return line.replace(/(\x1b\[38;(?:2;(\d+);(\d+);(\d+)|5;(\d+))m)(\x1b\[1m)?([^\s\x1b]+)([^\x1b]*)/,
    (original, ansi, r, g, b, index, bold, word, rest) => {
      if (r > 255 || g > 255 || b > 255 || index > 255) return original;
      const heading = index === undefined ? rgbColor(+r, +g, +b) : parseColor(+index);
      if (!failed && finish.age < coastMs) {
        return (bold ?? "") + runningPulse(word + rest, theme, finish.step, false, word.length, undefined, "", { ...finish, heading });
      }
      const fg = finishColor(theme, heading, finish.age, failed);
      return foregroundAnsi(fg, theme.getColorMode()) + (bold ?? "") + word + ansi + rest;
    });
}

function revealRows(rows: string[], theme: Theme, age: number, offset: number, start = 0, count = rows.length) {
  const size = Math.min(count, rows.length - start, 64 - offset);
  if (size <= 0 || age >= revealMs) return rows;
  const mode = theme.getColorMode();
  const bg = expandedBackgrounds[theme.appearance];
  const painted = rows.slice();
  for (let i = 0; i < size; i++) {
    const delay = Math.min(120, (i + offset) * 12);
    const fade = Math.max(0, Math.min(1, (age - delay) / (revealMs - delay)));
    if (fade === 1) continue;
    painted[start + i] = rows[start + i].replace(/\x1b\[38;(?:2;(\d+);(\d+);(\d+)|5;(\d+))m/g, (_, r, g, b, index) => {
      if (r > 255 || g > 255 || b > 255 || index > 255) return _;
      const fg = index === undefined ? rgbColor(+r, +g, +b) : parseColor(+index);
      return foregroundAnsi(mixColors(fg, bg, 0.8 * (1 - fade) ** 2, "srgb"), mode);
    });
  }
  return painted;
}

export default function compactTools(pi: ExtensionAPI) {
  const pending = new Map<string, { invalidate: () => void; state: object; step: number }>();
  const finishes = new Map<object, { at: number; step: number; duration: number }>();
  const openings = new Map<object, { at: number; rows: number }>();
  let visible: ReadonlySet<object> | undefined;
  let interactive = false;
  let active = false;
  let session = 0;
  let deltaQueue = Promise.resolve();
  const projectRoots = new Map<string, ProjectPaths>();
  const writeKinds = new Map<string, string>();
  const codemodeBash = new Map<string, Map<string, BashInput>>();
  const finishedRows = new Map<object, { width: number; lines: string[]; bytes: number }>();
  let finishedBytes = 0;
  const finishedBudget = 24 * 1024 * 1024;

  function discardRows(key: object) {
    const saved = finishedRows.get(key);
    if (!saved) return;
    finishedBytes -= saved.bytes;
    finishedRows.delete(key);
  }

  function finishedComponent(state: Record<string, unknown>, variant: string, inputs: unknown[], render: (width: number) => string[]) {
    const slots = (state.finishedRows ??= new Map<string, unknown[]>()) as Map<string, unknown[]>;
    const previous = slots.get(variant);
    const key = previous?.length === inputs.length && previous.every((value, i) => value === inputs[i]) ? previous : inputs;
    if (key !== previous) {
      if (previous) discardRows(previous);
      slots.set(variant, key);
    }
    const component = cacheLines(width => {
      const saved = finishedRows.get(key);
      if (saved?.width === width) {
        finishedRows.delete(key);
        finishedRows.set(key, saved);
        return saved.lines;
      }
      discardRows(key);
      const lines = render(width);
      const bytes = lines.reduce((sum, line) => sum + 32 + line.length * 2, 0) + 64;
      if (bytes <= finishedBudget) {
        while (finishedBytes + bytes > finishedBudget || finishedRows.size >= 4096) {
          discardRows(finishedRows.keys().next().value!);
        }
        finishedRows.set(key, { width, lines, bytes });
        finishedBytes += bytes;
      }
      return lines;
    });
    return { render: component.render, invalidate() { discardRows(key); component.invalidate(); } };
  }

  function clearFinishedRows() {
    finishedRows.clear();
    finishedBytes = 0;
  }
  const tempRoots = [tmpdir(), "/tmp", "/var/tmp"].map(path => canonicalPath(resolve(path)));
  const editSnapshots = new Map<string, { before: string; path: string; language: string }>();

  function projectRoot(cwd: string) {
    let project = projectRoots.get(cwd);
    if (!project) {
      const current = canonicalPath(resolve(cwd));
      let root = current;
      for (let dir = current; ; dir = dirname(dir)) {
        if (existsSync(join(dir, ".git"))) { root = dir; break; }
        if (dirname(dir) === dir) break;
      }
      const lexical = resolve(cwd, relative(current, root));
      project = { root, cwd: current, display: canonicalPath(lexical) === root ? lexical : root };
      projectRoots.set(cwd, project);
    }
    return project;
  }

  function fileScope(toolName: string, args: Record<string, unknown> | undefined, cwd: string, state: Record<string, unknown>): FileScope | undefined {
    if (toolName !== "read" && toolName !== "write" && toolName !== "edit") return undefined;
    const path = args?.path ?? args?.file_path;
    if (typeof path !== "string" || !path) return undefined;
    const cached = state.pathScope as PathScopeCache | undefined;
    if (cached?.path === path && cached.cwd === cwd) return cached.scope;
    const { root } = projectRoot(cwd);
    const target = resolveToolPath(path, cwd);
    if (!target) return undefined;
    const absolute = canonicalPath(target);
    const scope = within(root, absolute) ? "project" : tempRoots.some(dir => within(dir, absolute)) ? "tmp" : "external";
    state.pathScope = { cwd, path, scope } satisfies PathScopeCache;
    return scope;
  }

  let paneHidden = false;
  let unsubscribe: (() => void)[] = [];
  const inView = (key: object) => !visible || visible.has(key);
  function viewportChanged(keys: ReadonlySet<object> | undefined) {
    const previous = visible;
    visible = keys;
    if (!paneHidden && previous) for (const { state, invalidate } of pending.values()) {
      if (inView(state) && !previous.has(state)) invalidate();
    }
    const count = openings.size + finishes.size;
    for (const effects of [openings, finishes]) {
      for (const key of effects.keys()) if (!inView(key)) effects.delete(key);
    }
    if (subagentChat.dropHidden(inView) || count !== openings.size + finishes.size) subagentChat.repaint();
    updateMotion();
  }
  function frame() {
    const now = Date.now();
    for (const [state, opening] of openings) if (now - opening.at >= revealMs) openings.delete(state);
    for (const [state, finish] of finishes) if (now - finish.at >= finish.duration) finishes.delete(state);
    let invalidated = false;
    for (const { state, invalidate } of pending.values()) {
      if (!inView(state)) continue;
      invalidate();
      invalidated = true;
    }
    if (!invalidated) subagentChat.repaint();
    updateMotion();
  }
  function updateMotion() {
    const clock = subagentChat.clock;
    if (!clock) return;
    const cards = subagentChat.moving(inView);
    const watching = pending.size || openings.size || finishes.size || cards.active;
    clock.onViewport = watching ? viewportChanged : undefined;
    if (!watching) visible = undefined;
    if (!paneHidden && (openings.size || finishes.size || cards.visible || [...pending.values()].some(entry => inView(entry.state)))) {
      clock.request(frame);
    } else clock.cancel(frame);
  }

  function clearEffects() {
    finishes.clear();
    openings.clear();
    updateMotion();
  }

  function decorate(state: { commandRow?: number; trace?: CodemodeTrace }, theme: Theme, component: ReturnType<typeof cacheLines>,
    header?: (width: number, finish: Finish) => string[]) {
    if (!finishes.has(state) && !openings.has(state)) return component;
    return {
      ...component,
      render(width: number) {
        const finish = header && state.commandRow === undefined && finishes.get(state);
        const age = finish ? Date.now() - finish.at : glowMs;
        const base = component.render(width);
        const rows = header && finish && age >= 0 && age < finish.duration ? header(width, { step: finish.step, age, rows: base }) : base;
        const opening = openings.get(state);
        if (!opening) return rows;
        const elapsed = Date.now() - opening.at;
        const start = header ? state.commandRow ?? 0 : 0;
        const trace = state.trace;
        const count = header && trace && state.commandRow !== undefined
          ? rows.length - trace.rows.length - Number(trace.failure !== undefined) + 1 : rows.length;
        if (header) opening.rows = count;
        return revealRows(rows, theme, elapsed, header ? 0 : opening.rows, start, count);
      },
    };
  }

  function stop() {
    pending.clear();
    updateMotion();
  }
  pi.on("session_start", (_event, ctx) => {
    for (const off of unsubscribe) off();
    paneHidden = false;
    subagentChat.clock?.setHidden(false);
    visible = undefined;
    unsubscribe = [
      pi.events.on("dotfiles:pane-hidden", value => {
        paneHidden = value === true;
        subagentChat.clock?.setHidden(paneHidden);
        if (paneHidden) clearEffects();
        else {
          for (const { state, invalidate } of pending.values()) if (inView(state)) invalidate();
          updateMotion();
        }
      }),
    ];
    stop();
    clearEffects();
    active = false;
    projectRoots.clear();
    writeKinds.clear();
    editSnapshots.clear();
    clearFinishedRows();
    codemodeBash.clear();
    interactive = ctx.mode === "tui";
    if (interactive) {
      for (const entry of ctx.sessionManager.getEntries()) {
        if (entry.type !== "message" || entry.message.role !== "toolResult" || entry.message.toolName !== "codemode") continue;
        const inputs = new Map<string, BashInput>();
        for (const call of entry.message.nestedCalls?.calls ?? []) {
          const command = call.arguments?.command;
          if (call.name === "bash" && typeof command === "string") inputs.set(call.id, bashInput(command, call.arguments));
        }
        if (inputs.size) codemodeBash.set(entry.message.toolCallId, inputs);
      }
    }
    session++;
  });
  pi.on("tool_call", async (event, ctx) => {
    if (!interactive) return;
    if (isToolCallEventType("write", event)) {
      const target = resolveToolPath(event.input.path, ctx.cwd);
      if (target) writeKinds.set(event.toolCallId, existsSync(target) ? "Overwritten" : "New file");
    }
    if (event.parentToolCallId || !isToolCallEventType("edit", event)) return;
    const path = resolveToolPath(event.input.path, ctx.cwd);
    const language = path && editScopeLanguage(path);
    if (!path || !language) return;
    const currentSession = session;
    const before = await readEditSnapshot(path);
    if (before !== undefined && interactive && currentSession === session) editSnapshots.set(event.toolCallId, { before, path, language });
  });
  pi.on("tool_result", async (event, ctx) => {
    const snapshot = editSnapshots.get(event.toolCallId);
    if (!snapshot) return;
    editSnapshots.delete(event.toolCallId);
    if (!isEditToolResult(event) || event.isError || typeof event.details?.diff !== "string") return;
    const after = await readEditSnapshot(snapshot.path);
    if (after === undefined) return;
    const scopeLabels = await resolveEditScopes(event.details.diff, snapshot.before, after, snapshot.language, ctx.signal);
    if (scopeLabels) return { details: { ...event.details, scopeLabels } };
  });
  pi.on("agent_start", () => { active = true; });
  pi.on("agent_end", () => {
    active = false;
    stop();
  });
  pi.on("session_shutdown", () => {
    for (const off of unsubscribe) off();
    unsubscribe = [];
    clearFinishedRows();
    codemodeBash.clear();
    editSnapshots.clear();
    interactive = false;
    active = false;
    stop();
    clearEffects();
    visible = undefined;
    subagentChat.clock?.setHidden(false);
  });
  pi.on("tool_execution_start", event => {
    if (!interactive) return;
    if (event.toolName === "codemode" && !event.parentToolCallId) {
      codemodeBash.set(event.toolCallId, new Map());
    } else if (event.toolName === "bash" && event.parentToolCallId && typeof event.args?.command === "string") {
      const inputs = codemodeBash.get(event.parentToolCallId);
      if (!inputs) return;
      inputs.set(event.toolCallId, bashInput(event.args.command, event.args));
      pending.get(event.parentToolCallId)?.invalidate();
    }
  });
  pi.on("tool_execution_end", event => {
    editSnapshots.delete(event.toolCallId);
    const entry = pending.get(event.toolCallId);
    if (!entry) return;
    pending.delete(event.toolCallId);
    if (!paneHidden) finishes.set(entry.state, { at: Date.now(), step: entry.step, duration: event.isError ? flashMs : glowMs });
    updateMotion();
  });

  const subagentChat = registerSubagentChat(pi, subagentToolPreview, subagentTimedLine, quietMetadata, updateMotion);
  // Only rendering changes; tool definitions, execution and model-facing results stay intact.
  pi.registerToolRenderer((toolName) => {
    const management = toolName === "subagent" || toolName === "subagent_supervisor";

    const progress = toolName === "agent_progress";
    const mcp = toolName.startsWith("mcp__");
    const [server, action] = mcp ? toolName.slice(5).split(/__(.*)/, 2) : [];
    const list = listTools.has(toolName);
    const batch = toolName === "bash_batch";
    const codemode = toolName === "codemode" || batch;
    const bash = toolName === "bash";
    const fileCall = toolName === "read" || toolName === "edit" || toolName === "write";
    const knowledge = server === "knowledge" && (action === "search" || action === "read");
    const exa = server === "exa" && (action === "web_search_exa" || action === "web_fetch_exa");
    const searchMcp = action === "search" || action === "web_search_exa";
    const proposal = server === "knowledge" && (action === "propose_note" || action === "propose_edit");
    const cardTool = proposal || (server === "knowledge" && ["list_proposals", "related", "status", "resolve_target", "stage_section"].includes(action));
    const service = services.get(toolName);
    const friendlyMcp = knowledge || exa || cardTool || service;
    const matchesFor = (output: string, structured: unknown) => knowledge
      ? knowledgeResponse(output, structured)?.results : exaMatches(output);
    const renderers: ToolRenderers = {
      renderShell: "self",
      renderCall(args, theme, context) {
        const expanded = context.expanded;
        context.state.commandView = bash || codemode;
        if (bash && (!expanded || context.isError)) delete context.state.bashLayout;
        const live = context.isPartial && interactive && active;
        const running = live && context.executionStarted;
        const pulsing = live && (context.executionStarted || bash || codemode);
        const now = pulsing ? Date.now() : 0;
        if (running) context.state.executionStartedAt ??= now;
        if (pulsing) context.state.pulseStartedAt ??= now;
        const liveMs = running ? Math.max(0, now - (context.state.executionStartedAt as number)) : 0;
        const pulseStep = pulsing ? Math.max(0, now - (context.state.pulseStartedAt as number)) / pulseInterval : 0;
        if (pulsing) {
          const changed = pending.get(context.toolCallId)?.state !== context.state;
          pending.set(context.toolCallId, { invalidate: context.invalidate, state: context.state, step: pulseStep });
          if (changed) updateMotion();
        } else if (pending.delete(context.toolCallId)) updateMotion();

        if (context.state.commandView && interactive) {
          const depth = expanded ? context.state.commandOnly ? 1 : 2 : context.state.codemodeFolded ? -1 : 0;
          if (!paneHidden && depth > context.state.depth && context.state.commandHeader) {
            openings.set(context.state, { at: Date.now(), rows: 0 });
            updateMotion();
          } else if (depth < context.state.depth && openings.delete(context.state)) updateMotion();
          context.state.depth = depth;
        }
        const scope = fileScope(toolName, args, context.cwd, context.state);
        const pathColor = scope === "project" ? "accent" : scope === "external" ? "warning" : scope === "tmp" ? "muted" : "toolOutput";
        const pathMarker = scope === "tmp" || scope === "external" ? `[${scope}] ` : "";
        const prepared = context.state.preparedDiff as PreparedDiff | undefined;
        const delta = context.state.deltaView as DeltaView | undefined;
        const deltaOutput = delta?.appearance === theme.appearance ? delta.output : undefined;
        const compactStats = toolName === "edit" && !context.isPartial && !context.isError ? prepared?.stats : undefined;
        const stats = deltaOutput && compactStats ? {
          added: compactStats.added + compactStats.modified,
          removed: compactStats.removed + compactStats.modified,
          modified: 0,
        } : compactStats;
        const label = progress ? "agent progress" : service ? service : exa ? `${searchMcp ? "search" : "fetch"} · exa`
          : clean(action ? `${action.replaceAll("_", " ")} · ${server}` : toolName.replaceAll("_", " "));
        const target = action === "propose_note" && proposal ? args?.title
          : cardTool ? args?.object_name ?? args?.path : knowledge ? searchMcp ? args?.text : args?.path : args?.query;
        const urls = exa && !searchMcp && Array.isArray(args?.urls) ? args.urls : [];
        const detail = management ? args?.action : toolName === "contact_supervisor" ? args?.reason
          : toolName === "subagent_launch" ? args?.agent ?? args?.key : toolName === "bg_wait" ? args?.all ? "all" : "" : undefined;
        const argsPreview = typeof detail === "string" ? clean(detail).replaceAll("_", " ").replace(/\s+/g, " ")
          : progress ? "" : service ? clean([args?.query, args?.server, args?.uri].filter(x => typeof x === "string").join(" · ") || (toolName.startsWith("list_") ? "all servers" : "")).replace(/\s+/g, " ") : friendlyMcp
          ? searchMcp && typeof target === "string" ? preview({ query: JSON.stringify(target) })
            : cardTool && typeof target === "string" ? clean(proposal && action === "propose_note" ? target : basename(target, ".md")).replace(/\s+/g, " ")
            : knowledge && typeof target === "string"
              ? clean(basename(target, ".md") + (typeof args?.heading === "string" ? ` › ${args.heading}` : "")).replace(/\s+/g, " ")
              : typeof urls[0] === "string" ? clean(urls[0]) + (urls.length > 1 ? ` +${urls.length - 1}` : "") : ""
          : bash || codemode || mcp ? "" : list
            ? listTarget(toolName, args ?? {}, expanded, projectRoot(context.cwd))
            : !expanded && scope === "project" && typeof args?.path === "string"
              ? preview({ path: projectPath(args.path, projectRoot(context.cwd)) }) : preview(args ?? {});
        const readRange = toolName === "read" && typeof args?.path === "string" && argsPreview
          ? formatReadLineRange(args.offset, args.limit) : "";
        const outcome = !context.isPartial && !context.isError
          ? toolName === "write" ? writeKinds.get(context.toolCallId) ?? "Written" : context.state.outcome as string | undefined
          : undefined;
        const searchScope = context.state.shellSearchScope as string | undefined;
        const padding = " ".repeat(context.outputPad);
        const complete = context.argsComplete || context.executionStarted || !context.isPartial;
        const rawCommand = bash && typeof args?.command === "string" ? complete ? args.command : args.command.slice(0, 512).split(/[\r\n]/, 1)[0] : "";
        let shell = context.state.bashInput as { raw: string; input: BashInput; complete: boolean } | undefined;
        if (bash && (shell?.raw !== rawCommand || shell.complete !== complete)) {
          const input = bashInput(rawCommand);
          if (!complete) {
            input.summary = bashPreview(input.command, "generating") ?? null;
            if (!input.summary) input.command = /^\s*([\w./-]+)/.exec(input.command)?.[1] ?? "";
          }
          shell = { raw: rawCommand, input, complete };
          context.state.bashInput = shell;
        }
        const command = shell?.input.command ?? "";
        if (bash) context.state.commandSource = command;
        const commandHeader = expanded ? context.state.commandHeader : undefined;
        const shellSummary = shell ? storedBashPreview(shell.input) : undefined;
        const semantic = shellSummary?.steps[0].brief;
        const elapsedMs = context.isPartial ? liveMs : context.durationMs;
        const failed = (bash || list) && context.isError && !context.isPartial;
        const previewText = (text: string) => theme.style(text, { fg: argumentColor(theme) });
        const limit = bash && typeof args?.timeout === "number" && Number.isFinite(args.timeout) && args.timeout > 0 ? args.timeout : undefined;
        const showLimit = limit !== undefined && elapsedMs !== undefined &&
          elapsedMs >= (context.isPartial ? minToolTimingMs : limit * 1000 * 0.8);
        const timeout = expanded && limit !== undefined ? ` (timeout ${limit} s)` : "";
        const argumentsText = expanded && !progress && !codemode && !list && !friendlyMcp && !["bash", "edit", "read"].includes(toolName)
          ? clean(JSON.stringify(args ?? {}, null, 2)) : "";
        const render = (width: number, finish?: Finish) => {
          const difference = failed && context.state.diffFound;
          const timedOut = failed && context.state.bashTimedOut;
          const cancelled = failed && context.state.bashCancelled;
          const status = difference ? expanded ? "Differences · exit 1" : "Differences"
            : failed ? timedOut ? "Timed out" : cancelled ? "Cancelled" : "Failed" : friendlyMcp ? outcome : undefined;
          const error = context.isError && !difference && !cancelled;
          const timing = elapsedLabel(elapsedMs, !expanded && (timedOut || showLimit) ? limit : undefined);
          if (codemode) return codemodeRows(context.state.trace, batch, width, padding, theme, timing, running, context.isPartial, expanded,
            !expanded && !!context.state.codemodeFolded, expanded ? context.state.commandRow : undefined, pulsing ? pulseStep : undefined, finish);
          const column = bash && (!expanded || !complete) ? commandColumn(width, false) : "";
          const origin = padding + (column && finishLabel(theme, column, false, error, finish));
          const metadata = [status, timing].filter(Boolean).join(" · ");
          const available = width - timingInset;
          const metaWidth = Math.floor(available * 0.5);
          const meta = bash || list ? commandMeta(theme, width, status ?? "", error, timing, expanded, finish)
            : !metadata || available < 16 ? "" : finishTiming(theme, truncateToWidth(metadata, metaWidth), expanded, timing ? finish : undefined);
          if (finish && bash && expanded) {
            const rows = finish.rows.slice();
            rows[0] = finishHeading(rows[0], theme, finish, error);
            if (timing && finish.age < coastMs) {
              const steady = commandMeta(theme, width, status ?? "", error, timing, true);
              const last = rows.length - 1;
              if (steady) rows[last] = rows[last].replace(steady, meta);
            }
            return rows;
          }
          const detail = !expanded && shellSummary?.steps.some(step => step.change || step.scope || step.target || step.priority?.length || step.brief && step.brief !== step.text);
          const titleLimit = list || detail || bash && width < 64 ? width : compactToolWidth(width);
          const titleWidth = meta ? Math.min(titleLimit, available - visibleWidth(meta) - 1) : expanded ? width : titleLimit;
          if (bash && !expanded && meta && titleWidth <= padding.length + column.length) {
            return [truncateToWidth(withRightMetadata(truncateToWidth(origin, Math.max(0, titleWidth)), meta, width), width)];
          }
          const coasting = finish && !error && !expanded && finish.age < coastMs;
          const animate = (text: string, boldLength = 0) => pulsing || coasting
            ? runningPulse(text, theme, finish?.step ?? pulseStep, false, boldLength, undefined, toolName, finish) : text;
          const withMeta = (left: string) => withRightMetadata(left, meta, width);
          const withCount = (left: string, count: string) => {
            const suffix = count ? quietMetadata(theme, count, expanded) : "";
            return meta ? withRightMetadata(left, meta + suffix, width) : left + suffix;
          };
          const withLastMeta = (rows: string[], right = meta) => {
            if (right) {
              const last = rows.length - 1;
              if (visibleWidth(rows[last]) + visibleWidth(right) < available) rows[last] = withRightMetadata(rows[last], right, width);
              else rows.push(withRightMetadata("", right, width));
            }
            return rows;
          };
          const paint = (rows: string[]) => expandedRows(rows, expanded, width, theme);
          if (bash) {
            if (!expanded || !complete) {
              const search = outcome ? " · " + outcome : "";
              const scope = searchScope ? " · " + searchScope : "";
              const room = Math.max(0, titleWidth - padding.length - column.length);
              const count = room - visibleWidth(scope + search) >= 12 ? search : "";
              const limit = room - visibleWidth(count ? scope + count : "");
              const compact = semantic && shellSummary ? commandLine(shellSummary, limit, theme) : undefined;
              const preview = !compact && shellSummary ? bashPreviewLine(shellSummary, limit) : undefined;
              const lines = command.split("\n");
              const more = compact?.more ?? preview?.more ?? (complete ? bashExtraLines(lines.length, limit) : "");
              const line = compact?.line ?? previewText(preview ? preview.text + preview.badges : truncateToWidth(lines[0] || (complete ? "…" : ""), limit - more.length));
              const header = origin + animate(line, compact?.title.length) + (count ? previewText(scope) : "");
              return [truncateToWidth(withMeta(header + quietMetadata(theme, count || more)), width)];
            }
            const shell = failed && !difference && !context.state.commandOnly ? command.split("\n").map(line => theme.style(line, toolStatusStyle(theme, "error"))).join("\n")
              : context.isPartial && !context.argsComplete ? command
              : emphasizeArguments(command, highlighted(command, "bash", text => theme.fg("toolOutput", text)), commandHeader, theme);
            const [first, ...rest] = shell.split("\n");
            const prefix = semantic || width <= padding.length + shellLabel.length + shellSeparator.length ? padding
              : failed && !difference ? padding + theme.style(shellLabel, toolStatusStyle(theme, "error", true)) + theme.style(shellSeparator, toolStatusStyle(theme, "error"))
              : padding + theme.fg("toolTitle", theme.bold(shellLabel)) + previewText(shellSeparator);
            const indent = padding + " ";
            const titleRoom = Math.max(1, width - Math.max(visibleWidth(prefix), indent.length));
            const firstRows = wrapTextWithAnsi(animate(command ? first : previewText("…")), titleRoom);
            const rows = firstRows.map((row, i) => (i === 0 ? prefix : indent) + row);
            if (rest.length) {
              for (const row of wrapTextWithAnsi(rest.join("\n"), Math.max(1, width - indent.length))) rows.push(indent + row);
            }
            if (timeout) {
              const last = rows.length - 1;
              if (visibleWidth(rows[last]) + visibleWidth(timeout) <= width) rows[last] += quietMetadata(theme, timeout, expanded);
              else rows.push(indent + quietMetadata(theme, timeout.trimStart(), expanded));
            }
            return paint(withLastMeta(rows).map(row => truncateToWidth(row, width)));
          }
          const style = error ? toolStatusStyle(theme, "error", true) : toolNameStyle(toolName, theme);
          if (finish) style.fg = finishColor(theme, style.fg, finish.age, error);
          const prefix = theme.style(label, style);
          const counts = stats ? [stats.added && `+${stats.added}`, stats.removed && `−${stats.removed}`,
            stats.modified && `~${stats.modified}`].filter(Boolean).join(" ") : list ? outcome ?? "" : "";
          const count = counts ? (meta || list ? " · " : " ") + counts : "";
          const badge = outcome && !friendlyMcp && !list ? quietMetadata(theme, ` · ${outcome}`, expanded) : "";
          const title = padding + prefix;
          const compactPath = !expanded && fileCall && argsPreview;
          const minPathWidth = compactPath ? Math.min(visibleWidth(argsPreview), visibleWidth(basename(argsPreview)) + 1) : 0;
          const shownBadge = titleWidth - visibleWidth(title) - visibleWidth(badge) > minPathWidth ? badge : "";
          const room = titleWidth - visibleWidth(shownBadge);
          const pathRoom = room - visibleWidth(title) - 1;
          const suffix = count && (pathRoom - visibleWidth(count) >= minPathWidth || expanded && !meta) ? count : "";
          const argsRoom = pathRoom - visibleWidth(suffix);
          const range = expanded || argsRoom >= minPathWidth + readRange.length ? readRange : "";
          const rangeLabel = range ? quietMetadata(theme, range, expanded) : "";
          const displayArgs = compactPath && argsRoom > 0
            ? shortenPath(argsPreview, pathMarker, minPathWidth, argsRoom - range.length) : pathMarker + argsPreview;
          const line = title + (argsPreview ? " " + (expanded ? theme.fg(pathColor, displayArgs) : previewText(displayArgs)) : "");
          const paintedCount = expanded && (fileCall || list) && suffix ? quietMetadata(theme, suffix, expanded) : "";
          const header = expanded && (fileCall || list)
            ? withLastMeta(wrapTextWithAnsi(animate(line + badge, label.length) + rangeLabel + (meta ? "" : paintedCount), Math.max(1, width)),
                meta && meta + paintedCount)
            : [truncateToWidth(withCount(animate(truncateToWidth(line, room - range.length - suffix.length) + shownBadge, label.length) + rangeLabel, suffix), width)];
          return paint(argumentsText ? [...header, ...indentedLines(theme.fg("muted", argumentsText), padding, width)] : header);
        };
        if (codemode && !context.isPartial && !expanded) return {
          ...decorate(context.state, theme, cacheLines(render), render),
          handleMouse(event) {
            const trace = context.state.trace as CodemodeTrace | undefined;
            if (event.type !== "click" || event.button !== "left" || !trace || trace.calls.length < 2) return;
            const column = commandColumn(event.width, !batch, trace.calls.length);
            if (context.state.codemodeFolded || event.y === 0 && event.x < padding.length + column.length) {
              context.state.codemodeFolded = !context.state.codemodeFolded;
              context.invalidate();
              return { handled: true };
            }
            if (event.y > 0 || trace.failure === undefined) context.state.commandRow = event.y;
          },
        };
        const component = context.isPartial || codemode || failed ? cacheLines(render) : finishedComponent(context.state, expanded ? "call:open" : "call:closed",
          [theme.colors, scope, argsPreview, readRange, outcome, searchScope, padding, command, elapsedMs, limit, argumentsText, context.isError,
            shellSummary, commandHeader, stats?.added, stats?.removed, stats?.modified], render);
        return decorate(context.state, theme, component, render);
      },
      renderResult(result, { expanded, isPartial }, theme, context) {
        const startedAt = context.state.executionStartedAt;
        context.state.foldConsecutive = !isPartial && !context.isError && (context.durationMs ?? 0) < minToolTimingMs &&
          (list || mcp || service || toolName === "read" || toolName === "write" || toolName === "tool_search");
        if (context.state.foldConsecutive) {
          context.state.groupTitleStyle = toolNameStyle(toolName, theme);
          context.state.groupStyle = metadataStyle(theme);
        }
        if (progress && !context.isError && !isPartial) {
          const reports = (result.details as { reports?: ProgressReport[] } | undefined)?.reports;
          if (reports) return cacheLines(width => progressRows(reports, theme, expanded, " ".repeat(context.outputPad), width));
        }
        if (codemode) {
          const batchDetails = batch ? (result.details as { calls?: BatchCall[] } | undefined)?.calls : undefined;
          const batchData = batchDetails && batchTrace(context.toolCallId, context.args?.commands, batchDetails,
            result.content[0]?.type === "text" ? result.content[0].text : "");
          const calls = batchData?.calls ?? (result.details as CodemodeToolDetails | undefined)?.calls ?? [];
          const inputs = nestedBashInputs(calls, context.toolCallId, codemodeBash.get(context.toolCallId));
          const differences = new Set(calls.filter(call => call.status === "error" &&
            diffFound(inputs.get(call)?.command, call.shellOutcome, call.error)));
          const commands = new Map(calls.map(call => [call, codemodeCommand(call, inputs.get(call))]));
          const rows = isPartial ? calls : batchReads(calls);
          const trace: CodemodeTrace = { logs: batchData?.logs, calls, rows, project: projectRoot(context.cwd), inputs, differences, commands };
          context.state.trace = trace;
          context.state.commandSource = calls.length === 1 ? inputs.get(calls[0])?.command : undefined;
          const header = expanded ? context.state.commandHeader : undefined;
          const commandOnly = expanded && context.state.commandOnly;
          const shellCalls = commandOnly ? calls.filter(call => call.name === "bash") : undefined;
          const source = expanded && !shellCalls?.length && typeof context.args?.code === "string" ? clean(context.args.code) : "";
          const padding = " ".repeat(context.outputPad);
          const scriptLines = (width: number) => indentedLines(highlighted(source, "javascript", text => theme.fg("toolOutput", text)), padding + " ", width);
          const liveScript = source && isPartial ? finishedComponent(context.state, "script:open", [theme.colors, padding, source], scriptLines) : undefined;
          const first = result.content[0];
          const content = first?.type === "text" && /^Script (?:completed|failed)\nWall time [\d.]+ seconds\nOutput:\n$/.test(first.text)
            ? result.content.slice(1) : result.content;
          if (context.isError && !batchData) {
            const error = content.findLast(block => block.type === "text" && block.text.includes("Script error:\n")) ?? content.at(-1);
            const message = error?.type === "text" ? clean(error.text) : "";
            trace.failure = message.split("Script error:\n").at(-1)!.trim().split("\n", 1)[0].replace(/\s+/g, " ");
          }
          context.state.commandGroup = calls.length > 1 || calls.length > 0 && trace.failure !== undefined;
          if (!expanded && !isPartial || commandOnly && context.state.commandRow !== undefined) return new Text("", 0, 0);
          const output = !isPartial && !commandOnly && expanded && !batchData?.logs.size ? content.map(block =>
            block.type === "text" ? shellLog(block.text)
              : block.type === "image" ? `[image: ${clean(block.mimeType)}]` : `[${clean(block.type)}]`).join("\n") : "";
          const render = (width: number) => {
            const elapsed = isPartial && interactive && active && typeof startedAt === "number" ? Math.max(0, Date.now() - startedAt) : undefined;
            const live = elapsed !== undefined && elapsed >= codemodePreviewDelayMs;
            const eligible = shellCalls ?? (expanded ? calls : live ? calls.filter(call => call.status === "running") : []);
            const shown = expanded ? eligible : eligible.slice(0, codemodePreviewRows);
            const indent = padding + (expanded ? " " : " ".repeat(commandColumn(width, !batch, calls.length).length));
            const lines = shown.flatMap(call => {
              const preview = expanded && calls.length > 1 && inputs.has(call)
                ? codemodeCallLines(call, theme, indent, width, false, undefined, trace)[0] : header;
              return codemodeCallLines(call, theme, indent, width, expanded, elapsed, trace, commandOnly, preview);
            });
            const section = (label: string, rows: string[]) => {
              if (lines.length) lines.push("");
              lines.push(truncateToWidth(padding + " " + quietMetadata(theme, label, true), width), ...rows);
            };
            if (source) section("Script", liveScript?.render(width) ?? scriptLines(width));
            if (output) {
              const log = (context.isError ? theme.style(output, toolStatusStyle(theme, "error")) : theme.fg("toolOutput", output))
                + (output.includes("\x1b[") ? "\x1b[0m" : "");
              section("Output", indentedLines(log, padding + " ", width));
            }
            const hidden = eligible.length - shown.length;
            if (hidden && shown.length > 0) {
              lines.push(truncateToWidth(padding + " " + quietMetadata(theme, `… ${hidden} more ${hidden === 1 ? "call" : "calls"}`), width));
            }
            return expandedRows(lines, expanded, width, theme);
          };
          const component = isPartial ? cacheLines(render) : finishedComponent(context.state, commandOnly ? "result:command" : "result:open",
            [theme.colors, result.content, result.details, padding, context.isError, source, header], render);
          return decorate(context.state, theme, component);
        }
        if (bash && !isPartial && context.isError) {
          // Bash appends the termination reason after stdout; an earlier line may be command output.
          const first = result.content[0];
          const outcome = (result.details as { shellOutcome?: CodemodeCall["shellOutcome"] } | undefined)?.shellOutcome;
          context.state.diffFound = diffFound(context.args?.command, outcome, first?.type === "text" ? first.text : undefined);
          const last = result.content.at(-1);
          const tail = last?.type === "text" ? last.text.slice(last.text.lastIndexOf("\n") + 1) : "";
          const expected = `Command timed out after ${context.args?.timeout} seconds`;
          context.state.bashCancelled = outcome?.kind === "cancelled";
          if ((context.state.bashCancelled || context.state.diffFound) && finishes.delete(context.state)) updateMotion();
          context.state.bashTimedOut = outcome?.kind === "timeout" || tail === expected || tail.startsWith(expected + ". The shell exited with code ");
        }
        if (bash && context.state.commandOnly) return new Text("", 0, 0);
        const search = bash && !isPartial && !context.isError && context.state.outcome === undefined
          ? shellSearch(context.args?.command) : undefined;
        const command = context.args?.command;
        const tailRows = bash && isPartial && !expanded && interactive && active &&
          typeof startedAt === "number" && Date.now() - startedAt >= bashPreviewDelayMs
          ? typeof command === "string" && shellProgram(command) === "ssh" ? sshTailRows : bashTailRows
          : 0;
        if (bash && !tailRows) delete context.state.bashTail;
        let layout = bash && expanded && !context.isError ? context.state.bashLayout as BashLayout | undefined : undefined;
        if (bash && (!expanded || !isPartial || context.isError)) delete context.state.bashLayout;
        if (toolName === "bash" && !expanded && !search && !tailRows) return new Text("", 0, 0);
        const details = result.details as { diff?: unknown; patch?: unknown; scopeLabels?: DiffScopeLabels } | undefined;
        const diff = typeof details?.diff === "string" ? clean(details.diff) : undefined;
        let prepared = context.state.preparedDiff as PreparedDiff | undefined;
        if (toolName === "edit" && !isPartial && !context.isError && prepared?.diff !== diff) {
          prepared = diff ? prepareDiff(diff) : undefined;
          context.state.preparedDiff = prepared;
          queueMicrotask(context.invalidate);
        }
        const showDiff = toolName === "edit" && !isPartial && !context.isError
          && (expanded || fileScope(toolName, context.args, context.cwd, context.state) !== "tmp") ? prepared : undefined;
        let delta = context.state.deltaView as DeltaView | undefined;
        const patch = typeof details?.patch === "string" && Buffer.byteLength(details.patch) <= 128 * 1024 ? details.patch : undefined;
        if (delta && (delta.patch !== patch || delta.appearance !== theme.appearance)) {
          context.state.deltaView = undefined;
          delta = undefined;
        }
        if (delta) delta.visible = Boolean(showDiff);
        if (interactive && showDiff && patch && !delta) {
          const view: DeltaView = { patch, appearance: theme.appearance, visible: true };
          const currentSession = session;
          context.state.deltaView = view;
          delta = view;
          // A resumed transcript can contain many edits; render their patches sequentially.
          const schedule = (mounted?: () => boolean) => {
            const current = () => interactive && session === currentSession && context.state.deltaView === view && (!mounted || mounted());
            deltaQueue = deltaQueue.then(async () => {
              if (!current()) return;
              if (!view.visible) { context.state.deltaView = undefined; return; }
              const output = await renderDelta(patch, context.cwd, view.appearance);
              if (!current()) return;
              if (mounted && output) {
                view.colors = new Map(output.full.map(row => [row.kind + row.number, row.text]));
              } else view.output = output;
              if (view.visible) context.invalidate();
            });
          };
          const defer = context.state.deferEditPreview;
          if (typeof defer === "function") defer(schedule);
          else schedule();
        }
        const deltaOutput = interactive ? delta?.output : undefined;
        const summarize = !isPartial && !context.isError && (list || mcp || search || service) && context.state.outcome === undefined;
        const showBody = expanded || showDiff || context.isError || tailRows;
        if (!summarize && !showBody) return new Text("", 0, 0);
        const readOutput = () => result.content.map(block => {
          if (block.type === "text") return expanded && bash ? shellLog(block.text) : clean(block.text);
          if (block.type === "image") return `[image: ${clean(block.mimeType)}]`;
          return `[${clean(block.type)}]`;
        }).join("\n") || (mcp && result.structuredContent !== undefined ? clean(JSON.stringify(result.structuredContent, null, 2)) : "");
        if (summarize) {
          const output = service ? "" : readOutput();
          if (search) {
            const record = result.structuredContent as { output?: unknown; truncated?: boolean } | undefined;
            const text = clean(typeof record?.output === "string" ? record.output : output.split("\n\n[Showing ")[0]);
            const count = text.trimEnd() ? text.trimEnd().split("\n").length : 0;
            const limited = Boolean((details && "truncation" in details) || record?.truncated);
            context.state.shellSearchScope = clean(search.scope);
            context.state.outcome = `${count} ${search.noun}${count === 1 ? "" : "s"}${limited ? " (shown)" : ""}`;
          } else {
            const matches = friendlyMcp && searchMcp ? matchesFor(output, result.structuredContent) : undefined;
            const page = service ? serviceItems(toolName, result) : undefined;
            if (page) context.state.servicePage = page;
            context.state.outcome = service ? page?.summary ?? "" : cardTool ? knowledgeCard(action, knowledgeResponse(output, result.structuredContent))?.summary ?? ""
              : friendlyMcp ? (Array.isArray(matches)
              ? `${matches.length} ${matches.length === 1 ? "result" : "results"}` : "")
              : list ? listSummary(toolName, output, details as Record<string, unknown> | undefined)
                : mcpSummary(output, result.structuredContent);
          }
          queueMicrotask(context.invalidate);
        }
        if (!showBody) return new Text("", 0, 0);
        const path = context.args?.path ?? context.args?.file_path;
        const language = typeof path === "string" ? getLanguageFromPath(path) : undefined;
        const padding = " ".repeat(context.outputPad);
        const render = (width: number) => {
          const paint = (rows: string[]) => expandedRows(rows, expanded, width, theme);
          if (showDiff) {
            const metadata = (text: string) => quietMetadata(theme, clean(text).replace(/\s+/g, " "), expanded);
            const labels = details?.scopeLabels;
            let rows: string[];
            if (deltaOutput) {
              const format = (row: DeltaRow) => {
                if (!row.number) return metadata(row.text);
                const body = row.kind === " " ? theme.fg("toolDiffContext", " " + row.text) : row.text;
                return diffNumber(row.number, deltaOutput.digits, row.kind, theme, expanded) + body;
              };
              const kind = (row: DeltaRow) => row.number ? row.kind : "";
              rows = expanded ? deltaOutput.full.map(format) : editPreview(deltaOutput.full, kind, format, labels, metadata);
            } else {
              const format = (row: DiffRow) => {
                if (delta?.colors && "sign" in row && row.sign !== "~") {
                  const colored = delta.colors.get(row.sign + row.number);
                  if (colored && stripVTControlCharacters(colored) === row.sign + " " + row.code) {
                    return diffNumber(row.number, showDiff.digits, row.sign, theme, expanded) + colored;
                  }
                }
                return quietDiff(row, showDiff.digits, theme, expanded);
              };
              const kind = (row: DiffRow) => "sign" in row ? row.sign : row.number ? " " : "";
              rows = expanded ? showDiff.full.map(format) : editPreview(showDiff.compact, kind, format, labels, metadata);
            }
            if (expanded) return paint(indentedLines(rows.join("\n"), padding, width));
            const indent = padding + " ";
            return rows.map(row => truncateToWidth(indent + row.replace(/\t/g, "    "), width, "…"));
          }
          if (service && toolName.startsWith("list_") && !isPartial && !context.isError) {
            const page = context.state.servicePage as ReturnType<typeof serviceItems>;
            if (page && page.items.every(i => typeof (i?.uri ?? i?.uriTemplate) === "string")) {
              const lines = page.items.map(i => theme.fg("accent", clean([i.server, i.name].filter(Boolean).join(" · "))) + "  " + clean(i.uri ?? i.uriTemplate));
              for (const e of page.errors) lines.push(theme.style(clean(`${e?.server}: ${e?.error}`), toolStatusStyle(theme, "error")));
              if (typeof page.cursor === "string") lines.push(theme.fg("muted", "Next cursor: " + clean(page.cursor)));
              return paint(indentedLines(lines.join("\n") || "No entries", padding, width));
            }
          }
          if (tailRows) {
            const indent = padding + " ";
            const columns = Math.max(1, width - indent.length);
            const block = result.content.length === 1 ? result.content[0] : undefined;
            const raw = block?.type === "text";
            const source = raw ? block.text : readOutput();
            // Spinner invalidations rebuild this component without changing the log or its layout.
            let tail = context.state.bashTail as { source: string; raw: boolean; columns: number; limit: number; rows: string[] } | undefined;
            if (!tail || tail.source !== source || tail.raw !== raw || tail.columns !== columns || tail.limit !== tailRows) {
              context.state.bashTail = tail = { source, raw, columns, limit: tailRows, rows: bashTail(raw ? clean(source) : source, columns, tailRows) };
            }
            return tail.rows.map(row => truncateToWidth(indent + quietMetadata(theme, row), width));
          }
          const output = readOutput();
          if (!expanded && context.isError) {
            const reason = output.trim().split("\n", 1)[0];
            return reason ? [truncateToWidth(padding + " " + theme.style(reason, toolStatusStyle(theme, "error")), compactToolWidth(width))] : [];
          }
          if (cardTool && !isPartial && !context.isError) {
            const card = knowledgeCard(action, knowledgeResponse(output, result.structuredContent));
            if (card) {
              const fields = [...card.fields];
              if (proposal) {
                for (const key of ["topic", "reason", "parent", "aliases", "links"]) {
                  const value = context.args?.[key];
                  const text = Array.isArray(value) ? value.filter(item => typeof item === "string").join(", ") : value;
                  if (typeof text === "string" && text) fields.push([key[0].toUpperCase() + key.slice(1), text]);
                }
              }
              const rows = fields.flatMap(([label, value]) => indentedLines(
                quietMetadata(theme, clean(label) + ": ", expanded) + theme.fg("toolOutput", clean(value)), padding, width));
              const body = proposal && context.args?.body;
              if (typeof body === "string" && body.trim()) {
                const indent = padding + " ";
                const note = new Markdown(clean(body), 0, 0, getMarkdownTheme());
                rows.push("", ...note.render(Math.max(1, width - indent.length)).map(row => truncateToWidth(indent + row, width)));
              }
              return paint(rows);
            }
          }
          if (!service && !cardTool && friendlyMcp && !isPartial && !context.isError) {
            const noteText = searchMcp ? undefined : knowledge ? knowledgeResponse(output, result.structuredContent)?.text : output;
            if (typeof noteText === "string") {
              const indent = padding + " ";
              const note = new Markdown(clean(noteText), 0, 0, getMarkdownTheme());
              return paint(note.render(Math.max(1, width - indent.length)).map(row => truncateToWidth(indent + row, width)));
            }
            const matches = searchMcp ? matchesFor(output, result.structuredContent) : undefined;
            if (Array.isArray(matches)) {
              if (matches.length === 0) return paint(indentedLines(theme.fg("muted", "No results"), padding, width));
              const rows: string[] = [];
              const indent = padding + " ";
              for (const [index, item] of matches.entries()) {
                const title = typeof item?.title === "string" ? item.title : item?.path;
                if (typeof title !== "string") return paint(indentedLines(theme.fg("toolOutput", output), padding, width));
                if (index > 0) rows.push("");
                const number = `${index + 1}. `;
                const hanging = " ".repeat(number.length);
                const titleWidth = Math.max(1, width - indent.length - hanging.length);
                const titleRows = wrapTextWithAnsi(theme.fg("accent", theme.bold(clean(title))), titleWidth);
                for (const [i, row] of titleRows.entries()) {
                  rows.push(truncateToWidth(indent + (i === 0 ? quietMetadata(theme, number, expanded) : hanging) + row, width));
                }
                if (typeof item.heading === "string" && item.heading !== title) {
                  const heading = item.heading.startsWith(`${title} > `) ? item.heading.slice(title.length + 3) : item.heading;
                  const detail = knowledge ? `Section: ${heading.replace(/ > /g, " → ")}` : heading;
                  rows.push(truncateToWidth(indent + hanging + quietMetadata(theme, clean(detail), expanded), width));
                }
                if (typeof item.snippet === "string") {
                  const excerpt = searchExcerpt(item.snippet, knowledge);
                  if (excerpt) rows.push(...indentedLines(theme.fg("toolOutput", excerpt), padding + hanging, width).slice(0, 2));
                }
              }
              return paint(rows);
            }
          }
          if (bash) {
            const log = theme.fg("toolOutput", output) + (output.includes("\x1b[") ? "\x1b[0m" : "");
            const previous = layout;
            if (!isPartial) layout = undefined;
            const background = theme.style("", { bg: expandedBackgrounds[theme.appearance] });
            if (previous && previous.width === width && previous.padding === padding && previous.colors === theme.colors &&
              previous.appearance === theme.appearance && previous.background === background && previous.log === log) return previous.rows;
            const rows = output ? paint(["", ...indentedLines(log, padding, width)]) : [];
            if (expanded && isPartial && !context.isError) {
              context.state.bashLayout = layout = { log, width, padding, colors: theme.colors, appearance: theme.appearance, background, rows };
            }
            return rows;
          }
          if (list && !context.isError) return paint(indentedLines(listOutput(toolName, output, theme), padding, width));
          const plain = (text: string) => context.isError && !context.state.diffFound ? theme.style(text, toolStatusStyle(theme, "error")) : theme.fg("toolOutput", text);
          const outputLanguage = toolName === "read" && !isPartial && !context.isError ? language : undefined;
          return paint(indentedLines(highlighted(output, outputLanguage, plain), padding, width));
        };
        const component = isPartial ? cacheLines(render) : finishedComponent(context.state, expanded ? "result:open" : "result:closed",
          [theme.colors, result.content, result.structuredContent, showDiff, deltaOutput, details?.scopeLabels, language, padding, tailRows, context.isError], render);
        return decorate(context.state, theme, component);
      },
    };
    return toolName === "subagent" ? subagentChat.wrap(renderers) : renderers;
  });
}
