import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripVTControlCharacters as strip } from 'node:util';

async function harness(modules, extensionPath) {
  const load = path => import(pathToFileURL(join(modules, '@earendil-works', path)));
  const interactive = path => load(`pi-coding-agent/dist/modes/interactive/${path}.js`);
  const { Container, Spacer, TuiAltScreen, visibleWidth } = await load('pi-tui/dist/index.js');
  const { InteractiveMode } = await interactive('interactive-mode');
  const { VimTranscript } = await interactive('vim-transcript');
  const { createChatViewport } = await interactive('chat-viewport');
  const { loadThemeFromPath, setThemeInstance } = await interactive('theme/theme');
  const { loadExtensions } = await load('pi-coding-agent/dist/core/extensions/loader.js');
  const { createEventBus } = await load('pi-coding-agent/dist/core/event-bus.js');
  const path = extensionPath ?? fileURLToPath(new URL('../extensions/compact-tools.ts', import.meta.url));
  const { extensions, errors } = await loadExtensions([path], process.cwd(), createEventBus());
  assert.deepEqual(errors, []);
  const resolve = extensions[0].toolRenderers[0];
  const noop = () => {};
  return async (appearance = 'dark', columns = 80) => {
    const themePath = fileURLToPath(new URL(`../themes/solarized-${appearance}.json`, import.meta.url));
    setThemeInstance(loadThemeFromPath(themePath, 'truecolor'));
    const stats = { bytes: 0, writes: 0, frames: 0 };
    const term = { columns, rows: 22, start: noop, stop: noop, hideCursor: noop, showCursor: noop,
      write(data) { stats.bytes += Buffer.byteLength(data); stats.writes++; } };
    const ui = new TuiAltScreen(term);
    const document = new Container(), editor = new Container();
    const { transcript, root } = createChatViewport({ document, editor, pendingMessages: new Container(),
      status: new Container(), footer: new Container() });
    const chat = new VimTranscript(() => transcript, () => document.getRenderedChildRow(chat),
      () => ui.requestRender(), noop, assert.fail);
    document.addChild(new Spacer(2));
    document.addChild(chat);
    const mode = Object.assign(Object.create(InteractiveMode.prototype), {
      ui, renderer: ui, chatContainer: chat, editorContainer: editor, fullscreenLayoutRoot: root,
      isInitialized: true, footer: { invalidate: noop }, programStatus: { handleEvent: noop },
      runtimeHost: { session: { sessionManager: { getCwd: process.cwd },
        settingsManager: { getShowImages: () => false, getImageWidthCells: () => 60 } } },
      outputPad: 1, toolOutputExpanded: false, pendingTools: new Map(),
      getMarkdownThemeWithSettings: noop, getMarkdownTransformers: () => [],
      getRegisteredToolDefinition: name => resolve(name, noop), maybeShowThinkingDropNotice: noop,
      maybeShowCacheMissNotice: noop, maybeSuggestBugReport: noop, maybeShowInstallChangeWarning: noop,
    });
    mode.mountInteractiveTui(ui, []);
    const decorate = ui.decorateFrame;
    let source, screen;
    ui.decorateFrame = (lines, layout) => {
      stats.frames++;
      source = [...lines];
      decorate(lines, layout);
      screen = [...lines];
    };
    const draw = () => {
      ui.renderNow();
      return { source, screen };
    };
    const message = { role: 'assistant', content: [], stopReason: 'stop' };
    const update = async (part, type = part.type === 'text' ? 'text_delta' : 'toolcall_delta', delta = part.text ?? 'x') => {
      message.content = Array.isArray(part) ? part : [part];
      await mode.handleEvent({ type: 'message_update', message,
        assistantMessageEvent: { type, partial: message, contentIndex: message.content.length - 1, delta } });
      return draw();
    };
    const finish = async (reason = 'stop') => {
      message.stopReason = reason;
      await mode.handleEvent({ type: 'message_end', message });
      return draw();
    };
    ui.start();
    await mode.handleEvent({ type: 'message_start', message });
    draw();
    const emit = async type => {
      for (const handle of extensions[0].handlers.get(type) ?? []) {
        await handle({ type }, { mode: 'tui', ui: { setWidget: noop }, sessionManager: {
          getEntries: () => [], getBranch: () => [], getSessionId: () => 'stream-test', getSessionFile: noop,
        } });
      }
    };
    return { ui, mode, chat, term, stats, update, finish, draw, transcript, visibleWidth, emit };
  };
}

