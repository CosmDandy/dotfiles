import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripVTControlCharacters as strip } from 'node:util';

async function harness(modules) {
  const load = path => import(pathToFileURL(join(modules, '@earendil-works', path)));
  const interactive = path => load(`pi-coding-agent/dist/modes/interactive/${path}.js`);
  const { Container, Spacer, TuiAltScreen, visibleWidth } = await load('pi-tui/dist/index.js');
  const { InteractiveMode } = await interactive('interactive-mode');
  const { VimTranscript } = await interactive('vim-transcript');
  const { createChatViewport } = await interactive('chat-viewport');
  const { loadThemeFromPath, setThemeInstance } = await interactive('theme/theme');
  const { loadExtensions } = await load('pi-coding-agent/dist/core/extensions/loader.js');
  const { createEventBus } = await load('pi-coding-agent/dist/core/event-bus.js');
  const path = fileURLToPath(new URL('../extensions/compact-tools.ts', import.meta.url));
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
    const update = async (part, type = part.type === 'text' ? 'text_delta' : 'toolcall_delta') => {
      message.content = Array.isArray(part) ? part : [part];
      await mode.handleEvent({ type: 'message_update', message,
        assistantMessageEvent: { type, partial: message, contentIndex: message.content.length - 1, delta: 'x' } });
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
    return { ui, mode, chat, term, stats, update, finish, draw, transcript, visibleWidth };
  };
}

const fixture = await harness(process.env.PI_TEST_MODULES);
const text = (value, phase) => ({ type: 'text', text: value, textSignature: phase && JSON.stringify({ v: 1, phase }) });
const tool = (name, value) => ({ type: 'toolCall', id: 'tool', name, arguments: name === 'bash' ? { command: value } : { code: value } });
const clean = ({ source, screen }) => assert.deepEqual(screen, source);
function changed({ source, screen }) {
  const diff = screen.filter((line, i) => line !== source[i]);
  assert.equal(diff.length, 1);
  return strip(diff[0]).trimEnd();
}

for (const appearance of ['dark', 'light']) test(`${appearance}: stream effects only decorate the visible edge`, async t => {
  const { ui, mode, term, chat, transcript, draw, update, finish, visibleWidth } = await fixture(appearance);
  t.after(() => ui.stop());
  const answer = 'Вывод 👩‍💻 界 é готов';
  const first = await update(text(answer));
  assert.ok(changed(first).endsWith(answer + '▏'));
  assert.doesNotMatch(chat.render(80).join(''), /▏/);
  assert.equal(ui.renderRequested, false);
  mode.streamEdge.at -= 125;
  const faded = draw();
  assert.equal(changed(faded), changed(first));
  assert.notDeepEqual(faded.screen, first.screen);
  mode.streamEdge.at -= 125;
  clean(draw());
  assert.match(changed(await update(text('Checking files', 'commentary'))), /Checking files [01{}<>%#:/]{3}$/);
  clean(await update(text('[link](https://example.invalid)')));
  assert.ok(changed(await update(text('Unicode 👩‍💻 界 é'))).endsWith('👩‍💻 界 é▏'));
  clean(await update(text('Thinking'), 'thinking_delta'));
  clean(await update([text('Previous', 'commentary'), text('\n')], 'text_delta'));
  transcript.setScrollbar('always');
  const withBar = changed(await update(text(answer)));
  assert.ok(withBar.includes(answer + '▏'));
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

for (const name of ['bash', 'codemode']) test(`${name}: Matrix stops before execution, never enters the command`, async t => {
  const { ui, chat, update, finish, stats, transcript, term, visibleWidth } = await fixture();
  t.after(() => ui.stop());
  const value = name === 'bash' ? 'git status -sb' : 'privateScript()';
  const part = tool(name, value);
  const before = stats.frames;
  const line = changed(await update(part));
  assert.equal(stats.frames, before + 1);
  if (name === 'bash') assert.match(line, /git status -sb [01{}<>%#:/]{3}$/);
  else assert.match(line, /codemode +[01{}<>%#:/]{3} +Preparing$/);
  assert.doesNotMatch(line, /privateScript/);
  assert.doesNotMatch(strip(chat.render(80).join('')), /[01{}<>%#:/]{3}/);
  transcript.setScrollbar('always');
  const withBar = changed(await update(part));
  assert.match(withBar, /[01{}<>%#:/]{3}.*[┃│]$/);
  assert.equal(visibleWidth(withBar), term.columns);
  for (const width of [1, 4, 17, 40, 80]) {
    term.columns = width;
    const { screen } = await update(part);
    assert.ok(screen.every(line => visibleWidth(line) <= width));
  }
  clean(await update(part, 'toolcall_end'));
  clean(await finish());
});

test('aborting drops the edge even without a toolcall_end', async t => {
  const { ui, mode, update, finish } = await fixture();
  t.after(() => ui.stop());
  changed(await update(tool('bash', 'git status')));
  clean(await finish('aborted'));
  assert.equal(mode.streamEdge, undefined);
});

const baseline = process.env.PI_STREAM_BASELINE_MODULES;
if (baseline) test('paired fullscreen stream frames', async t => {
  const before = await harness(baseline);
  const body = Array.from({ length: 300 }, (_, i) => i + ' **stream** ' + '0123456789 '.repeat(5)).join('\n\n');
  for (const kind of ['answer', 'commentary', 'bash', 'codemode', 'long']) {
    const pair = [await before(), await fixture()];
    const times = [[], []];
    try {
      for (let i = 0; i < 300; i++) {
        const value = 'abcdefghijklmno'.repeat(3).slice(0, i % 45 + 1);
        const part = kind === 'bash' || kind === 'codemode' ? tool(kind, 'printf ' + value)
          : text((kind === 'long' ? body : '') + value, kind === 'commentary' ? kind : undefined);
        const output = [];
        for (const index of i % 2 ? [0, 1] : [1, 0]) {
          const start = performance.now();
          output[index] = await pair[index].update(part);
          if (i >= 50) times[index].push((performance.now() - start) * 1000);
        }
        assert.deepEqual(output[0].source, output[1].source);
      }
      assert.equal(pair[0].stats.frames, pair[1].stats.frames);
      assert.equal(pair[0].stats.writes, pair[1].stats.writes);
      const report = times.map((samples, i) => {
        samples.sort((a, b) => a - b);
        return { medianUs: Math.round(samples[125]), p95Us: Math.round(samples[237]), ...pair[i].stats };
      });
      t.diagnostic(kind + ' before/after ' + JSON.stringify(report));
    } finally {
      for (const item of pair) item.ui.stop();
    }
  }
});
