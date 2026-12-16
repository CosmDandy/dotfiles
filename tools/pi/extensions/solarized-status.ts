import { calculateContextTokens, CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Marked, matchesKey, mixColors, rgbColor, Text, truncateToWidth, visibleWidth, wrapTextWithAnsi, type StackEntry, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { execFile, spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { fleetFooterEvent, type FleetFooterUpdate } from "../subagents/fleet-footer.ts";
import { subagentLivenessEvent } from "../subagents/session-liveness.ts";

const lightReady = rgbColor(152, 161, 106);
const breathPeriod = 5800;
const sparkLevels = ["𜺣", "🬏", "▖", "🬓"];
const darkNotice = { paper: rgbColor(0, 43, 54), warn: rgbColor(229, 179, 76), risk: rgbColor(255, 133, 119), pace: rgbColor(138, 160, 163) };
const lightNotice = { paper: rgbColor(253, 246, 227), warn: rgbColor(148, 101, 9), risk: rgbColor(182, 47, 34), pace: rgbColor(88, 110, 117) };
const darkEdge = { resting: rgbColor(113, 121, 121), live: rgbColor(92, 182, 170) };
const lightEdge = { resting: rgbColor(146, 146, 140), live: rgbColor(51, 140, 131) };
const ribbonGray = "\x1b[2;38;5;11m";
const ribbonSeparator = ` ${ribbonGray}·\x1b[0m `;
type TurnPhase = "wait" | "generation" | "bash" | "tools";
type TurnSpan = { phase: TurnPhase; from: number; to: number };
type TurnTiming = { started: number; spans: TurnSpan[]; tokens: number; textSeconds: number };

function summarizeTurn(turn: TurnTiming, ended: number, aborted: boolean) {
  const breakdown = { wait: 0, generation: 0, bash: 0, tools: 0, parallel: 0, other: 0 };
  const active = { wait: 0, generation: 0, bash: 0, tools: 0 };
  const edges = turn.spans.flatMap(({ phase, from, to }) => {
    const start = Math.max(turn.started, from);
    const end = Math.min(ended, to);
    return start < end ? [{ at: start, phase, delta: 1 }, { at: end, phase, delta: -1 }] : [];
  }).sort((a, b) => a.at - b.at);
  let previous = turn.started;
  for (const { at, phase, delta } of edges) {
    // Overlapping calls consume a single wall-clock interval, not one interval per call.
    const bucket = active.bash ? active.tools ? "parallel" : "bash" : active.tools ? "tools"
      : active.generation ? "generation" : active.wait ? "wait" : "other";
    breakdown[bucket] += at - previous;
    active[phase] += delta;
    previous = at;
  }
  breakdown.other += ended - previous;
  return { total: ended - turn.started, ...breakdown, aborted,
    speed: turn.textSeconds > 0 ? turn.tokens / turn.textSeconds : undefined };
}

const minTurnTimingMs = 30_000;
const frameInset = (columns: number): number => columns >= 10 ? 3 : 0;
const captionText = (text: string) => stripVTControlCharacters(text).replace(/[\p{Cc}\p{Cf}]/gu, "").trim();

function compactWarning(usage: ReturnType<ExtensionContext["getContextUsage"]>, branch: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>, enabled: boolean) {
  if (!enabled || usage?.tokens == null || usage.contextWindow <= 0) return;
  const threshold = Math.ceil(usage.contextWindow * 65 / 100);
  const left = Math.max(0, threshold - usage.tokens);
  const samples: number[] = [];
  let end = 0;
  for (let i = branch.length - 1; i >= 0 && samples.length < 6; i--) {
    const entry = branch[i];
    if (entry.type === "compaction" || entry.type === "context_edit" || entry.type === "model_change") break;
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "assistant" && !end && (message.stopReason === "stop" || message.stopReason === "length")) {
      end = calculateContextTokens(message.usage);
    }
    if (message.role === "user") {
      if (!end && samples.length) break;
      if (!end) continue;
      samples.unshift(end);
      end = 0;
    }
  }
  const growth = samples.slice(1).map((value, i) => Math.max(0, value - samples[i]));
  const sorted = growth.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const rate = sorted.length ? (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2 : 0;
  if (left > threshold / 5 && left > 3 * rate) return;
  const turns = rate ? Math.floor(left / rate) : 0;
  const peak = Math.max(1, ...growth);
  const bars = growth.map(value => value ? sparkLevels[Math.max(0, Math.round(sparkLevels.length * value / peak) - 1)] : "·").join("");
  const amount = (n: number) => n < 1000 ? String(Math.round(n)) : Number((n / 1000).toFixed(1)) + "k";
  return { left: amount(left), risk: left <= rate, bars, pace: rate ? "+" + amount(rate) : "",
    estimate: rate ? (turns === 0 ? "<1 turn" : "≈" + turns + (turns === 1 ? " turn" : " turns")) : "to compact" };
}

function footerModelName(model: ExtensionContext["model"]): string {
  if (model?.api === "openai-codex-responses") {
    const match = /^gpt-(\d+(?:\.\d+)?)-([a-z]+)$/.exec(model.id);
    if (match) return `${match[1]} ${match[2][0].toUpperCase()}${match[2].slice(1)}`;
  }
  return model?.name ?? model?.id ?? "No model";
}

function ribbonRows([left, activity, limits]: [string, string, string], name: string, columns: number): string[] {
  const metrics = [activity, limits].filter(Boolean).join(ribbonSeparator);
  const leftWidth = visibleWidth(left);
  const metricsWidth = visibleWidth(metrics);
  const gap = columns - leftWidth - metricsWidth;
  const sameRow = gap >= 2;
  const room = (sameRow ? gap - 2 : metrics ? columns - metricsWidth : 0) - (metrics ? 3 : 0);
  const title = visibleWidth(name) <= room ? name : "";
  const right = [activity, title && `${ribbonGray}${title}\x1b[0m`, limits].filter(Boolean).join(ribbonSeparator);
  if (!right) return [left];
  return sameRow ? [left + " ".repeat(columns - leftWidth - visibleWidth(right)) + right] : [left, right];
}

type Window = { used_percentage: number; resets_at: number };
type WindowName = "five_hour" | "seven_day";
type ParsedLimits = Partial<Record<WindowName, Window | null>>;
const windowNames = ["five_hour", "seven_day"] as const;
const windowName = (minutes: unknown): WindowName | undefined => minutes === 300 ? "five_hour" : minutes === 10080 ? "seven_day" : undefined;
// Only actual subscription-window headers, never requests/minute or tokens/minute.
export function parseLimits(raw: Record<string, string>, now = Date.now() / 1000): ParsedLimits {
  const h = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k.toLowerCase(), v]));
  const result: ParsedLimits = {};
  const number = (key: string) => h[key]?.trim() ? Number(h[key]) : NaN;
  for (const name of ["primary", "secondary"]) {
    const prefix = `x-codex-${name}-`;
    const used = number(prefix + "used-percent");
    const minutes = number(prefix + "window-minutes");
    const resetAt = number(prefix + "reset-at");
    const after = number(prefix + "reset-after-seconds");
    const reset = Number.isFinite(resetAt) ? resetAt : now + after;
    if (!Number.isFinite(used) || used < 0 || !Number.isFinite(reset)) continue;
    const key = windowName(minutes);
    if (key) result[key] = { used_percentage: used, resets_at: reset };
  }
  // A zero-length slot beside a valid weekly window explicitly disables the short window.
  if (result.seven_day && !result.five_hour &&
    (number("x-codex-primary-window-minutes") === 0 || number("x-codex-secondary-window-minutes") === 0))
    result.five_hour = null;
  for (const [suffix, key] of [["5h", "five_hour"], ["7d", "seven_day"]] as const) {
    const prefix = `anthropic-ratelimit-unified-${suffix}-`;
    const utilization = number(prefix + "utilization"), reset = number(prefix + "reset");
    if (Number.isFinite(utilization) && utilization >= 0 && Number.isFinite(reset))
      result[key] = { used_percentage: utilization * 100, resets_at: reset };
  }
  return result;
}