const fixture = await harness(process.env.PI_TEST_MODULES);
const text = (value, phase) => ({ type: 'text', text: value, textSignature: phase && JSON.stringify({ v: 1, phase }) });
const tool = (name, value) => ({ type: 'toolCall', id: 'tool', name, arguments: name === 'bash' ? { command: value } : { code: value } });
const clean = ({ source, screen }) => assert.deepEqual(screen, source);
function changed({ source, screen }) {
  const diff = screen.filter((line, i) => line !== source[i]);
  assert.equal(diff.length, 1);
  assert.deepEqual(screen.map(strip), source.map(strip));
  return strip(diff[0]).trimEnd();
}

for (const appearance of ['dark', 'light']) test(`${appearance}: stream effects only decorate the visible edge`, async t => {
  const { ui, mode, term, chat, transcript, draw, update, finish, visibleWidth } = await fixture(appearance);
  t.after(() => ui.stop());
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const answer = 'Вывод 👩‍💻 界 é готов';
  const first = await update(text(answer));
  assert.ok(changed(first).endsWith(answer));
  assert.doesNotMatch(chat.render(80).join(''), /▏/);
  assert.equal(ui.renderRequested, false);
  now += 165;
  const faded = draw();
  assert.equal(changed(faded), changed(first));
  assert.notDeepEqual(faded.screen, first.screen);
  now += 300;
  clean(draw());
  assert.ok(changed(await update(text('Checking files', 'commentary'))).endsWith('Checking files'));
  clean(await update(text('[link](https://example.invalid)')));
  assert.ok(changed(await update(text('Unicode 👩‍💻 界 é'))).endsWith('👩‍💻 界 é'));
  clean(await update(text('Thinking'), 'thinking_delta'));
  clean(await update([text('Previous', 'commentary'), text('\n')], 'text_delta'));
  transcript.setScrollbar('always');
  const withBar = changed(await update(text(answer)));
  assert.ok(withBar.includes(answer));
  assert.match(withBar, /[┃│]$/);
  assert.equal(visibleWidth(withBar), term.columns);
  transcript.setScrollbar('hidden');
  ui.selectionPressActive = true;
  clean(await update(text(answer)));
  ui.selectionPressActive = false;
  await update(text('Paragraph\n\n'.repeat(30) + answer));
  transcript.scrollTo(0, { disableFollow: true });
  clean(draw());
  transcript.scrollToEnd();
  for (const width of [1, 4, 17, 40, 80]) {
    term.columns = width;
    const { source, screen } = await update(text(answer));
    if (width === 1) clean({ source, screen });
    assert.ok(ui.previousScreen.every(line => visibleWidth(line) <= width));
  }
  clean(await finish());
  assert.equal(mode.streamEdge, undefined);
});

test('a newline never relights settled prose', async t => {
  const { ui, update } = await fixture();
  t.after(() => ui.stop());
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  changed(await update(text('settled')));
  now += 500;
  const next = await update(text('settled\nnew'), 'text_delta', '\nnew');
  assert.ok(changed(next).endsWith('new'));
  assert.ok(next.screen.some(line => strip(line).trim() === 'settled'));
});

test('new prose fades independently across a wrap and preserves markdown', async t => {
  const { ui, update, draw } = await fixture('dark', 33);
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.after(() => ui.stop());
  const body = 'a slightly longer fragment that wraps twice';
  const wrapped = await update(text(body));
  assert.deepEqual(wrapped.screen.map(strip), wrapped.source.map(strip));
  assert.equal(wrapped.screen.filter((line, i) => line !== wrapped.source[i]).length, 2);
  now += 330;
  const next = await update(text(body + ' here'), 'text_delta', ' here');
  assert.deepEqual(next.screen.map(strip), next.source.map(strip));
  now += 130;
  const after = draw();
  assert.ok(changed(after).endsWith(' here'));
  const line = after.screen.find(s => strip(s).trimEnd().endsWith(' here'));
  assert.ok(line.includes('wraps twice'));
  now += 500;
  clean(await update(text(body + ' here  '), 'text_delta', '  '));
  clean(await update(text('## Heading')));
  clean(await update(text('Only `code`')));
  const mixed = await update(text('**Bold** then normal'));
  assert.ok(changed(mixed).endsWith('Bold then normal'));
});

