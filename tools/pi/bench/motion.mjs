import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mock } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as absolute } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripVTControlCharacters as strip } from 'node:util';

const dir = absolute(process.argv[2] ?? fileURLToPath(new URL('../', import.meta.url)));
const duration = Number(process.argv[3] ?? 1800);
const home = mkdtempSync(join(tmpdir(), 'pi-motion-'));
delete process.env.TMUX;
delete process.env.TMUX_PANE;
process.env.HOME = home;
const bin = join(home, '.pi/agent/bin');
mkdirSync(bin, { recursive: true });
symlinkSync(process.env.PI_TEST_STATUSLINE, join(bin, 'solarized-statusline'));
const load = name => import(pathToFileURL(join(process.env.PI_TEST_MODULES, '@earendil-works', name + '.js')));
const agent = name => load('pi-coding-agent/dist/' + name);
const interactive = name => agent('modes/interactive/' + name);
const { Container, TuiAltScreen } = await load('pi-tui/dist/index');
const { createEventBus } = await agent('core/event-bus');
const { loadExtensions } = await agent('core/extensions/loader');
const { KeybindingsManager } = await agent('core/keybindings');
const { createChatViewport } = await interactive('chat-viewport');
const { createInteractiveTuiReference } = await interactive('tui-renderer');
const { AssistantMessageComponent } = await interactive('components/assistant-message');
const { ToolExecutionComponent } = await interactive('components/tool-execution');
const { VimTranscript } = await interactive('vim-transcript');
const themes = await interactive('theme/theme');
const theme = themes.loadThemeFromPath(join(dir, 'themes/solarized-dark.json'), 'truecolor');
themes.setThemeInstance(theme);
const keys = KeybindingsManager.create(dir);
const events = createEventBus();
const execFile = childProcess.execFile;
let visible = true, checkPane, hidden;
mock.method(childProcess, 'execFile', (file, ...args) => {
  if (file !== 'tmux') return execFile(file, ...args);
  args.at(-1)(null, visible ? '@1\n@1 0 %1' : '@1\n@2 0 %2');
});
syncBuiltinESMExports();
const interval = globalThis.setInterval;
mock.method(globalThis, 'setInterval', (tick, ms, ...args) => {
  if (ms === 2000) checkPane = tick;
  return interval(tick, ms, ...args);
});
events.on('dotfiles:pane-hidden', value => { hidden = value; });
const loaded = await loadExtensions(['compact-tools', 'solarized-status'].map(name => join(dir, 'extensions', name + '.ts')), home, events);
assert.deepEqual(loaded.errors, []);
loaded.runtime.getThinkingLevel = () => 'medium';
loaded.runtime.getSettings = () => ({ compaction: { enabled: true } });
const resolve = loaded.extensions.flatMap(e => e.toolRenderers)[0];
const noop = () => {};
const percentile = (samples, p) => samples.length ? +samples.sort((a, b) => a - b)[Math.floor(p * samples.length)].toFixed(2) : null;

