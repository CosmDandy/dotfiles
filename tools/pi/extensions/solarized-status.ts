import { CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Marked, mixColors, rgbColor, Text, truncateToWidth, visibleWidth, wrapTextWithAnsi, type StackEntry, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { execFile, spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { fleetFooterEvent, type FleetFooterUpdate } from "../subagents/fleet-footer.ts";

const agentColors: Record<string, ReturnType<typeof rgbColor>[]> = {
  A10: [rgbColor(137, 111, 112), rgbColor(146, 122, 118)],
  A25: [rgbColor(154, 112, 112), rgbColor(154, 109, 105)],
  A50: [rgbColor(173, 112, 112), rgbColor(163, 97, 91)],
  A100: [rgbColor(191, 112, 107), rgbColor(172, 84, 78)],
  A250: [rgbColor(207, 112, 102), rgbColor(181, 71, 65)],
};
const breathPeriod = 5800;
const waveFade = 300;
const settleDuration = 480;
const ease = (phase: number) => (1 - Math.cos(Math.PI * Math.min(1, phase))) / 2;
const switchDuration = 350;
const fadeDuration = 180;
const effortTones = {
  off: "thinkingText", minimal: "thinkingText", low: "thinkingMedium", medium: "thinkingText",
  high: "warning", xhigh: "accent", max: "error",
} as const;
const darkPaper = rgbColor(0, 43, 54), lightPaper = rgbColor(253, 246, 227);

function illuminate(text: string, age: number, wave: number, settle: number, paint: (run: string, strength: number) => string) {
  const center = 0.5 - 0.45 * Math.cos(Math.PI * age / 3600);
  const radius = 0.55 * (1 - ease(settle));
  const focus = Math.sin(Math.PI * settle);
  const level = (i: number) => {
    const x = (i + 0.5) / text.length;
    const moving = wave * (1 - ease(Math.abs(x - center) / 0.23));
    const closing = radius ? focus * (1 - ease(Math.abs(x - 0.5) / radius)) : 0;
    return Math.round(8 * Math.max(moving, closing));
  };
  let row = "", start = 0, current = level(0);
  for (let i = 1; i <= text.length; i++) {
    const next = i === text.length ? -1 : level(i);
    if (current === next) continue;
    row += paint(text.slice(start, i), current * 0.014);
    current = next;
    start = i;
  }
  return row;
}

function switchStrength(ms: number) {
  if (ms < 40) return -0.48;
  if (ms < 90) return 0.6;
  if (ms < 130) return -0.3;
  if (ms < 180) return 0.35;
  return 0.35 * Math.max(0, (switchDuration - ms) / (switchDuration - 180)) ** 2;
}

function switchColor(base: Parameters<typeof mixColors>[0], strength: number, light: boolean) {
  const background = light ? lightPaper : darkPaper;
  const highlight = light ? darkPaper : lightPaper;
  return mixColors(base, strength < 0 ? background : highlight, Math.abs(strength), "srgb");
}

const darkNotice = { warn: rgbColor(161, 137, 83), risk: rgbColor(255, 133, 119) };
const lightNotice = { warn: rgbColor(153, 127, 69), risk: rgbColor(182, 47, 34) };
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

function compactWarning(usage: ReturnType<ExtensionContext["getContextUsage"]>, enabled: boolean) {
  if (!enabled || usage?.tokens == null || usage.contextWindow <= 0) return;
  const threshold = Math.ceil(usage.contextWindow * 65 / 100);
  const left = Math.max(0, threshold - usage.tokens);
  if (left > threshold / 5) return;
  return { left: left < 1000 ? String(left) : Number((left / 1000).toFixed(1)) + "k", risk: left <= threshold / 20 };
}

function footerModelName(model: ExtensionContext["model"]): string {
  if (model?.api === "openai-codex-responses") {
    const match = /^gpt-(\d+(?:\.\d+)?)-([a-z]+)$/.exec(model.id);
    if (match) return `${match[1]} ${match[2][0].toUpperCase()}${match[2].slice(1)}`;
  }
  return model?.name ?? model?.id ?? "No model";
}

function ribbonRows(left: string, right: string, columns: number): string[] {
  if (!right) return [left];
  const gap = columns - visibleWidth(left) - visibleWidth(right);
  return gap >= 2 ? [left + " ".repeat(gap) + right] : [left, right];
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
  let compacting = false;
  let redraw: (() => void) | undefined;
  let busy = false;
  let paneTimer: ReturnType<typeof setInterval> | undefined;
  let refreshTimer: ReturnType<typeof setInterval> | undefined;
  let hidden = false, activeCards = false;
  pi.events.on("dotfiles:active-chat-cards", value => { activeCards = value === true; });
  let sessionContext: ExtensionContext | undefined;
  let generatingSince: number | undefined;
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
  let stopFeedback: (() => void) | undefined;
  let selectEffort: (() => void) | undefined;
  let breathStart = 0;
  let wait: { start: number; end?: number } | undefined;
  let settledAt: number | undefined;
  let animateFeedback: (() => void) | undefined;
  let disposeFooter: (() => void) | undefined;
  function waitForOutput(now: number) {
    if (!wait || wait.end !== undefined) wait = { start: now };
  }
  function endWait(now: number) {
    if (wait) wait.end ??= now;
  }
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
      const columns = tui.terminal.columns;
      let width = Math.max(1, columns - 2 * frameInset(columns));
      let line = "", pending = false, dirty = false, disposed = false;
      let child: ReturnType<typeof spawn> | undefined;
      let pendingWarning: ReturnType<typeof compactWarning>;
      let selected = pi.getThinkingLevel();
      let awaitingEffort = false;
      let effortStart: number | undefined;
      let agentSwitch: { start: number; fading?: string } | undefined;
      let frames: ReturnType<typeof setInterval> | undefined;
      function stop() {
        clearInterval(frames);
        frames = undefined;
        settledAt = undefined;
        agentSwitch = undefined;
        effortStart = undefined;
        awaitingEffort = false;
      }
      stopFeedback = stop;
      animateFeedback = animate;
      function animate() {
        if (!frames) frames = setInterval(() => {
          const now = performance.now();
          if (effortStart !== undefined && now - effortStart >= switchDuration) effortStart = undefined;
          if (agentSwitch && now - agentSwitch.start >= (agentSwitch.fading ? fadeDuration : switchDuration)) agentSwitch = undefined;
          if (settledAt !== undefined && now - settledAt >= settleDuration) settledAt = undefined;
          if (!agentSwitch && effortStart === undefined && settledAt === undefined) {
            clearInterval(frames);
            frames = undefined;
          }
          tui.requestRender();
        }, 16);
      }
      selectEffort = () => {
        const level = pi.getThinkingLevel();
        if (selected === level) return;
        selected = level;
        effortStart = undefined;
        awaitingEffort = motion && !hidden;
      };
      const unsubscribeLimit = pi.events.on("dotfiles:agent-limit-changed", data => {
        if (!motion || hidden) return;
        const { previous, limit } = data as { previous: number; limit: number };
        agentSwitch = { start: performance.now(), fading: limit ? undefined : `A${previous}` };
        animate();
        tui.requestRender();
      });
      function update(snapshot?: { provider: string; windows: ObservedLimits }) {
        if (disposed) return;
        if (pending) { dirty = true; return; }
        pending = true;
        const tmp = join(root, "cache", "statusline", encodeURIComponent(ctx.model?.provider ?? "unknown"));
        mkdirSync(tmp, { recursive: true, mode: 0o700 });
        let current: { input: number; cacheRead: number; cacheWrite: number } | undefined;
        const branch = ctx.sessionManager.getBranch();
        const usage = ctx.getContextUsage();
        pendingWarning = compactWarning(usage, pi.getSettings().compaction?.enabled !== false);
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
          thinking: { enabled: effort !== "off" },
          // The statusline renderer normalizes unstyled labels to lowercase and uses the model's neutral gray.
          effort: { level: effort === "medium" ? "MEDIUM" : effort },
          rate_limits: limits,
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
          if (effort === pi.getThinkingLevel()) {
            line = code === 0 ? output : "Status line unavailable: check pi-statusline installation (see tools/pi/README.md)";
            if (awaitingEffort && selected === effort) {
              awaitingEffort = false;
              if (code === 0) {
                effortStart = performance.now();
                animate();
              }
            }
          }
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
        let restoreHeight: (() => void) | undefined;
        class StatusEditor extends CustomEditor {
          private hiddenAbove = 0;
          private hiddenBelow = 0;
          private bottomBorder = "";
          private get folded() {
            return !this.getText() && !this.isShowingAutocomplete();
          }

          private syncHeight() {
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

          private renderStatus(columns: number, modes: string[], border: (text: string) => string, divider: (text: string) => string): string {
            if (columns <= 2) return border("─".repeat(columns));
            const theme = ctx.ui.theme;
            const light = theme.appearance === "light";
            const badges = [error ? theme.style("error", { fg: "error", dim: !light }) : "", ctx.hasPendingMessages() ? theme.style("queued", { fg: "warning", dim: !light }) : "", this.hiddenAbove ? theme.fg("thinkingText", `↑ ${this.hiddenAbove} more`) : ""].filter(Boolean);
            const statuses = data.getExtensionStatuses();
            const otherStatuses = [...statuses].filter(([key]) => key !== "work-mode").map(([, value]) => value);
            const vim = !this.focused && editorTui.mode === "fullscreen" && viewport.getFocusedComponent()?.mode;
            const gapMin = vim === "NORMAL" || vim === "VISUAL" ? visibleWidth(`─ ${vim} ─`) : 1;
            const title = captionText((ctx.sessionManager.getSessionName() ?? "").replace(/\s+/gu, " "));
            const separator = theme.fg("dim", " · ");
            if (interrupted && !working()) badges.unshift(theme.style("■ Interrupted", { fg: "warning", dim: !light }));
            const available = columns - gapMin - 2;
            const labels = () => [...modes, ...badges, ...otherStatuses].join(separator);
            while (modes.length && visibleWidth(labels()) > available) modes.shift();
            const left = labels();
            const room = available - (left ? visibleWidth(left) + 2 : 0);
            const right = title && room >= Math.min(4, visibleWidth(title)) ? border(stripVTControlCharacters(truncateToWidth(title, room, "…"))) : "";
            const suffix = right ? ` ${right} ` : "";
            const gap = columns - visibleWidth(suffix);
            const label = truncateToWidth(left, Math.max(0, gap - gapMin - 2), "");
            const prefix = visibleWidth(label) ? ` ${label} ` : "";
            return prefix + divider("─".repeat(gap - visibleWidth(prefix))) + suffix;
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
            const now = performance.now();
            const elapsed = agentSwitch ? now - agentSwitch.start : switchDuration;
            const fading = elapsed < fadeDuration ? agentSwitch?.fading : undefined;
            const limit = data.getExtensionStatuses().get("work-mode") ?? fading;
            const light = theme.appearance === "light";
            const modes: string[] = [];
            if (limit) {
              const base = agentColors[limit][light ? 1 : 0];
              const strength = !agentSwitch ? 0 : fading ? -elapsed / fadeDuration : switchStrength(elapsed);
              modes.push(theme.style(limit, { fg: strength ? switchColor(base, strength, light) : base }));
            }
            const edge = light ? lightEdge : darkEdge;
            const settle = settledAt === undefined ? 1 : (now - settledAt) / settleDuration;
            const active = working() || settle < 1;
            const intensity = active && motion ? (1 - Math.cos(2 * Math.PI * ((settledAt ?? now) - breathStart) / breathPeriod)) / 2 : 0.45;
            const base = active ? mixColors(edge.resting, edge.live, intensity, "srgb") : theme.colors.borderMuted;
            const returning = settle > 0 && settle < 1;
            const color = returning ? mixColors(base, theme.colors.borderMuted, ease(settle * 1.6), "srgb") : base;
            const border = (text: string) => active ? theme.style(text, { fg: color }) : theme.fg("borderMuted", text);
            const age = wait ? now - wait.start : 0;
            const fade = wait?.end === undefined ? 0 : now - wait.end;
            const wave = active && motion && !hidden && age > 0 && fade < waveFade && !activeTools.size
              ? ease((age - fade) / waveFade) * (1 - ease(fade / waveFade)) : 0;
            const divider = (text: string) => {
              if ((!wave && !returning) || text.length < 4) return border(text);
              return illuminate(text, age, wave, settle, (run, strength) =>
                strength ? theme.style(run, { fg: switchColor(color, strength, light) }) : border(run));
            };
            const status = this.renderStatus(innerWidth, modes, border, divider);
            if (this.folded) return [margin ? ` ${border("──")}${status}${border("──")} ` : status];
            return lines.map((line, i) => {
              if (i === 0) return margin ? ` ${border("╭─")}${status}${border("─╮")} ` : status;
              if (i === bottom) {
                const row = margin ? `╰─${line}─╯` : line;
                const counter = `↓ ${this.hiddenBelow} more`;
                const painted = this.hiddenBelow ? row.split(counter).map(border).join(theme.fg("thinkingText", counter)) : border(row);
                return margin ? " " + painted + " " : painted;
              }
              if (!margin) return line;
              return i < bottom ? ` ${border("│")} ${line} ${border("│")} ` : inset + line + inset;
            });
          }

          handleMouse(event: TuiMouseEvent) {
            if (this.folded && event.type === "click" && event.button === "left") {
              if (!this.focused && editorTui.mode === "fullscreen") viewport.getFocusedComponent()?.leave?.();
              return { handled: true, focus: true };
            }
            const margin = frameInset(event.width);
            return super.handleMouse({ ...event, x: event.x - margin, width: event.width - 2 * margin });
          }
        }
        disposeEditor = () => restoreHeight?.();
        return new StatusEditor(editorTui, editorTheme, keybindings);
      });
      update();
      let layout: { line: string; columns: number; lightColor?: string; notice?: string; strength: number; rows: string[] } | undefined;
      let fleetLabel: string | undefined;
      const unsubscribeFleet = pi.events.on(fleetFooterEvent, data => {
        const update = data as FleetFooterUpdate;
        update.shown = true;
        if (fleetLabel === update.label) return;
        fleetLabel = update.label;
        layout = undefined;
        tui.requestRender();
      });
      const component = {
        invalidate() { layout = undefined; },
        render(columns: number) {
          const margin = frameInset(columns);
          const inset = " ".repeat(margin);
          const innerWidth = Math.max(1, columns - margin * 2);
          if (width !== innerWidth) {
            const changed = (width >= 100) !== (innerWidth >= 100);
            width = innerWidth;
            if (changed || (!pending && !line.startsWith("["))) update();
          }
          const theme = ctx.ui.theme;
          // On light backgrounds the ribbon's ANSI gray plus faint loses too much contrast.
          const lightColor = theme.appearance === "light" ? theme.getFgAnsi("thinkingText") : undefined;
          const hasSegments = line.startsWith("[");
          const palette = lightColor === undefined ? darkNotice : lightNotice;
          const warning = compacting ? undefined : pendingWarning;
          const notice = warning && theme.style(warning.left, { fg: warning.risk ? palette.risk : palette.warn });
          const strength = effortStart === undefined ? 0 : switchStrength(performance.now() - effortStart);
          if (layout && layout.line === line && layout.columns === columns && layout.lightColor === lightColor && layout.notice === notice && layout.strength === strength) return layout.rows;
          const withIndicators = (left: string, reserved = 0) => {
            if (!warning && !fleetLabel) return left;
            const fleet = fleetLabel?.includes("?") ? theme.fg("warning", fleetLabel) : fleetLabel ? `${ribbonGray}${fleetLabel}\x1b[0m` : "";
            const join = (...parts: string[]) => parts.filter(Boolean).join(ribbonSeparator);
            const full = warning ? theme.style(warning.left + " to compact", { fg: warning.risk ? palette.risk : palette.warn }) : "";
            const all = join(left, full, fleet);
            const width = visibleWidth(all);
            if (width + reserved <= innerWidth) return all;
            const short = fleet.replace(/ agents? /, " ");
            const compact = join(left, full, short);
            const compactWidth = visibleWidth(compact);
            if (compactWidth + reserved <= innerWidth) return compact;
            if (width <= innerWidth) return all;
            if (compactWidth <= innerWidth) return compact;
            let tail = join(notice ?? "", short);
            if (visibleWidth(tail) > innerWidth) tail = notice ?? short;
            const room = innerWidth - visibleWidth(tail) - visibleWidth(ribbonSeparator);
            return room >= 4 ? join(truncateToWidth(left, room), tail) : tail;
          };
          let rows: string[];
          if (hasSegments) {
            let [left, activity, limits] = JSON.parse(line);
            if (strength) {
              const light = lightColor !== undefined;
              const base = theme.colors[effortTones[selected]];
              const fg = switchColor(light ? base : mixColors(base, darkPaper, 0.35, "srgb"), strength, light);
              left = left.replace(/( · \x1b\[0m)\x1b\[[\d;]+m([a-z]+)\x1b\[0m/,
                (_match: string, separator: string, label: string) => separator + theme.style(label, { fg }));
            }
            const right = [activity, limits].filter(Boolean).join(ribbonSeparator);
            rows = ribbonRows(withIndicators(left, right ? visibleWidth(right) + 2 : 0), right, innerWidth);
          } else {
            rows = line.split("\n");
            const row = rows[0];
            // For unsegmented output, use the widest gap to split the renderer's two groups.
            const gap = rows.length === 1
              ? [...row.matchAll(/ {2,}/g)].reduce<RegExpMatchArray | undefined>((longest, match) =>
                !longest || match[0].length > longest[0].length ? match : longest, undefined) : undefined;
            if (gap?.index !== undefined) {
              const right = row.slice(gap.index + gap[0].length);
              const left = withIndicators(row.slice(0, gap.index), visibleWidth(right) + 1);
              const size = innerWidth - visibleWidth(left) - visibleWidth(right);
              if (size > 0) rows[0] = left + " ".repeat(size) + right;
              else if (fleetLabel || warning) rows = right ? [left, right] : [left];
            } else rows[0] = withIndicators(row);
          }
          const rendered = rows.flatMap(row => wrapTextWithAnsi(lightColor !== undefined
            ? row.replaceAll(ribbonGray, lightColor).replaceAll("\x1b[2;", "\x1b[") : row, innerWidth))
            .map(row => inset + truncateToWidth(row, innerWidth, "", true) + inset);
          layout = { line, columns, lightColor, notice, strength, rows: rendered };
          return rendered;
        },
        dispose() {
          if (disposed) return;
          disposed = true;
          disposeEditor();
          unsubscribeFleet();
          unsubscribeLimit();
          stop();
          if (stopFeedback === stop) stopFeedback = animateFeedback = selectEffort = disposeFooter = undefined;
          clearInterval(clock);
          child?.kill();
          if (refresh === update) refresh = undefined;
          if (redraw === requestRender) redraw = undefined;
        },
      };
      disposeFooter = component.dispose;
      return component;
    });
  }
  pi.on("session_start", async (_event, ctx) => {
    busy = false;
    generatingSince = undefined;
    stream = { textChunks: 0, toolCall: false };
    lastResponse = undefined;
    turnTiming = undefined;
    toolStarts.clear();
    error = false;
    interrupted = false;
    activeTools.clear();
    sessionContext = ctx;
    const pane = process.env.TMUX && process.env.TMUX_PANE;
    if (ctx.mode === "tui" && pane && /^%\d+$/.test(pane)) {
      let checking = false;
      // Card visibility survives footer replacement, including switching to the stock footer.
      const checkPane = () => {
        if (checking || (!busy && generatingSince === undefined && !activeCards && !hidden)) return;
        checking = true;
        execFile("tmux", ["display-message", "-p", "-t", pane, "#{window_id}",
          ";", "list-clients", "-F", "#{window_id} #{window_zoomed_flag} #{pane_id}"],
        { timeout: 800 }, (error, stdout) => {
          checking = false;
          if (sessionContext !== ctx) return;
          const [target, ...rows] = stdout.trimEnd().split("\n");
          const clients = rows.map(row => /^(@\d+) ([01]) (%\d+)$/.exec(row));
          const nextHidden = !error && /^@\d+$/.test(target) && clients.every(client => client &&
            (client[1] !== target || (client[2] === "1" && client[3] !== pane)));
          if (hidden === nextHidden) return;
          hidden = nextHidden;
          if (hidden) stopFeedback?.();
          pi.events.emit("dotfiles:pane-hidden", hidden);
          if (!hidden) redraw?.();
        });
      };
      paneTimer = setInterval(checkPane, 2000);
      paneTimer.unref();
    }
    if (ctx.mode === "tui") {
      ctx.ui.setHiddenThinkingLabel("");
      refreshTimer = setInterval(() => refresh?.(), 15000);
      refreshTimer.unref();
    }
    install(ctx);
  });
  pi.on("before_agent_start", startTiming);
  pi.on("agent_start", () => {
    startTiming();
    busy = true;
    breathStart = performance.now();
    settledAt = undefined;
    wait = { start: breathStart };
    error = false;
    interrupted = false;
    redraw?.();
  });
  pi.on("before_provider_request", () => {
    if (!busy || activeTools.size) return;
    generatingSince = performance.now();
    waitForOutput(generatingSince);
    redraw?.();
  });
  pi.on("message_start", event => {
    if (event.message.role !== "assistant") return;
    // Provider timestamps include server wait before the stream's start event.
    const beforeStart = Math.max(0, Date.now() - event.message.timestamp);
    const now = performance.now();
    generatingSince = now - beforeStart;
    waitForOutput(now);
    stream = { textChunks: 0, toolCall: false };
    redraw?.();
  });
  pi.on("message_update", event => {
    if (generatingSince === undefined) return;
    const update = event.assistantMessageEvent;
    const now = performance.now();
    if (update.type === "toolcall_start" || update.type === "toolcall_delta" || (update.type === "text_delta" && update.delta.trim())) endWait(now);
    if ((update.type === "text_delta" || update.type === "thinking_delta" || update.type === "toolcall_delta") && update.delta.length > 0) {
      stream.firstOutput ??= now;
      if (update.type === "text_delta") {
        stream.firstText ??= now;
        stream.lastText = now;
        stream.textChunks++;
      } else if (update.type === "toolcall_delta") stream.toolCall = true;
    } else if (update.type === "toolcall_start") stream.toolCall = true;
    redraw?.();
  });
  pi.on("tool_execution_start", event => {
    if (turnTiming && !event.parentToolCallId) {
      toolStarts.set(event.toolCallId, { from: performance.now(), phase: event.toolName === "bash" ? "bash" : "tools" });
    }
    wait = undefined;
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
    if (busy && !event.aborted && !error && motion && !hidden && animateFeedback) {
      settledAt = ended;
      endWait(ended);
      animateFeedback();
    }
    busy = false;
    generatingSince = undefined;
    interrupted = event.aborted;
    activeTools.clear();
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
      endWait(ended);
      const elapsed = message.durationMs ?? (started === undefined ? undefined : ended - started);
      if (turnTiming && started !== undefined) {
        const split = Math.min(ended, Math.max(started, stream.firstOutput ?? ended));
        turnTiming.spans.push({ phase: "wait", from: started, to: split }, { phase: "generation", from: split, to: ended });
      }
      generatingSince = undefined;
      const failed = message.stopReason === "error" || message.stopReason === "aborted";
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
  pi.on("session_shutdown", () => {
    disposeFooter?.();
    wait = undefined;
    clearInterval(refreshTimer);
    clearInterval(paneTimer);
    hidden = activeCards = false;
    sessionContext = undefined;
  });
  pi.on("session_before_compact", () => {
    compacting = true;
    redraw?.();
  });
  function finishCompaction() {
    compacting = false;
    refresh?.();
  }
  pi.on("session_compact", finishCompaction);
  pi.on("session_compact_failed", finishCompaction);
  pi.on("session_tree", () => refresh?.());
  pi.on("model_select", () => { refresh?.(); redraw?.(); });
  pi.on("thinking_level_select", () => { selectEffort?.(); refresh?.(); redraw?.(); });
  pi.registerCommand("statusline-motion", {
    description: "Toggle border motion and switch feedback",
    handler: async (_args, ctx) => {
      motion = !motion;
      if (!motion) stopFeedback?.();
      redraw?.();
      ctx.ui.notify(motion ? "Status line motion on" : "Status line motion off");
    },
  });
  pi.registerCommand("statusline", {
    description: "Toggle the original dotfiles status line adapted for Pi",
    handler: async (_args, ctx) => { enabled = !enabled; install(ctx); },
  });
}