for (const name of ['bash', 'codemode']) test(`${name}: only the tool renderer paints the command`, async t => {
  const { ui, emit, draw, update, finish, stats, transcript, term, visibleWidth } = await fixture();
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const timers = new Set();
  t.mock.method(globalThis, 'setInterval', tick => {
    const timer = { tick, unref() {} };
    timers.add(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearInterval', timer => timers.delete(timer));
  t.after(async () => { await emit('session_shutdown'); ui.stop(); });
  await emit('session_start');
  await emit('agent_start');
  const value = name === 'bash' ? 'git status -sb' : 'privateScript()';
  const part = tool(name, value);
  const before = stats.frames;
  const frame = await update(part);
  clean(frame);
  const line = frame.screen.map(strip).join('').trimEnd();
  assert.equal(stats.frames, before + 1);
  if (name === 'bash') assert.match(line, /git status -sb$/);
  else assert.match(line, /codemode +Preparing$/);
  assert.doesNotMatch(line, /privateScript|▏|[01{}<>%#:/]{3}/);
  now += 120;
  for (const timer of timers) timer.tick();
  assert.equal(ui.renderRequested, true);
  const ticked = draw();
  clean(ticked);
  assert.deepEqual(ticked.screen.map(strip), frame.screen.map(strip));
  assert.notDeepEqual(ticked.screen, frame.screen);
  transcript.setScrollbar('always');
  const bar = await update(part);
  clean(bar);
  const withBar = bar.screen.map(strip).find(line => line.includes(name === 'bash' ? 'shell' : 'codemode'));
  assert.match(withBar, /[┃│]$/);
  assert.equal(visibleWidth(withBar), term.columns);
  for (const width of [1, 4, 17, 40, 80]) {
    term.columns = width;
    const { screen } = await update(part);
    assert.ok(screen.every(line => visibleWidth(line) <= width));
  }
  clean(await update(part, 'toolcall_end'));
  clean(await finish());
});

test('aborting drops the glow even without text_end', async t => {
  const { ui, mode, update, finish } = await fixture();
  t.after(() => ui.stop());
  changed(await update(text('Working')));
  clean(await finish('aborted'));
  assert.equal(mode.streamEdge, undefined);
});

const baseline = process.env.PI_STREAM_BASELINE_MODULES;
if (baseline) test('paired fullscreen stream frames', async t => {
  const before = await harness(baseline, process.env.PI_STREAM_BASELINE_EXTENSION);
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(Date, 'now', () => now);
  const body = Array.from({ length: 300 }, (_, i) => i + ' **stream** ' + '0123456789 '.repeat(5)).join('\n\n');
  for (const kind of ['answer', 'commentary', 'bash', 'codemode', 'long']) {
    const pair = [await before(), await fixture()];
    const times = [[], []];
    try {
      for (const item of pair) {
        await item.emit('session_start');
        await item.emit('agent_start');
      }
      for (let i = 0; i < 300; i++) {
        now += 48;
        const value = 'abcdefghijklmno'.repeat(3).slice(0, i % 45 + 1);
        const part = kind === 'bash' || kind === 'codemode' ? tool(kind, 'printf ' + value)
          : text((kind === 'long' ? body : '') + value, kind === 'commentary' ? kind : undefined);
        const output = [];
        for (const index of i % 2 ? [0, 1] : [1, 0]) {
          const start = process.hrtime.bigint();
          output[index] = await pair[index].update(part, undefined, value.at(-1));
          if (i >= 50) times[index].push(Number(process.hrtime.bigint() - start) / 1000);
        }
        assert.deepEqual(output[0].source.map(strip), output[1].source.map(strip));
      }
      assert.equal(pair[0].stats.frames, pair[1].stats.frames);
      assert.equal(pair[0].stats.writes, pair[1].stats.writes);
      const report = times.map((samples, i) => {
        samples.sort((a, b) => a - b);
        return { medianUs: Math.round(samples[125]), p95Us: Math.round(samples[237]), ...pair[i].stats };
      });
      t.diagnostic(kind + ' before/after ' + JSON.stringify(report));
    } finally {
      for (const item of pair) {
        await item.emit('session_shutdown');
        item.ui.stop();
      }
    }
  }
});
