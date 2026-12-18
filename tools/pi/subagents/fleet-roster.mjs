import { mixColors, rgbColor, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { sanitizeDisplayText } from "../src/shared/display-text.js";

const workflowTitles = new WeakMap();

export function workflowTitle(job, sessionManager) {
  if (!sessionManager || !job.toolCallId) return;
  if (!workflowTitles.has(job)) {
    const branch = sessionManager.getBranch();
    let title;
    for (let i = branch.length - 1; i >= 0; i--) {
      const message = branch[i].message;
      if (message?.role !== "assistant") continue;
      const call = message.content.find(part => part.type === "toolCall" && part.id === job.toolCallId);
      if (!call) continue;
      title = call.arguments.label;
      break;
    }
    workflowTitles.set(job, typeof title === "string" ? sanitizeDisplayText(title).trim() : "");
  }
  return workflowTitles.get(job);
}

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

function completed(row) {
  return row.state === "complete" || row.state === "completed" || (row.state === "done" && row.verdict === "pass");
}

export function workflowRosterRows(entry) {
  const checklist = entry.workflowChecklist;
  if (!checklist && !entry.workflowRows?.length) return [];
  const source = entry.workflowRows ?? [];
  const remaining = source.filter(row => !completed(row));
  const rows = remaining.map(row => ({ kind: "workflow", row }));
  const issue = checklist?.bottleneck;
  if (issue?.state === "blocked" || issue?.state === "failed") {
    const label = issue.agent ?? (issue.label === issue.key ? "workflow step" : issue.label);
    rows.push({ kind: "note", issue: true, text: `bottleneck · ${issue.state} · ${label}` });
  }
  return rows.map(row => ({ ...row, ownerKey: entry.key }));
}

export function createFleetRosterPaint(tree, available, theme, now) {
  const quiet = text => theme.fg("dim", text);
  const error = text => theme.style(text, { fg: mixColors(theme.colors.toolOutput, theme.colors.error, 0.58, "srgb") });
  const success = text => theme.style(text, { fg: mixColors(theme.colors.success, rgbColor(0, 0, 0), theme.appearance === "light" ? 0.25 : 0.12, "srgb") });
  const fit = text => truncateToWidth(text, width);
  const pad = (text, room) => {
    const clipped = truncateToWidth(text, room);
    return clipped + " ".repeat(Math.max(0, room - visibleWidth(clipped)));
  };
  function select(line, selected) {
    if (!selected) return line;
    const bg = theme.getBgAnsi("selectedBg");
    return theme.bg("selectedBg", pad(line, width).replaceAll("\x1b[0m", "\x1b[0m" + bg));
  }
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

  const compact = available < 76;
  const margin = compact ? 1 : 2;
  const indent = compact ? 2 : 6;
  const agents = new Map();
  const duplicates = new Map();
  const groups = new Map();
  const standalone = { title: "Agents" };
  let group = standalone;
  for (const item of tree) {
    const row = item.entry ?? item.row;
    if (item.kind === "owner") group = standalone;
    if (row?.workflowWrapper) {
      const checklist = row.workflowChecklist;
      const progress = checklist ? checklist.done + "/" + checklist.total + (compact ? "" : " done") : row.state;
      group = {
        title: row.displayLabel || "Agents",
        key: row.key,
        summary: [progress, (!compact || available >= 48) && elapsed(now - row.startedAt)].filter(Boolean).join(" · "),
      };
    }
    groups.set(item, group);
    if (!row || row.workflowWrapper || row.overflow !== undefined) continue;
    const label = sanitizeDisplayText(row.displayLabel ?? row.agent ?? row.name).replace(/ \(basic\)$/, "");
    const identity = (row.parentKey ?? item.ownerKey ?? "") + "\0" + label;
    const repeats = duplicates.get(identity) ?? [];
    const depth = item.kind === "child" ? item.depth - 1 : item.depth;
    const duration = item.entry ? now - row.startedAt : age(row, now);
    const model = compactModel(row.modelThinking);
    const info = {
      label, model, indent: indent + 2 * depth, time: elapsed(duration),
      progress: /^[0-8]\/[1-8]$/.test(row.checklist) ? row.checklist : "",
      context: !row.external && Number.isFinite(row.window) && row.contextLimit > 0
        ? Math.round(100 * row.window / row.contextLimit) + "%" : "",
      tokens: !row.external && row.tokens !== undefined ? tokens(row.tokens) : "",
    };
    repeats.push(info);
    duplicates.set(identity, repeats);
    agents.set(item, info);
  }
  for (const repeats of duplicates.values()) {
    if (repeats.length > 1) repeats.forEach((info, i) => { info.ordinal = " #" + (i + 1); });
  }
  const headers = [...new Set(groups.values())];
  const titles = new Set(headers.includes(standalone) ? [standalone.title] : []);
  for (const header of headers) {
    if (titles.has(header.title) && header.key) header.title += " · " + header.key.slice(6, 12);
    titles.add(header.title);
  }
  const data = [...agents.values()];
  const max = fn => Math.max(0, ...data.map(fn));
  const gap = compact ? (available < 48 ? " " : "  ") : (available < 82 ? " " : available < 90 ? "  " : "   ");
  const columns = [];
  let room = available;
  function column(key, name, size) {
    columns.push({ key, name, size });
    room -= size + gap.length;
  }
  if (data.length) {
    const tokenWidth = Math.max(6, max(info => info.tokens.length));
    if (!compact) {
      const timeWidth = Math.max(6, max(info => info.time.length));
      const modelWidth = max(({ model }) => visibleWidth([model.label, model.effort].filter(Boolean).join(" ")));
      column("progress", "Progress", 8);
      column("model", "Model", Math.max(5, Math.min(26, modelWidth, room - timeWidth - tokenWidth - 7 - 4 * gap.length - 23)));
      column("time", "Time", timeWidth);
    }
    if (available >= 28) column("context", compact ? "Ctx" : "Context", compact ? 4 : 7);
    if (available >= 21) column("tokens", "Tokens", tokenWidth);
  }
  const desired = Math.max(38, max(info => info.indent + 2 + visibleWidth(info.label + (info.ordinal ?? ""))),
    ...headers.map(header => visibleWidth(header.title) + (header.summary ? 4 + visibleWidth(header.summary) : 2)));
  const edge = Math.max(0, Math.min(58, desired, room));
  const width = Math.min(available, edge + available - room + 2);

  function table(left, info) {
    let line = pad(left, edge);
    for (const { key, name, size } of columns) {
      line += gap;
      if (key !== "model") {
        line += info ? theme.fg("muted", (info[key] || "—").padStart(size)) : quiet(name.padStart(size));
      } else if (!info) {
        line += quiet(name.padEnd(size));
      } else {
        const { label, effort } = info.model;
        const tone = Object.hasOwn(effortTones, effort) ? effortTones[effort] : undefined;
        const level = effort && (tone ? theme.style(effort, { fg: mixColors(theme.colors.muted, theme.colors[tone], 0.35, "srgb") })
          : theme.fg("muted", effort));
        line += pad([label && theme.fg("muted", label), level].filter(Boolean).join(" ") || quiet("—"), size);
      }
    }
    return fit(line);
  }

  function header({ title, summary }) {
    const suffix = summary && edge >= visibleWidth(summary) + 9 ? "  " + summary : "";
    const name = truncateToWidth(title, Math.max(0, edge - visibleWidth(suffix) - margin), "…");
    return table(" ".repeat(margin) + theme.style(name, { fg: theme.colors.thinkingMedium, bold: true }) + theme.fg("muted", suffix));
  }

  function entry(item) {
    const row = item.entry ?? item.row;
    if (item.kind === "note") return fit(" ".repeat(indent) + error(sanitizeDisplayText(item.text)));
    if (row.overflow !== undefined) return fit(" ".repeat(indent) + quiet(`… ${row.overflow} more nested ${row.overflow === 1 ? "agent" : "agents"}`));
    const info = agents.get(item);
    const { label, ordinal = "" } = info;
    const state = row.state !== "done" ? row.state
      : row.verdict === "pass" ? "complete" : row.verdict === "fail" ? "failed" : "blocked";
    const labelRoom = Math.max(0, edge - info.indent - 2);
    const name = labelRoom > ordinal.length ? truncateToWidth(label, labelRoom - ordinal.length, "…") + ordinal : truncateToWidth(label, labelRoom);
    const colored = state === "blocked" || state === "failed" || state === "error" ? error(name)
      : state === "waiting" ? theme.fg("warning", name) : completed(row) ? success(name) : theme.style(name, { fg: "text", bold: true });
    const marker = state === "running" && row.activityState === "needs_attention" ? theme.fg("warning", "!") : status(state);
    return table(" ".repeat(info.indent) + marker + " " + colored, info);
  }

  const more = (direction, count) => fit("  " + quiet(direction + " " + count + (count === 1 ? " more row" : " more rows")));
  function rows(start, end, selectedKey) {
    const lines = [];
    if (start) lines.push(more("↑", start));
    let previous;
    for (const item of tree.slice(start, end)) {
      const group = groups.get(item);
      if (previous !== group) {
        if (previous) lines.push("");
        lines.push(select(header(group), group.key === selectedKey));
        previous = group;
      }
      if (item.entry?.workflowWrapper) continue;
      const selected = item.entry?.key === selectedKey;
      lines.push(select(entry(item), selected));
      if (compact && selected) {
        const info = agents.get(item);
        const model = [info.model.label, info.model.effort].filter(Boolean).join(" ");
        const detail = [model, info.time, info.progress && info.progress + " steps"].filter(Boolean).join(" · ");
        if (detail) lines.push(fit(" ".repeat(info.indent + 2) + theme.fg("muted", detail)));
      }
    }
    if (end < tree.length) lines.push(more("↓", tree.length - end));
    return lines;
  }
  return { width, rows };
}