type CodexLimitSlot = { window_minutes?: unknown; used_percent?: unknown; reset_at?: unknown } | null;

function parseCodexStreamLimits(raw: unknown): ParsedLimits {
  if (!raw || typeof raw !== "object") return {};
  const { type, metered_limit_name, limit_name, rate_limits } = raw as {
    type?: unknown; metered_limit_name?: unknown; limit_name?: unknown;
    rate_limits?: { primary?: CodexLimitSlot; secondary?: CodexLimitSlot };
  };
  const family = metered_limit_name ?? limit_name ?? "codex";
  if (type !== "codex.rate_limits" || typeof family !== "string" || family.trim().toLowerCase() !== "codex" || !rate_limits) return {};
  const slots = [rate_limits.primary, rate_limits.secondary];
  const result: ParsedLimits = {};
  for (const slot of slots) {
    if (!slot) continue;
    const key = windowName(slot.window_minutes);
    const { used_percent: used, reset_at: reset } = slot;
    if (key && typeof used === "number" && Number.isFinite(used) && used >= 0 && typeof reset === "number" && Number.isFinite(reset))
      result[key] = { used_percentage: used, resets_at: reset };
  }
  // Missing slots are inconclusive; an explicit null or zero-length slot disables the old short window.
  if (result.seven_day && !result.five_hour && slots.some(slot => slot === null || slot?.window_minutes === 0)) result.five_hour = null;
  return result;
}

type Observation = { observedAt: number } & (Window | { absent: true });
type ObservedLimits = Partial<Record<WindowName, Observation>>;

function observe(parsed: ParsedLimits, observedAt: number): ObservedLimits {
  const record: ObservedLimits = {};
  for (const name of windowNames) {
    const window = parsed[name];
    if (window !== undefined) record[name] = window === null ? { observedAt, absent: true } : { ...window, observedAt };
  }
  return record;
}

// Select the newest observation before checking expiry, so an older window cannot resurface.
function loadSharedObservations(cache: string, provider: string, now: number, latest: ObservedLimits = {}) {
  const merge = (record: ObservedLimits) => {
    for (const name of windowNames) {
      const window = record[name];
      if (!window || !Number.isFinite(window.observedAt) || window.observedAt > now) continue;
      if ("absent" in window ? window.absent !== true :
        !Number.isFinite(window.used_percentage) || window.used_percentage < 0 || !Number.isFinite(window.resets_at)) continue;
      const previous = latest[name];
      // A millisecond tie must not let a parallel snapshot resurrect a disabled window.
      if (!previous || window.observedAt > previous.observedAt ||
        (window.observedAt === previous.observedAt && "absent" in window)) latest[name] = window;
    }
  };
  const directory = join(cache, encodeURIComponent(provider));
  let files: string[] = [];
  try { files = readdirSync(directory); } catch { /* No observation for this provider yet. */ }
  for (const name of files) {
    if (!/^limits-\d+\.json$/.test(name)) continue;
    try { merge(JSON.parse(readFileSync(join(directory, name), "utf8"))); } catch { /* Ignore incomplete or corrupt cache files. */ }
  }
  // Also read diagnostics from runtimes that do not publish per-process snapshots.
  try {
    const diagnostic = JSON.parse(readFileSync(join(cache, "transport-diagnostic.json"), "utf8"));
    if (diagnostic.provider === provider) {
      const observedAt = diagnostic.observedAt ?? Date.parse(diagnostic.at);
      const parsed = parseLimits(diagnostic.subscriptionHeaders ?? {}, observedAt / 1000);
      merge(observe(parsed, observedAt));
    }
  } catch { /* Diagnostics are optional; provider snapshots remain authoritative. */ }
  return latest;
}

export function loadSharedLimits(cache: string, provider: string, now = Date.now()) {
  return activeLimits(loadSharedObservations(cache, provider, now), now);
}

function activeLimits(latest: ObservedLimits, now: number) {
  const active: Partial<Record<WindowName, Window & { observedAt: number }>> = {};
  for (const name of windowNames) {
    const window = latest[name];
    if (window && !("absent" in window) && window.resets_at > now / 1000) active[name] = window;
  }
  return active;
}

