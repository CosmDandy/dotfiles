import { basename } from "node:path";
import {
  Input, isKeyRelease, isKeyRepeat, matchesKey, stripTerminalSequences,
  truncateToWidth, visibleWidth, wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

const states = {
  blocked: [0, "?", "Needs input", "warning"],
  error: [1, "!", "Error", "error"],
  unread: [2, "◉", "Unread", "success"],
  working: [3, "●", "Working", "thinkingMedium"],
  done: [4, "✓", "Done", "dim"],
  idle: [5, "○", "Idle", "muted"],
  saved: [6, "", "Saved", "muted"],
};

const start = { id: "new" };
const shortcuts = [
  ["↑↓  PgUp/PgDn", "Move / page"], ["Enter  →", "Open / resume / start"],
  ["Tab", "Project / all projects"], ["Type", "Search live and saved sessions"], ["Ctrl+U", "Clear input"],
  ["Ctrl+N", "New session"], ["Ctrl+T", "New worktree"], ["Ctrl+P", "Pin / unpin"],
  ["Alt+S", "Saved history"], ["Ctrl+R", "Rename"], ["Ctrl+X", "Remove from board"],
  ["Esc", "Clear / back / close"], ["Ctrl+C", "Exit to terminal"], ["Ctrl+D", "Exit with empty filter"],
];

function elapsed(updated) {
  const seconds = Math.max(0, Math.floor((Date.now() - updated) / 1000));
  if (seconds < 60) return seconds + "s";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h";
  return Math.floor(seconds / 86400) + "d";
}

function clean(text) {
  return stripTerminalSequences(text).replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, " ");
}

function prepare(row) {
  const status = row.waiting ? "blocked" : row.unread && row.status === "done" ? "unread" : row.status;
  const [rank, icon, label, color] = states[status];
  const name = clean(row.name).trim() || clean(basename(row.id));
  const folder = clean(basename(row.project) || row.project);
  const location = clean([row.cwd, row.branch].filter(Boolean).join(" · "));
  const search = clean([name, basename(row.id), row.project, location, row.status, label, row.unread ? "unread" : ""].join(" ")).normalize().toLowerCase();
  return { ...row, rank, icon, label, color, name, folder, location, search };
}

function fit(text, width) {
  return truncateToWidth(text, Math.max(0, width), "…", true);
}

