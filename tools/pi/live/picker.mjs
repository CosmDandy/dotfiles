import { basename } from "node:path";
import {
  Input, isKeyRelease, isKeyRepeat, matchesKey, stripTerminalSequences,
  truncateToWidth, visibleWidth, wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

const states = {
  blocked: [0, "Waiting", "warning"],
  error: [1, "Error", "error"],
  working: [2, "Working", "accent"],
  idle: [3, "Idle", "muted"],
  done: [3, "Done", "success"],
};

function clean(text) {
  return stripTerminalSequences(text).replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, " ");
}

function prepare(row) {
  const status = row.waiting ? "blocked" : row.status;
  const [rank, label, color] = states[status];
  const name = clean(row.name).trim() || clean(row.id);
  const folder = clean(basename(row.project) || row.project);
  const location = clean([row.cwd, row.branch].filter(Boolean).join(" · "));
  const search = clean([name, row.id, row.project, location, status, label].join(" ")).normalize().toLowerCase();
  return { ...row, rank, label, color, name, folder, location, search };
}

function details(row, compact) {
  const parts = [];
  if (row.agents) {
    parts.push(compact ? `${row.agents} ag` : `${row.agents} agent${row.agents === 1 ? "" : "s"}`);
    if (row.waiting) parts.push(`${row.waiting} wait${compact ? "" : "ing"}`);
  }
  if (row.pinned) parts.push(compact ? "pin" : "pinned");
  if (row.attached) parts.push(compact ? "open" : "attached");
  return parts.join(" · ");
}