// Show the total number of working runtimes, including this one, only from two onward.
export function countSessions(directory: string, now = Date.now()) {
  let running = 0;
  for (const name of readdirSync(directory)) {
    if (!/^\d+\.json$/.test(name)) continue;
    try {
      const entry = JSON.parse(readFileSync(join(directory, name), "utf8"));
      if (entry.pid !== Number(name.slice(0, -5)) || !Number.isFinite(entry.at) || now - entry.at > 90000) continue;
      process.kill(entry.pid, 0);
      if (entry.state === "running") running++;
    } catch { /* A crashed or concurrently closing runtime is not a live session. */ }
  }
  return { running: running > 1 ? running : 0, waiting: 0 };
}

export default function (pi: ExtensionAPI) {
  const markdownParser = new Marked();
  const subheading = /^ {0,3}#{3,6}(?=[ \t]|$)/m;
  const reportColors = { "✔": "success", "✘": "error", "!": "accent", "?": "warning", "»": "mdLink" } as const;
  const reportOpener = /^ {0,3}(?:\*\*|__)?([✔✘!?»])(?=\s|$|\*\*|__)/m;
  pi.registerMarkdownTransformer((markdown, { isStreaming, messageType }) => {
    const theme = messageType === "assistant" ? sessionContext?.ui.theme : undefined;
    if (isStreaming || (!subheading.test(markdown) && !(theme && reportOpener.test(markdown)))) return markdown;
    const source = markdown.replace(/\r\n?/g, "\n");
    let cursor = 0, copied = 0, output = "";
    for (const token of markdownParser.lexer(source)) {
      const start = source.indexOf(token.raw, cursor);
      if (start === -1) return markdown;
      cursor = start + token.raw.length;
      let replacement: string;
      if (token.type === "heading" && /^ {0,3}#{3,6}(?=[ \t]|\n|$)/.test(token.raw)) {
        // Pi displays the literal prefix at level three and deeper, but not at level two.
        replacement = token.raw.replace(/^( {0,3})#{3,6}/, "$1##");
      } else if (theme && token.type === "paragraph" && token.tokens && !token.text.includes("\n")) {
        const glyph = reportOpener.exec(token.text)?.[1] as keyof typeof reportColors | undefined;
        if (!glyph) continue;
        // The whole label is bold; redundant Markdown delimiters next to ANSI escapes can render literally.
        const label = token.tokens.map(t => t.type === "strong" ? t.text : t.raw).join("");
        replacement = theme.style(label, { fg: reportColors[glyph], bold: true }) + token.raw.slice(token.text.length);
      } else continue;
      output += source.slice(copied, start) + replacement;
      copied = cursor;
    }
    return copied ? output + source.slice(copied) : markdown;
  }, { messageTypes: ["assistant", "user"] });

  const root = join(homedir(), ".pi", "agent");
  const cache = join(root, "cache", "statusline");
  let enabled = true;
  let refresh: ((snapshot?: { provider: string; windows: ObservedLimits }) => void) | undefined;
  let redraw: (() => void) | undefined;
  let busy = false;
  let waitingForUser = false;
  let subagentsLive: (() => boolean) | undefined;
  let awaitingReport = false, parentReplied = false;
  pi.events.on(subagentLivenessEvent, probe => { subagentsLive = probe as () => boolean; });
  let doneAt: number | undefined;
  let unreadWindow: string | undefined;
  let checkPane: (() => void) | undefined;
  let sessionTimer: ReturnType<typeof setInterval> | undefined, paneTimer: ReturnType<typeof setInterval> | undefined;
  let hidden = false, activeCards = false;
  pi.events.on("dotfiles:active-chat-cards", value => { activeCards = value === true; });
  const sessionsDir = join(root, "cache", "statusline", "sessions");
  const sessionFile = join(sessionsDir, `${process.pid}.json`);
  let sessionContext: ExtensionContext | undefined;
  function publishSession(live = subagentsLive?.() === true) {
    if (sessionContext?.mode !== "tui") return;
    if (live) {
      awaitingReport = true;
      doneAt = undefined;
      unreadWindow = undefined;
    }
    writeFileSync(sessionFile + ".tmp", JSON.stringify({
      pid: process.pid, at: Date.now(),
      state: waitingForUser ? "waiting" : busy || live ? "running" : "idle",
      window: unreadWindow,
    }), { mode: 0o600 });
    renameSync(sessionFile + ".tmp", sessionFile);
  }
  // Slash launches can start while the parent is idle; sample after the package handles the event.
  pi.events.on("subagent:async-started", () => queueMicrotask(() => publishSession()));
  let generatingSince: number | undefined;
  let phase: "Waiting" | "Thinking" | "Generating" | "Preparing" = "Waiting";
  let summaryPrefix: string | undefined;
  let thinkingTitle = "";
  let stream: { firstOutput?: number; firstText?: number; lastText?: number; textChunks: number; toolCall: boolean } = { textChunks: 0, toolCall: false };
  let lastResponse: {
    seconds: number; speed?: number; firstOutputSeconds?: number; firstTextSeconds?: number;
    textSeconds?: number; outputTokens: number; reasoningTokens?: number; textTokens?: number;
    textChunks: number; speedUnavailableReason?: string;
  } | undefined;
  let error = false;
  let interrupted = false;
  const activeTools = new Set<string>();
  let motion = true;
  let breathStart = 0;
  const working = () => busy || generatingSince !== undefined || activeTools.size > 0;
  let turnTiming: TurnTiming | undefined;
  const toolStarts = new Map<string, { from: number; phase: "bash" | "tools" }>();
  const decimal = (value: number) => value.toFixed(1).replace(".", ",");
  const seconds = (ms: number) => `${decimal(ms / 1000)} s`;
  const startTiming = () => { turnTiming ??= { started: performance.now(), spans: [], tokens: 0, textSeconds: 0 }; };
  pi.registerEntryRenderer<ReturnType<typeof summarizeTurn>>("turn-timing", (entry, { expanded }, theme) => {
    const timing = entry.data;
    if (!timing || timing.total < minTurnTimingMs) return;
    const toolTime = timing.bash + timing.tools + timing.parallel;
    const phases = [[timing.wait, "wait"], [timing.generation, "gen"], [toolTime, "tools"], [timing.other, "other"]] as const;
    const parts = [`${seconds(timing.total)}${timing.aborted ? " (interrupted)" : ""}`];
    for (const [ms, label] of phases) {
      const percent = timing.total > 0 ? Math.round(100 * ms / timing.total) : 0;
      if (percent > 0) parts.push(`${label} ${percent}%`);
    }
    if (timing.speed !== undefined) parts.push(`≈${decimal(timing.speed)} tok/s`);
    const lines = [parts.join(" · ")];
    if (expanded) {
      const elapsed = phases.filter(([ms]) => ms >= 50).map(([ms, label]) => `${label} ${seconds(ms)}`);
      if (elapsed.length) lines.push(elapsed.join(" · "));
      if (toolTime >= 50) {
        lines.push(`bash ${seconds(timing.bash)} · other tools ${seconds(timing.tools)}`
          + (timing.parallel >= 50 ? ` · overlap ${seconds(timing.parallel)}` : ""));
      }
    }
    const light = theme.appearance === "light";
    const fg = light ? mixColors(theme.colors.borderMuted, rgbColor(255, 249, 234), 0.20, "srgb") : rgbColor(89, 102, 106);
    const text = lines.map((line, i) => (i ? "  " : "") + theme.style(line, { fg, dim: light })).join("\n");
    return new Text(text, 2, 0);
  });
  pi.registerCommand("statusline-metrics", {
    description: "Show client-side response latency, text throughput and token accounting",
    handler: async () => {
      pi.sendMessage({
        customType: "statusline-metrics",
        content: "Latest completed model request:\n```json\n" + JSON.stringify(lastResponse ?? { observed: false }, null, 2) + "\n```\n" +
          "seconds: complete request, excluding tools. firstOutputSeconds: first visible text/thinking/tool-argument chunk. " +
          "firstTextSeconds: first visible text chunk. textSeconds: first-to-last text chunk. " +
          "speed: approximate text tokens/s; reasoning and tool-call responses are excluded. " +
          "Chunk timestamps are client observations, not server token timestamps.",
        display: true,
      }, { triggerTurn: false });
    },
  });
  let lastDiagnostic: object = { observed: false, note: "No provider response observed since reload" };
  pi.registerCommand("statusline-limits", {
    description: "Show observed subscription-window headers and shared provider limits (no credentials)",
    handler: async (_args, ctx) => {
      pi.sendMessage({
        customType: "statusline-limits",
        content: "Subscription window transport diagnostic:\n```json\n" + JSON.stringify({
          lastResponse: lastDiagnostic,
          sharedLimits: loadSharedLimits(cache, ctx.model?.provider ?? "unknown"),
        }, null, 2) + "\n```",
        display: true,
      }, { triggerTurn: false });
    },
  });
  function install(ctx: ExtensionContext) {
    if (ctx.mode !== "tui") return;
    if (!enabled) {
      ctx.ui.setEditorComponent(undefined);
      ctx.ui.setWorkingVisible(true);
      ctx.ui.setFooter(undefined);
      refresh = undefined;
      redraw = undefined;
      return;
    }
    ctx.ui.setWorkingVisible(false);
    ctx.ui.setFooter((tui, _theme, data) => {
      let width = 100, line = "", pending = false, dirty = false, disposed = false;
      let child: ReturnType<typeof spawn> | undefined;
      let warning: ReturnType<typeof compactWarning>;
      function update(snapshot?: { provider: string; windows: ObservedLimits }) {
        if (disposed) return;
        if (pending) { dirty = true; return; }
        pending = true;
        const tmp = join(root, "cache", "statusline", encodeURIComponent(ctx.model?.provider ?? "unknown"));
        mkdirSync(tmp, { recursive: true, mode: 0o700 });
        let current: { input: number; cacheRead: number; cacheWrite: number } | undefined;
        const branch = ctx.sessionManager.getBranch();
        const usage = ctx.getContextUsage();
        warning = compactWarning(usage, branch, pi.getSettings().compaction?.enabled !== false);
        for (const entry of branch) {
          if (entry.type === "message" && entry.message.role === "assistant") {
            current = entry.message.usage;
          }
        }
        const provider = ctx.model?.provider ?? "unknown";
        const limits = snapshot?.provider === provider ? activeLimits(snapshot.windows, Date.now()) : loadSharedLimits(cache, provider);
        const effort = pi.getThinkingLevel();
        const payload = {
          model: { display_name: footerModelName(ctx.model), id: ctx.model?.id },
          context_window: {
            context_window_size: usage?.contextWindow ?? ctx.model?.contextWindow,
            current_usage: current ? { input_tokens: current.input, cache_read_input_tokens: current.cacheRead, cache_creation_input_tokens: current.cacheWrite } : {},
          },
          thinking: { enabled: pi.getThinkingLevel() !== "off" },
          // The statusline renderer normalizes unstyled labels to lowercase and uses the model's neutral gray.
          effort: { level: effort === "medium" ? "MEDIUM" : effort },
          rate_limits: limits,
          sessions: countSessions(sessionsDir),
        };
        child = spawn(join(root, "bin", "solarized-statusline"), ["--segments"], {
          env: { ...process.env, TMPDIR: tmp, COLUMNS: String(Math.max(1, width)) },
          stdio: ["pipe", "pipe", "ignore"],
        });
        let output = "";
        const timeout = setTimeout(() => child?.kill(), 2000);
        child.stdout!.on("data", chunk => { output += chunk.toString(); });
        child.stdin!.on("error", () => {});
        child.stdin!.end(JSON.stringify(payload));
        child.on("error", () => {});
        child.on("close", code => {
          clearTimeout(timeout); pending = false; child = undefined;
          if (disposed) return;
          line = code === 0 ? output : "Status line unavailable: check pi-statusline installation (see tools/pi/README.md)";
          tui.requestRender();
          if (dirty) { dirty = false; update(); }
        });
      }
      refresh = update;
      const requestRender = () => tui.requestRender();
      redraw = requestRender;
      // Queue state can change without a model or tool event.
      let queued = ctx.hasPendingMessages();
      let nextFrame = 0;
      const clock = setInterval(() => {
        const nextQueued = ctx.hasPendingMessages();
        const animating = working() && (motion || hidden);
        const now = Date.now();
        if (queued !== nextQueued || (animating && (!hidden || now >= nextFrame))) {
          if (hidden) {
            nextFrame = now + 1000;
            pi.events.emit("dotfiles:animation-tick", undefined);
          }
          requestRender();
        }
        queued = nextQueued;
      }, 100);
      let disposeEditor: () => void;
      ctx.ui.setEditorComponent((editorTui, editorTheme, keybindings) => {
        const viewport = editorTui as typeof editorTui & {
          layoutRoot?: { children: [unknown, { entries: StackEntry[] }] };
          getFocusedComponent(): { mode?: string; leave?(): void } | null;
        };
        const document = editorTui.children[0];
        const mouse = document.handleMouse;
        let tap: ReturnType<typeof setTimeout> | undefined;
        let restoreHeight: (() => void) | undefined;
        class StatusEditor extends CustomEditor {
          private hiddenAbove = 0;
          private hiddenBelow = 0;
          private bottomBorder = "";
          private folded?: "input" | "vim";

          fold() {
            if (this.focused && !this.getText() && !this.isShowingAutocomplete()) this.folded = "input";
          }

          handleInput(data: string) {
            clearTimeout(tap);
            const escape = matchesKey(data, "escape") && !this.isShowingAutocomplete() && !this.getText();
            const result = super.handleInput(data);
            if (escape && !this.focused) this.folded = "vim";
            else if (escape && !keybindings.matches(data, "app.interrupt")) this.fold();
            return result;
          }

          private syncHeight() {
            if (this.folded && (this.getText() || this.isShowingAutocomplete() || (this.folded === "vim" && this.focused))) {
              this.folded = undefined;
            }
            if (!this.folded) {
              restoreHeight?.();
              restoreHeight = undefined;
            } else if (!restoreHeight && viewport.layoutRoot) {
              const dock = viewport.layoutRoot.children[1];
              const slot = dock.entries.find(({ component }) =>
                "children" in component && Array.isArray(component.children) && component.children.includes(this));
              if (slot) {
                const height = slot.minSize;
                slot.minSize = 1;
                restoreHeight = () => { slot.minSize = height; };
              }
            }
          }

          private renderStatus(columns: number, modes: string[], border: (text: string) => string): string {
            if (columns <= 2) return border("─".repeat(columns));
            const theme = ctx.ui.theme;
            const light = theme.appearance === "light";
            const secondary = light ? "thinkingText" : "dim";
            const stateLabel = working() ? "" : theme.style(interrupted ? "■ Interrupted" : "· Ready", {
              fg: interrupted ? "warning" : light ? lightReady : "success", dim: !light,
            });
            const badges = [error ? theme.style("error", { fg: "error", dim: !light }) : "", ctx.hasPendingMessages() ? theme.style("queued", { fg: "warning", dim: !light }) : "", this.hiddenAbove ? `↑ ${this.hiddenAbove} more` : ""].filter(Boolean);
            const statuses = data.getExtensionStatuses();
            const otherStatuses = [...statuses].filter(([key]) => key !== "work-mode").map(([, value]) => value);
            const vim = !this.focused && editorTui.mode === "fullscreen" && viewport.getFocusedComponent()?.mode;
            const gapMin = vim === "NORMAL" || vim === "VISUAL" ? visibleWidth(`─ ${vim} ─`) : 1;
            const stateOnly = truncateToWidth(stateLabel, Math.max(0, columns - gapMin - 2), "");
            const title = generatingSince !== undefined && phase === "Thinking" && !activeTools.size ? thinkingTitle : "";
            const minTitle = Math.min(4, visibleWidth(title));
            const reserve = title ? minTitle + 2 : stateOnly ? visibleWidth(stateOnly) + 2 : 0;
            const separator = theme.fg("dim", " · ");
            let left = [...modes, ...badges, ...otherStatuses].join(separator);
            while (modes.length && visibleWidth(left) + 2 + gapMin + reserve > columns) {
              modes.shift();
              left = [...modes, ...badges, ...otherStatuses].join(separator);
            }
            const room = columns - gapMin - 2 - (left ? visibleWidth(left) + 2 : 0);
            const caption = title && room >= minTitle ? truncateToWidth(title, room, "…") : "";
            const right = caption ? theme.fg(secondary, caption) : stateOnly;
            const suffix = right ? ` ${right} ` : "";
            const gap = columns - visibleWidth(suffix);
            const label = truncateToWidth(left, Math.max(0, gap - gapMin - 2), "");
            const prefix = visibleWidth(label) ? ` ${label} ` : "";
            return prefix + border("─".repeat(gap - visibleWidth(prefix))) + suffix;
          }
          protected renderTopBorder(columns: number, hiddenLineCount: number): string {
            this.hiddenAbove = hiddenLineCount;
            return "─".repeat(columns);
          }

          protected renderBottomBorder(columns: number, hiddenLineCount: number): string {
            this.hiddenBelow = hiddenLineCount;
            this.bottomBorder = stripVTControlCharacters(super.renderBottomBorder(columns, hiddenLineCount));
            return this.bottomBorder;
          }

          render(columns: number): string[] {
            this.syncHeight();
            const margin = frameInset(columns);
            const inset = " ".repeat(margin);
            const innerWidth = columns - 2 * margin;
            const lines = this.folded ? [] : super.render(innerWidth);
            if (this.folded) this.hiddenAbove = 0;
            const bottom = lines.indexOf(this.bottomBorder, 1);
            const theme = ctx.ui.theme;
            const labels = (data.getExtensionStatuses().get("work-mode") ?? "").split(" · ").filter(Boolean);
            const mode = labels[0];
            const light = theme.appearance === "light";
            const blue = light ? rgbColor(43, 108, 150) : rgbColor(111, 172, 207);
            const modeColor = mode === "EXPLORE" ? blue : mode === "FOREMAN" ? theme.colors.accent : undefined;
            const modes = labels.map(label => label === mode && modeColor
              ? theme.style(label, { fg: modeColor })
              : theme.fg(/^A\d+$/.test(label) ? "accent" : "thinkingText", label));
            const edge = light ? lightEdge : darkEdge;
            const intensity = motion ? (1 - Math.cos(2 * Math.PI * (performance.now() - breathStart) / breathPeriod)) / 2 : 0.45;
            const borderColor = working() ? mixColors(edge.resting, edge.live, intensity, "srgb")
              : modeColor ? mixColors(theme.colors.borderMuted, modeColor, 0.5, "srgb") : undefined;
            const border = (text: string) => borderColor ? theme.style(text, { fg: borderColor }) : theme.fg("borderMuted", text);
            const status = this.renderStatus(innerWidth, modes, border);
            let notice = "";
            if (warning) {
              const palette = light ? lightNotice : darkNotice;
              const fg = warning.risk ? palette.risk : palette.warn;
              const separator = theme.style(" · ", { fg: edge.resting });
              const reserve = theme.style(warning.left, { fg });
              const estimate = theme.style(warning.estimate, { fg });
              const bars = theme.style(warning.bars, { fg: mixColors(palette.paper, fg, 0.72, "srgb") });
              const pace = theme.style(warning.pace, { fg: palette.pace });
              const full = reserve + separator + estimate + (warning.pace ? separator + bars + " " + pace : "");
              const short = reserve + " " + estimate + (warning.pace ? " " + pace : "");
              const scroll = !this.folded && this.hiddenBelow ? border(` ↓ ${this.hiddenBelow} more`) : "";
              const available = innerWidth - visibleWidth(scroll);
              const label = [full, short, reserve + " " + estimate, reserve].find(label => visibleWidth(label) <= available);
              if (label) notice = label + scroll;
            }
            if (this.folded) {
              const row = margin ? ` ${border("──")}${status}${border("──")} ` : status;
              return notice ? [row, inset + notice] : [row];
            }
            return lines.map((line, i) => {
              if (i === 0) return margin ? ` ${border("╭─")}${status}${border("─╮")} ` : status;
              if (i === bottom && margin && notice) {
                return ` ${border("╰")} ${notice} ${border("─".repeat(innerWidth - visibleWidth(notice)) + "╯")} `;
              }
              if (i === bottom) return margin ? ` ${border(`╰─${line}─╯`)} ` : border(line);
              if (!margin) return line;
              return i < bottom ? ` ${border("│")} ${line} ${border("│")} ` : inset + line + inset;
            });
          }

          handleMouse(event: TuiMouseEvent) {
            if (event.type === "click" && event.button === "left") {
              clearTimeout(tap);
              if (this.folded) {
                if (this.folded === "vim") viewport.getFocusedComponent()?.leave?.();
                this.folded = undefined;
                return { handled: true, focus: true };
              }
              if (event.y === 0) this.fold();
            }
            const margin = frameInset(event.width);
            return super.handleMouse({ ...event, x: event.x - margin, width: event.width - 2 * margin });
          }
        }
        const editor = new StatusEditor(editorTui, editorTheme, keybindings);
        const onMouse = (event: TuiMouseEvent) => {
          const result = mouse?.call(document, event);
          if (event.type === "press" || event.type === "drag" || event.type === "wheel") clearTimeout(tap);
          if (!result && event.type === "click" && event.button === "left" && event.clickCount === 1 && editor.focused && !editor.getText()) {
            tap = setTimeout(() => { editor.fold(); requestRender(); }, 500);
          }
          return result;
        };
        document.handleMouse = onMouse;
        disposeEditor = () => {
          clearTimeout(tap);
          if (document.handleMouse === onMouse) document.handleMouse = mouse;
          restoreHeight?.();
        };
        return editor;
      });
      update();
      let layout: { line: string; name: string; columns: number; lightColor?: string; rows: string[] } | undefined;
      let fleetLabel: string | undefined;
      const unsubscribeFleet = pi.events.on(fleetFooterEvent, data => {
        const update = data as FleetFooterUpdate;
        update.shown = true;
        if (fleetLabel === update.label) return;
        fleetLabel = update.label;
        layout = undefined;
        tui.requestRender();
      });
      return {
        invalidate() { layout = undefined; },
        render(columns: number) {
          const margin = frameInset(columns);
          const inset = " ".repeat(margin);
          const innerWidth = Math.max(1, columns - margin * 2);
          if (width !== innerWidth) { width = innerWidth; update(); }
          const theme = ctx.ui.theme;
          // On light backgrounds the ribbon's ANSI gray plus faint loses too much contrast.
          const lightColor = theme.appearance === "light" ? theme.getFgAnsi("thinkingText") : undefined;
          const hasSegments = line.startsWith("[");
          const name = hasSegments ? captionText((ctx.sessionManager.getSessionName() ?? "").replace(/\s+/gu, " ")) : "";
          if (layout && layout.line === line && layout.name === name && layout.columns === columns && layout.lightColor === lightColor) return layout.rows;
          const withFleet = (left: string) => {
            if (!fleetLabel) return left;
            const label = `${ribbonGray}${fleetLabel}\x1b[0m`;
            const room = innerWidth - visibleWidth(label) - visibleWidth(ribbonSeparator);
            return left && room > 0 ? truncateToWidth(left, room) + ribbonSeparator + label : label;
          };
          let rows: string[];
          if (hasSegments) {
            const [left, activity, limits] = JSON.parse(line);
            rows = ribbonRows([withFleet(left), activity, limits], name, innerWidth);
          } else {
            rows = line.split("\n");
            const row = rows[0];
            // For unsegmented output, use the widest gap to split the renderer's two groups.
            const gap = rows.length === 1
              ? [...row.matchAll(/ {2,}/g)].reduce<RegExpMatchArray | undefined>((longest, match) =>
                !longest || match[0].length > longest[0].length ? match : longest, undefined) : undefined;
            if (gap?.index !== undefined) {
              const left = withFleet(row.slice(0, gap.index));
              const right = row.slice(gap.index + gap[0].length);
              const size = innerWidth - visibleWidth(left) - visibleWidth(right);
              if (size > 0) rows[0] = left + " ".repeat(size) + right;
              else if (fleetLabel) rows = right ? [left, right] : [left];
            } else rows[0] = withFleet(row);
          }
          const rendered = rows.flatMap(row => wrapTextWithAnsi(lightColor !== undefined
            ? row.replaceAll(ribbonGray, lightColor).replaceAll("\x1b[2;", "\x1b[") : row, innerWidth))
            .map(row => inset + truncateToWidth(row, innerWidth, "", true) + inset);
          layout = { line, name, columns, lightColor, rows: rendered };
          return rendered;
        },
        dispose() {
          disposed = true;
          disposeEditor();
          unsubscribeFleet();
          clearInterval(clock);
          child?.kill();
          if (refresh === update) refresh = undefined;
          if (redraw === requestRender) redraw = undefined;
        },
      };
    });
  }
  pi.on("session_start", async (_event, ctx) => {
    busy = false;
    generatingSince = undefined;
    phase = "Waiting";
    stream = { textChunks: 0, toolCall: false };
    lastResponse = undefined;
    turnTiming = undefined;
    toolStarts.clear();
    error = false;
    interrupted = false;
    activeTools.clear();
    waitingForUser = false;
    sessionContext = ctx;
    const pane = process.env.TMUX && process.env.TMUX_PANE;
    if (ctx.mode === "tui" && pane && /^%\d+$/.test(pane)) {
      let checking = false;
      // Card visibility survives footer replacement, including switching to the stock footer.
      checkPane = () => {
        if (checking || (!doneAt && !busy && generatingSince === undefined && !activeCards && !hidden)) return;
        checking = true;
        const checkedDone = doneAt;
        execFile("tmux", ["display-message", "-p", "-t", pane, "#{window_id} #{window_index}",
          ";", "list-clients", "-F", "#{window_id} #{window_zoomed_flag} #{pane_id} #{client_flags} #{pane_in_mode}"],
        { timeout: 800 }, (error, stdout) => {
          checking = false;
          if (sessionContext !== ctx) return;
          const [target, ...rows] = stdout.trimEnd().split("\n");
          const window = /^(@\d+) (\d+)$/.exec(target);
          const clients = rows.map(row => /^(@\d+) ([01]) (%\d+) (\S+) ([01])$/.exec(row));
          if (!error && window && checkedDone && doneAt === checkedDone) {
            const seen = clients.some(client => client && client[3] === pane &&
              client[4].split(",").includes("focused") && client[5] === "0");
            if (seen) doneAt = undefined;
            const nextWindow = seen ? undefined : window[2];
            if (unreadWindow !== nextWindow) {
              unreadWindow = nextWindow;
              publishSession();
            }
          }
          const nextHidden = !error && window !== null && clients.every(client => client &&
            (client[1] !== window[1] || (client[2] === "1" && client[3] !== pane)));
          if (hidden === nextHidden) return;
          hidden = nextHidden;
          pi.events.emit("dotfiles:pane-hidden", hidden);
          if (!hidden) redraw?.();
        });
      };
      paneTimer = setInterval(checkPane, 2000);
      paneTimer.unref();
    }
    if (ctx.mode === "tui") {
      ctx.ui.setHiddenThinkingLabel("");
      mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
      publishSession();
      sessionTimer = setInterval(() => { publishSession(); refresh?.(); }, 15000);
      sessionTimer.unref();
    }
    install(ctx);
  });
  pi.on("before_agent_start", startTiming);
  pi.on("agent_start", () => {
    startTiming();
    busy = true;
    breathStart = performance.now();
    parentReplied = false;
    publishSession();
    error = false;
    interrupted = false;
    redraw?.();
  });
  pi.on("before_provider_request", () => {
    if (!busy || activeTools.size) return;
    generatingSince = performance.now();
    phase = "Waiting";
    thinkingTitle = "";
    summaryPrefix = undefined;
    redraw?.();
  });
  pi.on("provider_stream_event", ({ data }) => {
    if (!data || typeof data !== "object" || !("type" in data)) return;
    if (data.type === "response.reasoning_summary_part.added") {
      thinkingTitle = "";
      summaryPrefix = "";
    } else if (data.type === "response.reasoning_summary_text.delta" && summaryPrefix !== undefined && "delta" in data && typeof data.delta === "string") {
      // Only the summary's opening heading belongs in the status, never its body or raw reasoning.
      summaryPrefix += data.delta.slice(0, 256 - summaryPrefix.length);
      const heading = /^\s*\*\*([^*\r\n]+)\*\*/.exec(summaryPrefix);
      if (heading) thinkingTitle = captionText(heading[1]);
      if (heading || summaryPrefix.length === 256 || /\S[^\n]*\n/.test(summaryPrefix)) summaryPrefix = undefined;
    }
  });
  pi.on("message_start", event => {
    if (event.message.role === "custom" && event.message.customType === "subagent-notify") {
      awaitingReport = true;
      parentReplied = false;
    }
    if (event.message.role !== "assistant") return;
    // Provider timestamps include server wait before the stream's start event.
    const beforeStart = Math.max(0, Date.now() - event.message.timestamp);
    generatingSince = performance.now() - beforeStart;
    phase = "Waiting";
    stream = { textChunks: 0, toolCall: false };
    redraw?.();
  });
  pi.on("message_update", event => {
    if (generatingSince === undefined) return;
    const update = event.assistantMessageEvent;
    const now = performance.now();
    if ((update.type === "text_delta" || update.type === "thinking_delta" || update.type === "toolcall_delta") && update.delta.length > 0) {
      stream.firstOutput ??= now;
      if (update.type === "text_delta") {
        stream.firstText ??= now;
        stream.lastText = now;
        stream.textChunks++;
        phase = "Generating";
      } else if (update.type === "thinking_delta") phase = "Thinking";
      else { stream.toolCall = true; phase = "Preparing"; }
    } else if (update.type === "thinking_start") phase = "Thinking";
    else if (update.type === "thinking_end") phase = "Waiting";
    else if (update.type === "text_start") phase = "Generating";
    else if (update.type === "toolcall_start") { stream.toolCall = true; phase = "Preparing"; }
    redraw?.();
  });
  pi.on("tool_execution_start", event => {
    if (turnTiming && !event.parentToolCallId) {
      toolStarts.set(event.toolCallId, { from: performance.now(), phase: event.toolName === "bash" ? "bash" : "tools" });
    }
    activeTools.add(event.toolCallId);
    redraw?.();
  });
  pi.on("tool_execution_end", event => {
    const started = toolStarts.get(event.toolCallId);
    if (started) turnTiming?.spans.push({ ...started, to: performance.now() });
    toolStarts.delete(event.toolCallId);
    activeTools.delete(event.toolCallId);
    redraw?.();
  });
  pi.on("agent_settled", (event, ctx) => {
    const ended = performance.now();
    if (ctx.mode === "tui" && turnTiming && ended > turnTiming.started) {
      for (const started of toolStarts.values()) turnTiming.spans.push({ ...started, to: ended });
      pi.appendEntry("turn-timing", summarizeTurn(turnTiming, ended, event.aborted));
    }
    turnTiming = undefined;
    toolStarts.clear();
    busy = false;
    generatingSince = undefined;
    interrupted = event.aborted;
    thinkingTitle = "";
    summaryPrefix = undefined;
    activeTools.clear();
    const live = subagentsLive?.() === true;
    if (!live && !event.aborted && (!awaitingReport || parentReplied)) {
      if (checkPane) doneAt = Date.now();
      awaitingReport = false;
    }
    publishSession(live);
    // Fullscreen Pi consumes terminal focus sequences before extension input listeners.
    checkPane?.();
    redraw?.();
  });
  function publishLimits(provider: string, model: string | undefined, next: ParsedLimits, diagnostic: object) {
    const observedAt = Date.now();
    const directory = join(cache, encodeURIComponent(provider));
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const snapshot = loadSharedObservations(cache, provider, observedAt, observe(next, observedAt));
    if (Object.keys(snapshot).length) {
      // Each process owns one atomic snapshot, so parallel writers cannot overwrite each other.
      const path = join(directory, `limits-${process.pid}.json`);
      writeFileSync(path + ".tmp", JSON.stringify(snapshot), { mode: 0o600 });
      renameSync(path + ".tmp", path);
    }
    lastDiagnostic = { observed: true, at: new Date().toISOString(), observedAt, provider, model, ...diagnostic, parsed: next };
    const diagnosticPath = join(cache, "transport-diagnostic.json");
    const diagnosticTemp = diagnosticPath + `.${process.pid}.tmp`;
    writeFileSync(diagnosticTemp, JSON.stringify(lastDiagnostic, null, 2), { mode: 0o600 });
    renameSync(diagnosticTemp, diagnosticPath);
    refresh?.({ provider, windows: snapshot });
  }
  pi.on("after_provider_response", (event, ctx) => {
    const safeHeaders = Object.fromEntries(Object.entries(event.headers).filter(([name]) =>
      /^x-codex-(primary|secondary)-(used-percent|window-minutes|reset-at|reset-after-seconds)$/i.test(name) ||
      /^anthropic-ratelimit-unified-(5h|7d)-(utilization|reset)$/i.test(name)));
    publishLimits(ctx.model?.provider ?? "unknown", ctx.model?.id, parseLimits(safeHeaders), {
      status: event.status, subscriptionHeaders: safeHeaders,
    });
  });
  pi.on("provider_stream_event", event => {
    if (event.api !== "openai-codex-responses") return;
    const limits = parseCodexStreamLimits(event.data);
    if (Object.keys(limits).length) publishLimits(event.provider, event.model, limits, { source: "codex.rate_limits" });
  });
  pi.on("message_end", event => {
    if (event.message.role === "assistant") {
      const message = event.message;
      const started = generatingSince;
      const ended = performance.now();
      const elapsed = message.durationMs ?? (started === undefined ? undefined : ended - started);
      if (turnTiming && started !== undefined) {
        const split = Math.min(ended, Math.max(started, stream.firstOutput ?? ended));
        turnTiming.spans.push({ phase: "wait", from: started, to: split }, { phase: "generation", from: split, to: ended });
      }
      generatingSince = undefined;
      const failed = message.stopReason === "error" || message.stopReason === "aborted";
      parentReplied = message.stopReason === "stop" && message.content.some(part => part.type === "text" && part.text.trim() !== "");
      if (message.stopReason === "error") error = true;
      if (elapsed !== undefined && elapsed > 0) {
        const reasoning = message.usage.reasoning;
        const hasTools = stream.toolCall || message.content.some(block => block.type === "toolCall");
        const textTokens = reasoning === undefined || hasTools ? undefined : message.usage.output - reasoning;
        const textSeconds = stream.firstText !== undefined && stream.lastText !== undefined ? (stream.lastText - stream.firstText) / 1000 : undefined;
        const unavailable = failed ? "Response failed or was aborted" : hasTools ? "Output includes tool-call tokens" : reasoning === undefined ? "Provider did not separate reasoning tokens" : !textTokens ? "No text tokens" : stream.textChunks < 2 || !textSeconds ? "Text arrived in fewer than two timed chunks" : undefined;
        if (turnTiming && unavailable === undefined && textTokens !== undefined && textSeconds !== undefined) {
          turnTiming.tokens += textTokens;
          turnTiming.textSeconds += textSeconds;
        }
        lastResponse = {
          seconds: elapsed / 1000,
          firstOutputSeconds: started !== undefined && stream.firstOutput !== undefined ? (stream.firstOutput - started) / 1000 : undefined,
          firstTextSeconds: started !== undefined && stream.firstText !== undefined ? (stream.firstText - started) / 1000 : undefined,
          textSeconds, textChunks: stream.textChunks, outputTokens: message.usage.output,
          reasoningTokens: reasoning, textTokens,
          speed: unavailable === undefined && textTokens !== undefined && textSeconds !== undefined ? textTokens / textSeconds : undefined,
          speedUnavailableReason: unavailable,
        };
      } else lastResponse = undefined;
    }
    redraw?.();
  });
  pi.on("turn_end", () => refresh?.());
  pi.on("ui_prompt_start", () => { waitingForUser = true; publishSession(); });
  pi.on("ui_prompt_end", () => { waitingForUser = false; publishSession(); });
  pi.on("session_shutdown", () => {
    clearInterval(sessionTimer);
    clearInterval(paneTimer);
    hidden = activeCards = awaitingReport = parentReplied = false;
    subagentsLive = undefined;
    doneAt = undefined;
    unreadWindow = undefined;
    checkPane = undefined;
    if (sessionContext?.mode === "tui") rmSync(sessionFile, { force: true });
    sessionContext = undefined;
  });
  pi.on("session_compact", () => refresh?.());
  pi.on("session_tree", () => refresh?.());
  pi.on("model_select", () => { refresh?.(); redraw?.(); });
  pi.on("thinking_level_select", () => { refresh?.(); redraw?.(); });
  pi.registerCommand("statusline-motion", {
    description: "Toggle the editor border between breathing and steady while working",
    handler: async (_args, ctx) => {
      motion = !motion;
      redraw?.();
      ctx.ui.notify(motion ? "Border motion on" : "Border motion off");
    },
  });
  pi.registerCommand("statusline", {
    description: "Toggle the original dotfiles status line adapted for Pi",
    handler: async (_args, ctx) => { enabled = !enabled; install(ctx); },
  });
}
