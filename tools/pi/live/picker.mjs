import { basename } from "node:path";
import {
  Input, isKeyRelease, isKeyRepeat, matchesKey, stripTerminalSequences,
  truncateToWidth, visibleWidth, wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

const states = {
  blocked: [0, "?", "Waiting", "warning"],
  error: [1, "!", "Error", "error"],
  working: [2, "●", "Working", "accent"],
  idle: [3, "○", "Idle", "muted"],
  done: [3, "✓", "Done", "success"],
};

function clean(text) {
  return stripTerminalSequences(text).replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, " ");
}

function prepare(row) {
  const status = row.waiting ? "blocked" : row.status;
  const [rank, icon, label, color] = states[status];
  const name = clean(row.name).trim() || clean(row.id);
  const folder = clean(basename(row.project) || row.project);
  const location = clean([row.cwd, row.branch].filter(Boolean).join(" · "));
  const search = clean([name, row.id, row.project, location, status, label].join(" ")).normalize().toLowerCase();
  return { ...row, rank, icon, label, color, name, folder, location, search };
}

function fit(text, width) {
  return truncateToWidth(text, Math.max(0, width), "…", true);
}

export function createPicker({ tui, theme, send, close }) {
  const fg = (token, text) => theme.fg(token, text);
  const muted = text => fg("muted", text);
  const accent = text => fg("accent", text);
  const rule = width => fg("borderMuted", "─".repeat(width));
  const input = new Input({ prompt: "" });
  let project = "", rows = [], matches = [], index = 0, scroll = 0, page = 1;
  let origin, takeover, message, watching, detail;
  let all = false, preview = true, disposed = false;

  function refresh() {
    if (disposed) return;
    const id = preview && !takeover ? matches[index]?.id : undefined;
    if (id !== watching) {
      watching = id;
      detail = undefined;
      send({ type: "preview", id });
    }
    tui.requestRender();
  }

  function filter(id = matches[index]?.id) {
    const terms = input.getValue().normalize().toLowerCase().trim().split(/\s+/);
    matches = rows.filter(row => (all || row.project === project) && terms.every(t => row.search.includes(t)));
    index = Math.max(0, matches.findIndex(row => row.id === id));
  }

  function load(list, opening) {
    project = list.project;
    const order = new Map(opening ? [] : rows.map((row, i) => [row.id, i]));
    rows = list.rows.map(prepare).sort((a, b) => Number(b.pinned) - Number(a.pinned) ||
      (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity) || a.rank - b.rank || b.updated - a.updated || a.id.localeCompare(b.id));
    const live = new Map(rows.filter(row => row.sessionFile).map(row => [row.sessionFile, row]));
    for (const row of rows) row.parent = live.get(row.parentSession);
    if (origin && !rows.some(row => row.id === origin)) origin = undefined;
    if (takeover && !rows.some(row => row.id === takeover)) {
      takeover = undefined;
      message = "Session closed";
    }
  }

  function handleInput(data) {
    if (disposed || isKeyRelease(data)) return;
    const key = name => matchesKey(data, name);
    const repeat = isKeyRepeat(data);
    const row = matches[index];
    message = undefined;
    if (key("ctrl+c")) {
      if (!repeat) close();
      return;
    }
    if (takeover) {
      if (repeat) return;
      if (key("y")) {
        const id = takeover;
        takeover = undefined;
        send({ type: "attach", id, force: true });
        return;
      } else if (key("n") || key("escape")) {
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
    } else if (key("ctrl+d") && !input.getValue()) {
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

  function session(row, width) {
    const active = matches[index] === row;
    const rail = row.pinned ? accent("▎") : " ";
    const prefix = (active ? accent("› ") : "  ") + fg(row.color, row.icon) + " ";
    const tags = [];
    if (row.waiting) tags.push(`${row.waiting} waiting`);
    else if (row.agents) tags.push(`${row.agents} agent${row.agents === 1 ? "" : "s"}`);
    if (row.attached) tags.push("open");
    if (row.parent) tags.push(`↳ ${row.parent.name}`);
    if (all) tags.push(row.folder);
    const room = Math.max(0, width - 5);
    const tag = truncateToWidth(tags.join(" · "), Math.floor(room / 2), "…");
    const suffix = tag ? muted(`  ${tag}`) : "";
    const title = fit(row.name, room - visibleWidth(suffix));
    const line = prefix + fg("text", active ? theme.bold(title) : title) + suffix;
    return rail + (active ? theme.bg("selectedBg", line) : line);
  }

  function listLines(width, height) {
    if (!matches.length) return [muted(input.getValue() ? "No matches · Ctrl+U to clear" : "No live sessions · Ctrl+N to start")];
    const items = matches.slice();
    const split = matches.findIndex(row => !row.pinned);
    if (split > 0 && height >= 3) items.splice(split, 0, null);
    const cursor = items.indexOf(matches[index]);
    scroll = Math.max(0, cursor - height + 1, Math.min(scroll, cursor, items.length - height));
    const visible = items.slice(scroll, scroll + height);
    page = Math.max(1, height - Number(visible.includes(null)));
    return visible.map(row => row ? session(row, width) : rule(width));
  }

  function conversation(row, width, height) {
    const lines = [];
    const activity = clean(detail?.activity || row.label);
    const status = wrapTextWithAnsi(`${row.icon} ${activity}`, width).slice(0, height >= 8 ? 3 : 1);
    if (height >= 6) {
      lines.push(muted(row.location));
      if (row.parent) lines.push(muted(`↳ from ${row.parent.name} · ${clean(row.parent.id)}`));
      lines.push("");
    }
    const budget = Math.max(0, height - lines.length - status.length);
    const parts = [];
    const messages = detail?.messages ?? [];
    let left = budget;
    for (let i = messages.length - 1; i >= 0 && left > 0; i--) {
      const { role, text } = messages[i];
      const label = role === "user" ? accent("You") : muted("Assistant");
      const wrapped = wrapTextWithAnsi(clean(text), width);
      const space = left - Number(parts.length > 0);
      if (space < 2 && parts.length) break;
      const count = Math.min(wrapped.length, Math.max(1, space - 1));
      const body = wrapped.slice(0, count);
      if (count < wrapped.length) body[count - 1] = truncateToWidth(body[count - 1], Math.max(0, width - 1), "") + "…";
      if (parts.length) parts.unshift("");
      if (space > 1) body.unshift(theme.bold(label));
      parts.unshift(...body);
      left = budget - parts.length;
    }
    if (!parts.length && budget && detail) parts.push(muted("No messages yet"));
    lines.push(...parts);
    while (lines.length < height - status.length) lines.push("");
    lines.push(...status.map(line => fg(row.color, line)));
    return lines;
  }

  function heading(width) {
    const title = accent(theme.bold(width < 32 ? "Live" : "Live sessions"));
    const scope = all ? "All projects" : clean(basename(project) || project) || "Project";
    const count = matches.length ? `${index + 1}/${matches.length}` : "0";
    const right = muted((width >= 32 ? truncateToWidth(scope, Math.floor(width / 3), "…") + "  " : "") + count);
    const room = width - visibleWidth(right) - 2;
    if (!input.getValue()) return fit(title, room) + "  " + right;
    const prefix = room > 30 ? `${title}   ` : "";
    return prefix + accent("/ ") + input.render(Math.max(1, room - visibleWidth(prefix) - 2))[0] + "  " + right;
  }

  function hints(width) {
    const keys = [["↑↓", "Move"], ["↵", "Open"], ["Ctrl+N", "New"], ["Ctrl+P", matches[index]?.pinned ? "Unpin" : "Pin"],
      ["Tab", all ? "Project" : "All"], ["Esc", origin ? "Back" : "Close"], ["Ctrl+T", "Worktree"], ["Ctrl+O", preview ? "Hide" : "Preview"]];
    let line = "";
    for (const [key, action] of keys) {
      const shortcut = width < 88 ? key.replace("Ctrl+", "^") : key;
      const next = line + (line ? "  " : "") + accent(shortcut) + muted(" " + action);
      if (visibleWidth(next) > width) break;
      line = next;
    }
    return line;
  }

  function render(width) {
    const height = tui.terminal.rows;
    const pad = " ".repeat(width >= 48 ? 3 : width >= 10 ? 1 : 0);
    const w = Math.max(1, width - 2 * pad.length);
    const row = matches[index];
    const lines = [];
    if (takeover) {
      const target = rows.find(r => r.id === takeover);
      const prompt = w < 24 ? "Y/N Take over?" : "Take over?  Y yes · N no";
      lines.push(fg("warning", theme.bold(prompt)), fg("text", target?.name ?? clean(takeover)));
      if (target) lines.push(muted(target.location));
      lines.push(...wrapTextWithAnsi("The other client will return to its session list. Esc cancels.", w));
    } else {
      if (height >= 3) lines.push(heading(w));
      if (message) lines.push(fg("error", `! ${message}`));
      else if (height >= 10) lines.push("");
      const footer = height >= 4 ? [hints(w)] : [];
      if (height >= 8) footer.unshift(rule(w));
      const h = Math.max(1, height - lines.length - footer.length);
      const show = row && preview && h >= 3;
      if (show && w >= 72) {
        const left = Math.min(54, Math.floor(w * 0.39));
        const list = listLines(left, h);
        const right = conversation(row, w - left - 3, h);
        for (let i = 0; i < h; i++) lines.push(fit(list[i] ?? "", left) + fg("borderMuted", " │ ") + right[i]);
      } else {
        const top = show ? Math.min(matches.length + Number(matches[0].pinned && !matches.at(-1).pinned), Math.max(1, Math.floor(h * 0.44))) : h;
        lines.push(...listLines(w, top));
        if (show) lines.push(rule(w), ...conversation(row, w, h - top - 1));
      }
      while (lines.length + footer.length < height) lines.push("");
      lines.push(...footer);
    }
    while (lines.length < height) lines.push("");
    return lines.slice(0, height).map(line => pad + fit(line, w) + pad);
  }

  return {
    render, handleInput,
    get focused() { return input.focused; },
    set focused(value) { input.focused = value; },
    invalidate() { input.invalidate(); },
    update(list) {
      load(list, !project);
      filter();
      refresh();
    },
    select(id, list) {
      origin = id;
      takeover = message = undefined;
      input.setValue("");
      scroll = 0;
      if (list) load(list, true);
      all = rows.length > 0 && !rows.some(row => row.project === project && (!id || row.id === id));
      filter(id);
      refresh();
    },
    preview(data) {
      if (data.id !== watching || disposed) return;
      detail = data;
      tui.requestRender();
    },
    hide() { watching = detail = undefined; },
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
