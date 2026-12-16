import { mixColors, rgbColor, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { sanitizeDisplayText } from "../src/shared/display-text.js";

const maxRosterWidth = 96;
const maxNameWidth = 26;
const effortTones = { low: "thinkingMedium", medium: "thinkingLow", high: "warning", xhigh: "error", max: "error" };

function compactModel(modelThinking = "") {
  const [model = "", effort = ""] = sanitizeDisplayText(modelThinking).split(/\s*·\s*thinking /);
  const id = model.split("/").at(-1);
  const label = /(?:^|[- ])sol(?:-medium)?$/i.test(id) ? "Sol" : /(?:^|[- ])astra$/i.test(id) ? "Astra" : id;
  return { label, effort };
}

function elapsed(ms) {
  if (ms === undefined || ms < 10_000) return "";
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function age(row, now) {
  return row.state === "running" && row.startedAt !== undefined ? now - row.startedAt
    : row.durationMs ?? (row.endedAt !== undefined && row.startedAt !== undefined ? row.endedAt - row.startedAt : undefined);
}

function tokens(value) {
  return value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1e3 ? `${(value / 1e3).toFixed(1)}k` : `${Math.round(value)}`;
}

function metering(row, duration, mode) {
  return [elapsed(duration), mode === "full" && row.window !== undefined ? `${tokens(row.window)} window` : "",
    mode !== "elapsed" && row.tokens !== undefined ? `${tokens(row.tokens)} ${row.window === undefined ? "tokens" : "spent"}` : ""].filter(Boolean).join(" · ");
}

function completed(row) {
  return row.state === "complete" || row.state === "completed" || (row.state === "done" && row.verdict === "pass");
}

export function workflowRosterRows(entry) {
  const checklist = entry.workflowChecklist;
  if (!checklist && !entry.workflowRows?.length) return [];
  const source = entry.workflowRows ?? [];
  const remaining = source.filter(row => !completed(row));
  const count = checklist?.done ?? source.length - remaining.length;
  const rows = remaining.map(row => ({ kind: "workflow", row }));
  const issue = checklist?.bottleneck;
  if (issue?.state === "blocked" || issue?.state === "failed") {
    const label = issue.agent ?? (issue.label === issue.key ? "workflow step" : issue.label);
    rows.push({ kind: "note", issue: true, text: `bottleneck · ${issue.state} · ${label}` });
  }
  if (count) rows.push({ kind: "note", text: `… ${count} completed ${count === 1 ? "step" : "steps"}` });
  return rows.map(row => ({ ...row, ownerKey: entry.key }));
}

export function createFleetRosterPaint(tree, available, theme, now, checklistSummary) {
  const width = Math.min(available, maxRosterWidth);
  const metadata = theme.appearance === "light"
    ? { fg: mixColors(theme.colors.borderMuted, rgbColor(255, 249, 234), 0.20, "srgb"), dim: true }
    : { fg: rgbColor(89, 102, 106) };
  const quiet = text => theme.style(text, metadata);
  const error = text => theme.style(text, { fg: mixColors(theme.colors.toolOutput, theme.colors.error, 0.58, "srgb") });
  const success = text => theme.style(text, { fg: mixColors(theme.colors.success, rgbColor(0, 0, 0), theme.appearance === "light" ? 0.25 : 0.12, "srgb") });
  const fit = text => truncateToWidth(text, width);
  const pad = (text, room) => {
    const clipped = truncateToWidth(text, room);
    return clipped + " ".repeat(Math.max(0, room - visibleWidth(clipped)));
  };
  const status = state => {
    if (state === "running") {
      const base = mixColors(theme.colors.toolPendingBg, theme.colors.accent, 0.16, "srgb");
      const phase = (1 - Math.cos((now % 5600) * 2 * Math.PI / 5600)) / 2;
      return theme.style("●", { fg: mixColors(base, theme.colors.error, phase, "srgb") });
    }
    if (state === "pending" || state === "queued" || state === "planned") return quiet("◌");
    if (state === "waiting") return theme.fg("warning", "?");
    if (state === "blocked") return error("!");
    if (state === "failed" || state === "error") return error("✗");
    if (state === "complete" || state === "completed") return success("✓");
    if (state === "paused") return quiet("‖");
    if (state === "stopped" || state === "cancelled") return quiet("⊘");
    return quiet("·");
  };

  const duplicates = new Map();
  const agents = new Map();
  for (const item of tree) {
    const row = item.entry ?? item.row;
    if (!row || row.workflowWrapper || row.overflow !== undefined) continue;
    const label = sanitizeDisplayText(row.displayLabel ?? row.agent ?? row.name);
    const group = `${row.parentKey ?? item.ownerKey ?? ""}\0${label}`;
    const repeats = duplicates.get(group) ?? [];
    const prefix = item.kind === "owner" ? 6 : 10 + 2 * (item.kind === "child" ? item.depth - 1 : item.depth);
    const duration = item.entry ? now - row.startedAt : age(row, now);
    const info = { label, prefix, duration, model: compactModel(row.modelThinking) };
    repeats.push(info);
    duplicates.set(group, repeats);
    agents.set(item, info);
  }
  for (const repeats of duplicates.values()) {
    if (repeats.length > 1) repeats.forEach((record, i) => { record.ordinal = ` #${i + 1}`; });
  }
  const max = fn => Math.max(0, ...Array.from(agents, ([item, info]) => fn(item, info)));
  const nameEdge = max((_, { label, ordinal = "", prefix }) => prefix + Math.min(maxNameWidth, visibleWidth(label + ordinal)));
  const modelWidth = Math.min(26, max((_, { model }) => visibleWidth([model.label, model.effort].filter(Boolean).join(" "))));
  // Usage shares one column across the viewport. Sacrifice window size before spent tokens or time.
  const metricWidth = mode => max((item, { duration }) => visibleWidth(metering(item.entry?.external ? {} : item.entry ?? item.row, duration, mode)));
  const mode = nameEdge + (modelWidth ? modelWidth + 3 : 0) + 3 + metricWidth("full") <= width ? "full"
    : 16 + metricWidth("spent") <= width ? "spent" : "elapsed";
  const usageWidth = metricWidth(mode);
  const leftWidth = Math.max(0, width - (usageWidth ? usageWidth + 3 : 0));
  const showModel = modelWidth > 0 && nameEdge + 3 + modelWidth <= leftWidth;
  const workflowSummary = row => row.workflowChecklist ? checklistSummary(row.workflowChecklist) : row.state;
  const wrapperWidth = tree.reduce((edge, { entry }) => entry?.workflowWrapper
    ? Math.max(edge, visibleWidth(`    workflow · ${workflowSummary(entry)}   ${elapsed(now - entry.startedAt)}`)) : edge, 0);
  const rightEdge = Math.min(width, Math.max(wrapperWidth, nameEdge + (showModel ? modelWidth + 3 : 0) + (usageWidth ? usageWidth + 3 : 0)));
  function align(left, detail) {
    if (!detail) return fit(left);
    const columns = visibleWidth(detail);
    const room = Math.max(0, rightEdge - columns - 3);
    const text = truncateToWidth(left, room);
    return fit(text + " ".repeat(Math.max(1, rightEdge - columns - visibleWidth(text))) + quiet(detail));
  }

  function entry(item, marker) {
    const row = item.entry ?? item.row;
    const glyph = (item.last ? "└" : "├");
    if (row.workflowWrapper) {
      const prefix = item.kind === "owner" ? `  ${marker} ` : `${" ".repeat(2 + 2 * item.depth)}${marker} ${glyph} `;
      return align(`${prefix}${theme.bold("workflow")} · ${workflowSummary(row)}`, elapsed(now - row.startedAt));
    }
    if (row.overflow !== undefined) {
      return fit(" ".repeat(4 + 2 * item.depth) + quiet(`… ${row.overflow} more nested ${row.overflow === 1 ? "agent" : "agents"}`));
    }
    const info = agents.get(item);
    const { label, ordinal = "", model, duration } = info;
    const state = row.state !== "done" ? row.state
      : row.verdict === "pass" ? "complete" : row.verdict === "fail" ? "failed" : "blocked";
    const prefix = item.kind === "owner" ? `  ${marker} ${status(state)} `
      : `${" ".repeat(info.prefix - 6)}${marker} ${glyph} ${status(state)} `;
    const labelRoom = Math.max(0, Math.min(showModel ? nameEdge : leftWidth, info.prefix + maxNameWidth) - info.prefix);
    const name = labelRoom > ordinal.length ? truncateToWidth(label, labelRoom - ordinal.length) + ordinal : truncateToWidth(label, labelRoom);
    const colored = state === "blocked" || state === "failed" || state === "error" ? error(name)
      : state === "waiting" ? theme.fg("warning", name) : completed(row) ? success(name) : theme.fg("toolTitle", name);
    let left = prefix + colored;
    if (showModel && (model.label || model.effort)) {
      const tone = Object.hasOwn(effortTones, model.effort) ? effortTones[model.effort] : undefined;
      const effort = model.effort && (tone ? theme.style(model.effort, { fg: mixColors(theme.colors.muted, theme.colors[tone], 0.35, "srgb") })
        : theme.fg("muted", model.effort));
      const profile = [model.label && theme.fg("muted", model.label), effort].filter(Boolean).join(" ");
      left = pad(left, nameEdge) + quiet(" · ") + truncateToWidth(profile, modelWidth);
    }
    return align(left, metering(row.external ? {} : row, duration, mode));
  }

  const note = row => fit(" ".repeat(4 + 2 * row.depth) + (row.issue ? error(sanitizeDisplayText(row.text)) : quiet(row.text)));
  const more = (direction, count) => fit(`  ${quiet(`${direction} ${count} more ${count === 1 ? "row" : "rows"}`)}`);
  return { width, entry, note, more };
}