export function createPicker({ tui, theme, send, close, loadHistory }) {
  const fg = (token, text) => theme.fg(token, text);
  const muted = text => fg("muted", text);
  const accent = text => fg("accent", text);
  const strong = text => fg("text", theme.bold(text));
  const input = new Input({ prompt: "" });
  const rename = new Input({ prompt: "" });
  let project = "", rows = [], matches = [], index = 0, scroll = 0, page = 1;
  let origin, confirmation, renaming, message, notice, timer, help;
  let all = false, disposed = false, unread = 0;
  let history, request, historyError, loading = false, saved = [];
  let live = new Map();

  function refresh() {
    if (!disposed) tui.requestRender();
  }

  function forgetHistory() {
    request?.abort();
    request = historyError = undefined;
    loading = false;
    saved = [];
  }

  async function discover() {
    request = new AbortController();
    const { signal } = request;
    loading = true;
    try {
      await loadHistory(signal, items => {
        if (signal.aborted) return;
        saved = items.map(item => prepare({ ...item, id: item.sessionFile, status: "saved" }));
        filter();
        refresh();
      });
    } catch {
      if (!signal.aborted) historyError = "Cannot load history";
    } finally {
      if (!signal.aborted) {
        loading = false;
        refresh();
      }
    }
  }

  function filter(id = matches[index]?.id) {
    const query = input.getValue().normalize().toLowerCase().trim();
    const terms = query.split(/\s+/);
    const include = row => (all || row.project === project) && terms.every(t => row.search.includes(t));
    matches = history ? [] : rows.filter(row => row.id === renaming || include(row));
    const empty = !history && !query && !matches.length;
    if (empty) matches.push(start);
    if (!empty && !query && !history && loading) forgetHistory();
    if (empty || query || history) {
      const seen = new Set(live.keys());
      for (const row of saved) {
        if (seen.has(row.sessionFile) || !include(row)) continue;
        seen.add(row.sessionFile);
        matches.push(row);
        if (empty && matches.length === 4) break;
      }
      if (project && !request) void discover();
    }
    index = matches.findIndex(row => row.id === id);
    if (index < 0) {
      const attention = matches.find(r => r.rank === 0) ?? matches.find(r => r.rank === 1) ?? matches.find(r => r.unread);
      index = Math.max(0, matches.indexOf(attention));
    }
  }

  function load(list) {
    project = list.project;
    unread = list.unread;
    timer ??= setInterval(refresh, 1000).unref();
    rows = list.rows.map(prepare).sort((a, b) => Number(b.pinned) - Number(a.pinned) ||
      a.rank - b.rank || b.updated - a.updated || a.id.localeCompare(b.id));
    const previous = live;
    live = new Map(rows.filter(row => row.sessionFile).map(row => [row.sessionFile, row]));
    if (request && [...previous.keys()].some(file => !live.has(file))) forgetHistory();
    for (const row of rows) row.parent = live.get(row.parentSession);
    if (notice && !rows.some(row => row.id === notice.id && row.status === notice.status && !row.attached)) notice = undefined;
    if (origin && !rows.some(row => row.id === origin)) origin = undefined;
    const target = renaming ?? confirmation?.id;
    if (target && !rows.some(row => row.id === target)) {
      renaming = confirmation = undefined;
      message = "Session closed";
    }
  }

  function toggleHistory() {
    const back = history;
    if (back) {
      history = undefined;
      all = back.all;
      input.setValue(back.query);
    } else {
      history = { query: input.getValue(), id: matches[index]?.id, all, scroll };
      input.setValue("");
    }
    scroll = back?.scroll ?? 0;
    filter(back?.id ?? null);
  }

  function newSession(worktree = false) {
    const cwd = rows.find(row => row.id === origin)?.cwd;
    send({ type: "new", ...(cwd && { cwd }), ...(worktree && { worktree }) });
  }

  function handleInput(data) {
    if (disposed || isKeyRelease(data)) return;
    const key = name => matchesKey(data, name);
    const repeat = isKeyRepeat(data);
    const row = matches[index];
    message = notice = undefined;
    if (key("ctrl+c")) {
      if (!repeat) close();
      return;
    }
    if (help !== undefined) {
      if (key("escape") || key("?") || key("enter")) help = undefined;
      else if (key("up") || key("pageUp")) help = Math.max(0, help - (key("up") ? 1 : page));
      else if (key("down") || key("pageDown")) help += key("down") ? 1 : page;
    } else if (renaming) {
      if (key("escape")) renaming = undefined;
      else if (key("enter")) {
        if (repeat) return;
        const name = clean(rename.getValue()).trim();
        if (!name || [...name].length > 80) message = "Enter a name of 1–80 characters";
        else {
          send({ type: "rename", id: renaming, name });
          renaming = undefined;
        }
      } else {
        rename.handleInput(data);
        const value = rename.getValue();
        const safe = clean(value);
        if (value !== safe) rename.setValue(safe);
      }
    } else if (confirmation) {
      if (repeat) return;
      if (key("y")) {
        send(confirmation);
        confirmation = undefined;
      } else if (key("n") || key("escape")) confirmation = undefined;
    } else if (key("up") || key("pageUp")) {
      index = Math.max(0, index - (key("up") ? 1 : page));
    } else if (key("down") || key("pageDown")) {
      index = Math.max(0, Math.min(matches.length - 1, index + (key("down") ? 1 : page)));
    } else if (key("escape")) {
      if (repeat) return;
      if (input.getValue()) {
        input.setValue("");
        filter();
      } else if (history) toggleHistory();
      else if (origin) send({ type: "attach", id: origin });
      else close();
    } else if (key("ctrl+d") && !input.getValue()) {
      if (!repeat) close();
    } else if (key("enter") || key("right")) {
      if (repeat || !row) return;
      if (row === start) newSession();
      else if (row.status === "saved") send({ type: "new", sessionFile: row.sessionFile });
      else send({ type: "attach", id: row.id });
    } else if (key("tab")) {
      if (repeat) return;
      all = !all;
      filter();
    } else if (key("?")) {
      if (!repeat) help = 0;
    } else if (key("ctrl+x") || key("ctrl+r") || key("ctrl+p")) {
      if (repeat || !row || row === start) return;
      if (row.status === "saved") message = "History is read-only on the board";
      else if (key("ctrl+p")) send({ type: "pin", id: row.id });
      else if (row.attached) message = "Session open in another terminal";
      else if (key("ctrl+r")) {
        renaming = row.id;
        rename.setValue(row.name);
      } else confirmation = { type: "close", id: row.id };
    } else if (key("alt+s")) {
      if (!repeat) toggleHistory();
    } else if (key("ctrl+n") || key("ctrl+t")) {
      if (!repeat) newSession(key("ctrl+t"));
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

  function details(row, width) {
    const badge = row.unread && row.rank !== 2 ? fg("success", "◉ ") : "";
    const icon = fg(row.color, row.icon);
    if (width <= 6) {
      const marker = row.attached ? "open" : row.agents ? `×${row.agents}` : "";
      return fit(icon + " " + badge + muted(marker), width);
    }
    const tags = [];
    if (row.waiting > 1) tags.push(`${row.waiting} waiting`);
    else if (!row.waiting && row.agents) tags.push(`${row.agents} agent${row.agents === 1 ? "" : "s"}`);
    if (row.attached) tags.push("open");
    if (row.parent) tags.push(`↳ ${row.parent.name}`);
    const extra = tags.join(" · ");
    const label = fg(row.color, row.label);
    const full = icon + " " + badge + label + (extra ? muted("  " + extra) : "");
    if (visibleWidth(full) > width) {
      const short = extra && row.rank >= 3 ? muted(extra) : visibleWidth(row.label) + 2 <= width ? label : "";
      return fit(icon + " " + badge + short, width);
    }
    if (!all && row.branch && row.cwd !== row.project) {
      const room = Math.min(16, width - visibleWidth(full) - 2);
      if (room >= 6) return fit(full, width - room) + muted(fit(clean(row.branch), room));
    }
    return fit(full, width);
  }

  function session(row, width) {
    const active = matches[index] === row;
    const prefix = active ? accent("› ") : "  ";
    let body;
    if (row === start) {
      const key = width >= 24 ? muted("Ctrl+N") : "";
      body = fit(prefix + accent("+  ") + strong("New session"), width - visibleWidth(key)) + key;
    } else {
      const age = width >= 15 ? muted(elapsed(row.updated).padStart(5)) : "";
      const room = Math.max(0, width - visibleWidth(age) - 2);
      const recent = matches[0] === start;
      const archived = row.status === "saved";
      const folderWidth = all && width >= 32 ? Math.floor(width * (width < 55 ? .28 : .20)) : 0;
      const available = room - folderWidth;
      let titleWidth;
      if (archived && (!all || history || recent)) titleWidth = available - (!history && !recent && width >= 34 ? 8 : 0);
      else if (width < 32) titleWidth = Math.max(0, available - 3);
      else if (width < 55) titleWidth = all ? available - 6 : Math.floor(width * .44);
      else titleWidth = Math.floor(width * (all ? .29 : .34));
      const detailWidth = available - titleWidth;
      const pin = row.pinned ? accent(" 󰐃") : "";
      const space = Math.max(1, titleWidth - visibleWidth(pin) - 1);
      const color = row.status === "done" && !row.unread && !active ? "dim" : "text";
      const title = row.id === renaming ? rename.render(space)[0].trimEnd() : fg(color, active || row.unread ? theme.bold(row.name) : row.name);
      const name = (recent ? "   " : "") + title;
      const folder = folderWidth ? muted(fit(row.folder, folderWidth - 1)) + " " : "";
      const state = archived ? muted(fit("Saved", detailWidth)) : details(row, detailWidth);
      body = prefix + fit(truncateToWidth(name, space, "…") + pin, titleWidth) + folder + state + age;
    }
    const line = fit(body, width);
    return active ? theme.bg("selectedBg", line) : line;
  }

  function listLines(width, height) {
    const recent = matches[0] === start;
    const pending = (recent || history || input.getValue()) && (historyError || (loading ? "Loading history…" : ""));
    if (!matches.length) return [muted(pending || (input.getValue() ? "No matches" : "No saved sessions"))];
    const gap = recent && height >= matches.length + 2;
    page = Math.max(1, height - (gap ? 2 : 0));
    scroll = Math.max(0, index - page + 1, Math.min(scroll, index, matches.length - page));
    const lines = matches.slice(scroll, scroll + page).map(row => session(row, width));
    if (gap && matches.length > 1) lines.splice(1, 0, "", muted("  Recent"));
    if (pending && lines.length < height) lines.push(muted("  " + pending));
    return lines;
  }

  function heading(width) {
    const local = clean(basename(project) || project) || "Project";
    const count = rows.filter(row => row.project === project && row.unread).length;
    const badge = n => n ? fg("success", "  ◉ " + n) : "";
    const scope = all ? "All projects" : local;
    const other = all ? local : width < 60 ? "All" : "All projects";
    const query = input.getValue();
    const more = history || query ? "" : badge(all ? count : unread);
    const right = strong("Tab") + muted(" " + truncateToWidth(other, Math.floor(width / 4), "…")) + more;
    const showRight = width - visibleWidth(right) >= 20;
    const room = showRight ? width - visibleWidth(right) - 2 : width;
    const suffix = history ? muted("  / History") : query ? "" : badge(all ? unread : count);
    const available = room - visibleWidth(suffix) - (query ? 12 : 0);
    let title = available > 3 ? strong(truncateToWidth(scope, available, "…")) + suffix : "";
    if (query) {
      title += accent(title ? "  / " : "/ ");
      title += renaming ? query : input.render(Math.max(1, room - visibleWidth(title)))[0];
    }
    return fit(title, room) + (showRight ? "  " + right : "");
  }

  function hints(width) {
    const selected = matches[index];
    const action = selected === start ? "Start" : selected?.status === "saved" ? "Resume" : "Open";
    const help = renaming ? "" : accent("?") + muted(" Keys");
    const room = width - visibleWidth(help);
    const items = [];
    if (renaming) items.push(["↵", "Save"], ["Ctrl+U", "Clear"], ["Esc", "Cancel"]);
    else {
      if (selected) items.push(["↵", action]);
      if (input.getValue()) items.push(["Esc", "Clear"]);
      if (selected !== start) items.push([width < 28 ? "^N" : "Ctrl+N", "New"]);
      if (history) {
        if (!input.getValue()) items.push(["Esc", "Back"]);
      } else items.push(["Alt+S", "History"]);
      if (!input.getValue()) items.push(["", "Type to search"]);
    }
    let line = "";
    for (const [key, label] of items) {
      const item = (key === "↵" ? accent(key) : strong(key)) + muted((key ? " " : "") + label);
      const next = line ? line + (width < 60 ? "  " : "   ") + item : item;
      if (visibleWidth(next) >= room) break;
      line = next;
    }
    return fit(line, room) + help;
  }

  function render(width) {
    const height = tui.terminal.rows;
    const pad = width >= 10 ? " " : "";
    const footerInset = width >= 48 ? "  " : "";
    const w = Math.max(1, width - 2 * pad.length);
    const lines = [];
    let footer;
    if (help !== undefined) {
      const keys = shortcuts.flatMap(([key, action]) => wrapTextWithAnsi(accent(key.padEnd(15)) + muted(action), w));
      page = Math.max(1, height - 2);
      help = Math.min(help, Math.max(0, keys.length - page));
      if (height >= 3) lines.push(strong("Shortcuts"));
      lines.push(...keys.slice(help, help + page));
      footer = muted("Esc Back");
    } else if (confirmation) {
      const target = rows.find(r => r.id === confirmation.id);
      const removing = confirmation.type === "close";
      const action = removing ? "Remove" : "Take over";
      const prompt = w < 24 ? `Y/N ${action}?` : `${action}?  Y yes · N no`;
      lines.push(fg("warning", theme.bold(prompt)), fg("text", target?.name ?? clean(confirmation.id)));
      if (target) lines.push(muted(target.location));
      const warning = removing ? "Stop this session and its agents? Saved history is kept. Esc cancels."
        : "The other client will return to its session list. Esc cancels.";
      lines.push(...wrapTextWithAnsi(warning, w));
    } else {
      if (height >= 3) lines.push(heading(w));
      if (message) lines.push(fg("error", `! ${message}`));
      else if (notice && height >= 5) lines.push(fg(notice.color, notice.text));
      else if (height >= 10) lines.push("");
      if (height >= 4) footer = hints(w - 2 * footerInset.length);
      lines.push(...listLines(w, Math.max(1, height - lines.length - (height >= 8 ? 2 : footer ? 1 : 0))));
    }
    while (lines.length < height) lines.push("");
    if (footer && height > 1) lines[height - 1] = footerInset + footer;
    return lines.slice(0, height).map(line => pad + fit(line, w) + pad);
  }

  function hide() {
    clearInterval(timer);
    timer = undefined;
    forgetHistory();
  }

  return {
    render, handleInput, hide,
    get focused() { return input.focused; },
    set focused(value) { input.focused = rename.focused = value; },
    invalidate() { input.invalidate(); rename.invalidate(); },
    update(list) {
      load(list);
      filter();
      refresh();
    },
    select(id, list) {
      origin = id;
      confirmation = renaming = history = help = message = notice = undefined;
      input.setValue("");
      scroll = 0;
      if (list) load(list);
      all = rows.length > 0 && !rows.some(row => row.project === project && (!id || row.id === id));
      filter(id ?? null);
      refresh();
    },
    notify({ id, status, name }) {
      const [, icon, label, color] = states[status];
      notice = { id, status, color, text: [icon, label, "·", clean(name)].join(" ") };
      tui.requestRender();
    },
    confirm(id) {
      confirmation = { type: "attach", id, force: true };
      refresh();
    },
    error(text) {
      confirmation = undefined;
      message = clean(text);
      refresh();
    },
    dispose() { disposed = true; hide(); },
  };
}