export function createPicker({ tui, theme, send, close }) {
  const fg = (token, text) => theme.fg(token, text);
  const input = new Input({ prompt: "", placeholder: "Type to filter", placeholderStyle: s => fg("muted", s) });
  let project = "", rows = [], matches = [], index = 0, page = 1;
  let origin, takeover, message;
  let all = false, preview = false, disposed = false;

  function refresh() {
    if (!disposed) tui.requestRender();
  }

  function filter(id = matches[index]?.id) {
    const terms = input.getValue().normalize().toLowerCase().trim().split(/\s+/);
    matches = rows.filter(row => (all || row.project === project) && terms.every(t => row.search.includes(t)));
    index = Math.max(0, matches.findIndex(row => row.id === id));
    if (!matches.length) preview = false;
  }

  function handleInput(data) {
    if (disposed || isKeyRelease(data)) return;
    const key = name => matchesKey(data, name);
    const repeat = isKeyRepeat(data);
    const row = matches[index];
    message = undefined;
    if (takeover) {
      if (repeat) return;
      if (key("y")) {
        const id = takeover;
        takeover = undefined;
        send({ type: "attach", id, force: true });
      } else if (key("n") || key("escape") || key("ctrl+c")) {
        takeover = undefined;
      }
    } else if (key("up") || key("pageUp")) {
      index = Math.max(0, index - (key("up") ? 1 : page));
    } else if (key("down") || key("pageDown")) {
      index = Math.max(0, Math.min(matches.length - 1, index + (key("down") ? 1 : page)));
    } else if (key("escape")) {
      if (repeat) return;
      if (origin) send({ type: "attach", id: origin });
      else close();
    } else if (key("ctrl+c") || (key("ctrl+d") && !input.getValue())) {
      if (!repeat) close();
    } else if (key("enter") || key("right")) {
      if (!repeat && row) send({ type: "attach", id: row.id });
    } else if (key("tab")) {
      if (repeat) return;
      all = !all;
      filter();
    } else if (key("ctrl+o")) {
      if (!repeat && row) preview = !preview;
    } else if (key("ctrl+p")) {
      if (!repeat && row) send({ type: "pin", id: row.id });
    } else if (key("ctrl+n") || key("ctrl+t")) {
      if (repeat) return;
      const cwd = rows.find(r => r.id === origin)?.cwd;
      send({ type: "new", ...(cwd && { cwd }), ...(key("ctrl+t") && { worktree: true }) });
    } else {
      const before = input.getValue();
      input.handleInput(data);
      const value = input.getValue();
      const safe = clean(value);
      if (value !== safe) input.setValue(safe);
      if (safe !== before) filter();
    }
    refresh();
  }

  function session(row, width, tagsWidth) {
    const active = matches[index] === row;
    const marker = active ? fg("accent", "› ") : "  ";
    const status = fg(row.color, width < 18 ? row.label[0] : row.label.padEnd(7)) + " ";
    const space = Math.max(0, width - visibleWidth(marker + status));
    const tags = details(row, width < 60);
    const suffix = tags ? fg("muted", "  " + tags) : "";
    const room = Math.max(Math.min(space, 8), space - tagsWidth);
    const context = all ? row.folder : clean(row.branch);
    const showContext = context && room >= 25;
    const contextWidth = showContext ? Math.min(24, Math.floor(room / 3)) : 0;
    const title = truncateToWidth(row.name, room - contextWidth, "…", true);
    const branch = showContext ? fg("muted", "  " + truncateToWidth(context, contextWidth - 2, "…", true)) : "";
    const line = marker + status + fg("text", active ? theme.bold(title) : title) + branch + suffix;
    const fitted = truncateToWidth(line, width, "…", true);
    return active ? theme.bg("selectedBg", fitted) : fitted;
  }

  function render(width) {
    const height = tui.terminal.rows;
    const pad = width >= 32 ? " " : "";
    const w = Math.max(1, width - 2 * pad.length);
    const row = matches[index];
    const lines = [];
    const footer = [];
    if (takeover) {
      const target = rows.find(r => r.id === takeover);
      const prompt = w < 24 ? "Y/N Take over?" : "Take over?  Y yes · N no";
      lines.push(fg("warning", theme.bold(prompt)), fg("text", target?.name ?? clean(takeover)));
      if (target) lines.push(fg("muted", target.location));
      lines.push(...wrapTextWithAnsi("The other client will return to its session list. Esc cancels.", w));
    } else {
      if (message) lines.push(fg("error", `! ${message}`));
      const count = matches.length ? `${index + 1}/${matches.length}` : "0";
      const scope = all ? "All projects" : clean(basename(project) || project) || "Project";
      const heading = fg("accent", theme.bold(w < 36 ? "Live" : "Live sessions"));
      const label = `${heading}  ${fg("text", scope)}`;
      const room = Math.max(0, w - count.length - 1);
      if (height - lines.length >= 3) lines.push(truncateToWidth(label, room, "…", true) + " " + fg("muted", count));
      if (height - lines.length >= 2) lines.push(fg("accent", "/ ") + input.render(Math.max(1, w - 2))[0]);
      const keys = [
        ["↑↓", "move"], ["Enter/→", "open"], ["Tab", all ? "project" : "all"], ["Esc", origin ? "back" : "close"],
        ["Ctrl+N", "new"], ["Ctrl+T", "worktree"], ["Ctrl+O", preview ? "hide" : "preview"], ["Ctrl+P", row?.pinned ? "unpin" : "pin"],
      ];
      const hints = [];
      const split = w < visibleWidth(keys.map(pair => pair.join(" ")).join("  "));
      for (const [key, action] of keys) {
        const hint = fg("accent", key) + " " + fg("text", action);
        const last = hints.at(-1);
        if (last && !(split && key === "Ctrl+N") && visibleWidth(last + "  " + hint) <= w) hints[hints.length - 1] += "  " + hint;
        else hints.push(hint);
      }
      const available = height - lines.length;
      footer.push(...hints.slice(0, Math.max(0, Math.min(available - (preview ? 5 : 3), 5))));
      if (row && preview && available - footer.length >= 2) {
        const limit = Math.floor((available - footer.length) / 2);
        const text = clean(row.preview).trim() || "No preview available";
        const wrapped = wrapTextWithAnsi("Preview · " + text, w);
        footer.unshift(...wrapped.slice(0, limit).map(s => fg("text", s)));
      }
      if (row && available - footer.length >= 3) {
        footer.unshift(fg("muted", `${row.location} · ${clean(row.id)}`));
      }
      const rule = fg("borderMuted", "─".repeat(w));
      if (height - lines.length - footer.length >= 5) {
        lines.push(rule);
        footer.unshift(rule);
      }
      page = Math.max(1, height - lines.length - footer.length);
      const start = Math.max(0, Math.min(index - Math.floor(page / 2), matches.length - page));
      const visible = matches.slice(start, start + page);
      const tagsWidth = Math.max(0, ...visible.map(item => visibleWidth(details(item, w < 60))));
      for (const item of visible) lines.push(session(item, w, tagsWidth ? tagsWidth + 2 : 0));
      if (!row) lines.push(fg("muted", input.getValue() ? "No matches · Ctrl+U to clear" : "No live sessions · Ctrl+N to start"));
    }
    while (lines.length + footer.length < height) lines.push("");
    return lines.concat(footer).slice(0, height).map(line => truncateToWidth(pad + line, width, "…", true));
  }

  return {
    render, handleInput,
    get focused() { return input.focused; },
    set focused(value) { input.focused = value; },
    invalidate() { input.invalidate(); },
    update(list) {
      const first = !project;
      project = list.project;
      rows = list.rows.map(prepare).sort((a, b) => a.rank - b.rank || b.updated - a.updated || a.id.localeCompare(b.id));
      if (origin && !rows.some(row => row.id === origin)) origin = undefined;
      if (first && origin) all = rows.some(row => row.id === origin && row.project !== project);
      if (takeover && !rows.some(row => row.id === takeover)) {
        takeover = undefined;
        message = "Session closed";
      }
      filter(first ? origin : matches[index]?.id);
      refresh();
    },
    select(id) {
      origin = id;
      takeover = message = undefined;
      input.setValue("");
      preview = false;
      all = rows.some(row => row.id === id && row.project !== project);
      filter(id);
      refresh();
    },
    confirm(id) {
      takeover = id;
      refresh();
    },
    error(text) {
      takeover = undefined;
      message = clean(text);
      refresh();
    },
    dispose() { disposed = true; },
  };
}