async function run(kind) {
  let bytes = 0, writes = 0, frames = 0, documents = 0, input, editor, keyAt;
  const gaps = [], latencies = [], dispatch = [];
  let previous, typed = '';
  const iconColors = new Set();
  const term = { columns: 112, rows: 36, start(fn) { input = fn; }, stop: noop, hideCursor: noop, showCursor: noop,
    write(data) {
      writes++;
      bytes += Buffer.byteLength(data);
      if (kind === 'copy') {
        const color = data.match(/\x1b\[38;[\d;]+m⧉/)?.[0];
        if (color) iconColors.add(color);
      }
      if (keyAt !== undefined && data.includes(typed.at(-1))) {
        latencies.push(performance.now() - keyAt);
        keyAt = undefined;
      }
    } };
  const screen = new TuiAltScreen(term, false, undefined, { copySelection: async () => true });
  const ui = createInteractiveTuiReference(() => screen);
  const document = new Container(), dock = new Container(), footer = new Container();
  const { root, transcript } = createChatViewport({ document, editor: dock, pendingMessages: new Container(), status: new Container(), footer });
  const chat = new VimTranscript(() => transcript, () => document.getRenderedChildRow(chat), () => ui.requestRender(), noop, assert.fail);
  document.addChild(chat);
  chat.motionScreen = screen;
  const render = document.render.bind(document);
  document.render = w => { documents++; return render(w); };
  screen.setLayoutRoot(root);
  screen.decorateFrame = () => {
    if (screen.motionClock?.onViewport) chat.updateMotionViewport(screen.motionClock.onViewport);
  };
  const draw = screen.doRender.bind(screen);
  screen.doRender = () => {
    const now = performance.now();
    if (previous !== undefined) gaps.push(now - previous);
    previous = now;
    frames++;
    draw();
  };
  const ctx = { mode: 'tui', cwd: home, getContextUsage: () => ({ percent: 5, contextWindow: 100000 }), hasPendingMessages: () => false,
    model: { provider: 'fixture', id: 'local', name: 'Local', contextWindow: 100000 },
    sessionManager: { getEntries: () => [], getBranch: () => [], getSessionId: () => 'bench', getSessionFile: noop, getSessionName: noop },
    ui: { theme, setHiddenThinkingLabel: noop, setWorkingVisible: noop, setWidget: (_, factory) => factory(ui),
      setFooter: factory => footer.addChild(factory(ui, theme, { getExtensionStatuses: () => new Map() })),
      setEditorComponent(factory) { editor = factory(ui, themes.getEditorTheme(), keys); editor.setPaddingX(0); dock.addChild(editor); } } };
  const emit = async (type, data = {}) => {
    for (const ext of loaded.extensions) for (const handle of ext.handlers.get(type) ?? []) await handle({ type, ...data }, ctx);
  };
  let historyRenders = 0;
  const reply = text => {
    const message = new AssistantMessageComponent({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] });
    const draw = message.render.bind(message);
    message.render = width => { historyRenders++; return draw(width); };
    chat.addChild(message);
  };
  for (let i = 0; i < 300; i++) reply('Previous **answer** ' + i + ': example text.');
  const tool = async (name, args, result) => {
    const toolCallId = name;
    const card = new ToolExecutionComponent(name, toolCallId, args, { outputPad: 1, showImages: false }, resolve(name, noop), ui, home);
    chat.addChild(card);
    card.setArgsComplete();
    await emit('tool_execution_start', { toolName: name, toolCallId, args });
    card.markExecutionStarted();
    if (result) card.updateResult({ content: [], details: result }, true);
    return card;
  };
  try {
    if (kind === 'hidden') {
      process.env.TMUX = 'fixture';
      process.env.TMUX_PANE = '%1';
    }
    await emit('session_start');
    ui.setFocus(editor);
    ui.start();
    ui.renderNow();
    if (!['idle', 'copy'].includes(kind)) await emit('agent_start');
    if (!['idle', 'copy', 'wait'].includes(kind)) await tool('bash', { command: 'git status --short' });
    if (['mixed', 'typing', 'away', 'hidden'].includes(kind)) {
      await sleep(12);
      const args = { command: 'rg -n sample src' };
      const calls = [{ name: 'bash', id: 'one', status: 'running', args: JSON.stringify(args) }];
      const cm = await tool('codemode', { code: 'await tools.bash({ command: "rg -n sample src" })' }, { calls });
      cm.setExpanded(true);
      await sleep(9);
      const tasks = ['reviewer', 'scout'].map(agent => ({ agent }));
      await tool('subagent', { tasks }, { results: tasks.map((task, index) => ({ ...task, index, progress: { status: 'running', tokens: 101 } })) });
    }
    if (kind === 'copy') reply(['```js', ...Array.from({ length: 18 }, (_, i) => `const x${i} = ${i};`), '```'].join('\n'));
    ui.renderNow();
    if (kind === 'away') transcript.scrollTo(0, { disableFollow: true });
    if (kind === 'hidden') {
      visible = false;
      checkPane();
      assert.equal(hidden, true);
    }
    await sleep(500);
    const rows = screen.getScreenLines().map(strip);
    if (['mixed', 'typing'].includes(kind)) for (const word of ['git status', 'rg -n', 'scout']) assert.ok(rows.some(s => s.includes(word)), word);
    if (kind === 'away') assert.ok(!rows.some(s => s.includes('git status')));
    frames = writes = bytes = documents = historyRenders = 0;
    gaps.length = 0;
    previous = undefined;
    const cpu = process.cpuUsage();
    const start = performance.now();
    if (kind === 'copy') {
      const y = rows.findIndex(s => s.includes('╰─ ⧉'));
      assert.ok(y > 0);
      for (const release of [false, true]) screen.handleSelectionMouseEvent({ x: 4, y, button: 0, release });
      await Promise.resolve();
      assert.ok(screen.codeWave);
    }
    if (kind === 'typing') {
      for (let offset = 13; offset < duration - 40; offset += 43) {
        const due = start + offset;
        await sleep(Math.max(0, due - performance.now()));
        assert.equal(keyAt, undefined);
        dispatch.push(Math.max(0, performance.now() - due));
        keyAt = performance.now();
        const key = String.fromCharCode(0x3b1 + dispatch.length);
        typed += key;
        input(key);
      }
    }
    await sleep(Math.max(0, start + duration - performance.now()));
    const ms = performance.now() - start;
    const usage = process.cpuUsage(cpu);
    if (kind === 'typing') {
      assert.equal(latencies.length, dispatch.length);
      assert.equal(editor.getText(), typed);
    }
    if (kind === 'idle') assert.equal(frames, 0);
    if (screen.motionClock && kind === 'hidden') assert.equal(frames, 0);
    if (screen.motionClock && ['shell', 'mixed', 'typing'].includes(kind)) assert.equal(historyRenders, 0);
    if (screen.motionClock && ['away', 'wait'].includes(kind)) assert.equal(documents, 0);
    if (kind === 'copy' && duration >= 1300) assert.ok(iconColors.size > 1, 'the copy icon pulses');
    if (kind === 'mixed' || kind === 'shell') {
      assert.ok(documents > 0 && writes > 0);
      assert.ok(screen.getScreenLines().some(line => strip(line).includes('git status')));
    }
    console.log(JSON.stringify({ kind, ms: Math.round(ms), cpuPercent: +((usage.user + usage.system) / (ms * 10)).toFixed(2), frames, documents, historyRenders,
      fps: +(frames * 1000 / ms).toFixed(1), writes, bytes, p50: percentile(gaps, 0.5), p95: percentile(gaps, 0.95), keys: latencies.length,
      keyP95: percentile(latencies, 0.95), dispatchP95: percentile(dispatch, 0.95) }));
    if (kind === 'hidden' || kind === 'away') {
      if (kind === 'hidden') {
        visible = true;
        checkPane();
        assert.equal(hidden, false);
      } else transcript.scrollToEnd();
      const before = documents;
      await sleep(230);
      assert.ok(documents > before + 1, 'visible tools resume');
      assert.ok(screen.getScreenLines().some(line => strip(line).includes('git status')));
    }
  } finally {
    await emit('session_shutdown');
    delete process.env.TMUX;
    delete process.env.TMUX_PANE;
    ui.stop();
  }
}

try {
  for (const kind of (process.argv[4] ?? 'idle,wait,shell,mixed,typing,copy,away,hidden').split(',')) await run(kind);
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(home, { recursive: true, force: true });
}
