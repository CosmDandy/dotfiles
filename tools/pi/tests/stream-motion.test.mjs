import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripVTControlCharacters as strip } from 'node:util';

async function harness(modules, extensionPath) {
  const load = path => import(pathToFileURL(join(modules, '@earendil-works', path)));
  const interactive = path => load(`pi-coding-agent/dist/modes/interactive/${path}.js`);
  const { Container, Spacer, TuiAltScreen, visibleWidth, setCapabilityOverrides } = await load('pi-tui/dist/index.js');
  setCapabilityOverrides({ trueColor: true, hyperlinks: true });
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
  return async (appearance = 'dark', columns = 80, reports = false) => {
    const themePath = fileURLToPath(new URL(`../themes/solarized-${appearance}.json`, import.meta.url));
    const theme = loadThemeFromPath(themePath, 'truecolor');
    setThemeInstance(theme);
    const transformers = [];
    if (reports) {
      const status = fileURLToPath(new URL('../extensions/solarized-status.ts', import.meta.url));
      const loaded = await loadExtensions([status], process.cwd(), createEventBus());
      assert.deepEqual(loaded.errors, []);
      const ext = loaded.extensions[0];
      for (const handle of ext.handlers.get('session_start')) await handle({}, { mode: 'rpc', ui: { theme } });
      transformers.push(ext.markdownTransformer.transformer);
    }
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
      getMarkdownThemeWithSettings: noop, getMarkdownTransformers: () => transformers,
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
        await handle({ type }, { mode: 'tui', ui: { setWidget: (_, factory) => factory(ui) }, sessionManager: {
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
const peakInk = (appearance, answer = false) => appearance === 'dark' ? '\x1b[38;2;135;231;195m'
  : answer ? '\x1b[38;2;0;58;52m' : '\x1b[38;2;0;76;68m';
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
  assert.ok(ui.motionClock.timer, 'the visible tail fades even when the stream stalls');
  assert.ok(changed(first).endsWith(answer));
  assert.ok(first.screen.some(line => line.includes(peakInk(appearance, true))), 'the answer edge has its own contrast peak');
  assert.doesNotMatch(chat.render(80).join(''), /▏/);
  assert.equal(ui.renderRequested, false);
  now += 165;
  const faded = draw();
  assert.equal(changed(faded), changed(first));
  assert.notDeepEqual(faded.screen, first.screen);
  now += 300;
  clean(draw());
  const comment = await update(text('Checking files', 'commentary'));
  assert.ok(changed(comment).endsWith('Checking files'));
  assert.ok(comment.screen.some(line => line.includes(peakInk(appearance))));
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

for (const appearance of ['dark', 'light']) {
  test(appearance + ': code wave lands only on the copied block and leaves the gutter clean', async t => {
    const { ui, term, transcript, update, finish, draw, visibleWidth, chat } = await fixture(appearance, 48);
    t.after(() => ui.stop());
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    transcript.setScrollbar('always');
    const code = 'const a = 123;\nconsole.log(a);';
    const fence = String.fromCharCode(96).repeat(3);
    const block = [fence + 'js', code, fence].join('\n');
    await update(text(block + '\n\n' + block));
    await finish();
    const frame = () => { draw(); return ui.getScreenLines(); };
    const idle = frame();
    const rows = idle.map(strip);
    const head = rows.findLastIndex(line => line.includes('╭─ js'));
    const foot = rows.findLastIndex(line => line.includes('╰─ ⧉'));
    assert.ok(head > 0 && foot === head + 3);
    assert.equal(rows.filter(line => line.includes('⧉')).length, 2);
    const rail = rows[head].indexOf('╭');
    const content = rail + 3;
    const blockRows = rows.slice(head, foot + 1).map(line => line.slice(rail).replace(/[┃│█]$/, '').trimEnd());
    assert.deepEqual(blockRows, ['╭─ js', '   const a = 123;', '   console.log(a);', '╰─ ⧉']);
    assert.ok(!chat.render(47).join('').includes('⧉'));
    assert.doesNotMatch(idle[head + 1], /\x1b\[48;/);
    assert.ok(new Set(idle[head + 1].match(/\x1b\[38;[\d;]+m/g)).size > 1);
    const click = async (y, x = content) => {
      for (const release of [false, true]) ui.handleSelectionMouseEvent({ button: 0, x, y, release });
      await Promise.resolve();
      return frame();
    };
    const flashes = [];
    ui.flash = s => flashes.push(s);
    ui.copySelection = async s => { assert.equal(s, code); return true; };
    const first = await click(foot);
    assert.notEqual(first[head], idle[head]);
    assert.deepEqual(first.map(strip), rows);
    assert.equal(ui.hasActiveSelection(), false);
    const tint = (line, glyph = '│') => line.split(glyph)[0].match(/\x1b\[38;2;[\d;]+m/g)?.at(-1);
    const peak = tint(first[head], '─');
    assert.equal(peak, peakInk(appearance));
    assert.notEqual(peak, tint(idle[head], '─'), 'the upper dash lights first');
    assert.notEqual(peak, tint(first[head], '╭'));
    assert.equal(tint(first[head], 'js'), tint(idle[head], 'js'));
    const icon = lines => {
      assert.equal(strip(lines[foot]), rows[foot]);
      return tint(lines[foot], '⧉');
    };
    assert.notEqual(icon(first), icon(idle), 'the icon responds on the first frame');
    assert.notEqual(icon(first), peak);
    now = 30;
    const turn = frame();
    assert.equal(tint(turn[head], '╭'), peak);
    assert.notEqual(tint(turn[head], '─'), peak);
    now = 70;
    const upper = frame();
    now = 110;
    const lower = frame();
    assert.equal(lower[head], idle[head]);
    for (const wave of [upper, lower]) {
      assert.deepEqual(wave.slice(0, head), idle.slice(0, head));
      assert.equal(strip(wave[head]), rows[head]);
      for (const i of [head + 1, head + 2]) {
        assert.equal(strip(wave[i]), rows[i].slice(0, rail) + '│' + rows[i].slice(rail + 1));
      }
      assert.ok(wave.every(line => visibleWidth(line) <= term.columns));
    }
    assert.notEqual(tint(upper[head + 1]), tint(upper[head + 2]));
    assert.equal(tint(upper[head + 1]), tint(lower[head + 2]));
    assert.equal(tint(upper[head + 2]), tint(lower[head + 1]));
    now = 150;
    const bend = frame();
    assert.equal(tint(bend[foot], '╰'), peak);
    assert.notEqual(tint(bend[foot], '─'), peak);
    now = 180;
    const end = frame();
    assert.equal(tint(end[foot], '─'), peak, 'the lower dash lights last');
    assert.notEqual(tint(end[foot], '╰'), peak);
    assert.notEqual(icon(lower), icon(first));
    assert.notEqual(icon(end), peak);
    now = 210;
    assert.equal(icon(frame()), peak, 'the same wave lights the copy icon');
    let previous = peak;
    for (now of [270, 320, 380]) {
      const fading = frame();
      assert.deepEqual(fading.slice(0, foot), idle.slice(0, foot));
      const color = icon(fading);
      assert.notEqual(color, previous);
      assert.notEqual(color, icon(idle));
      previous = color;
    }
    now = 420;
    assert.deepEqual(frame(), idle);
    assert.equal(ui.codeWave, undefined);
    assert.deepEqual(flashes, []);
    ui.copySelection = async () => 'Unavailable';
    assert.deepEqual(await click(head + 1), idle);
    assert.deepEqual(flashes, ['Unavailable']);
    let resolve;
    ui.copySelection = () => new Promise(done => { resolve = done; });
    assert.deepEqual(await click(head), idle, 'no feedback before the clipboard confirms success');
    ui.resetTextSelection();
    resolve(true);
    await Promise.resolve();
    assert.deepEqual(frame(), idle);
    ui.copySelection = async () => true;
    await click(head + 2);
    term.columns = 14;
    now += 210;
    const narrow = frame();
    assert.ok(narrow.every(line => visibleWidth(line) <= term.columns));
    for (const line of narrow.filter(line => line.includes('⧉'))) assert.equal(tint(line, '⧉'), icon(idle));
    assert.equal(ui.codeWave, undefined);
  });

  test(appearance + ': the open bracket keeps wrapped code aligned even with zero padding', async t => {
    const { ui, mode, draw, update, finish, visibleWidth, term } = await fixture(appearance, 15);
    t.after(() => ui.stop());
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    mode.streamingComponent.setOutputPad(0);
    const fence = String.fromCharCode(96).repeat(3);
    const code = '界example👩‍💻abcdefghijklmn';
    await update(text([fence, code, fence].join('\n')));
    await finish();
    const idle = ui.getScreenLines().map(strip);
    const head = idle.findIndex(line => line.startsWith('╭─'));
    const foot = idle.findIndex(line => line.startsWith('╰─ ⧉'));
    assert.ok(head >= 0 && foot > head + 2);
    assert.equal(idle.slice(head + 1, foot).map(s => s.trim()).join(''), code);
    ui.copySelection = async source => { assert.equal(source, code); return true; };
    for (const release of [false, true]) ui.handleSelectionMouseEvent({ button: 0, x: 0, y: head, release });
    await Promise.resolve();
    now = 210;
    draw();
    const lit = ui.getScreenLines().map(strip);
    for (let row = head + 1; row < foot; row++) {
      assert.ok(idle[row].startsWith('   '));
      assert.equal(lit[row], '│' + idle[row].slice(1));
    }
    for (const width of [4, 6, 9, 15, 80]) {
      term.columns = width;
      draw();
      assert.ok(ui.getScreenLines().every(line => visibleWidth(line) <= width));
    }
  });

  test(appearance + ': the wave traverses the visible rows even when both corners are offscreen', async t => {
    const { ui, transcript, draw, update, finish } = await fixture(appearance);
    t.after(() => ui.stop());
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const fence = String.fromCharCode(96).repeat(3);
    const code = Array.from({ length: 300 }, (_, i) => 'echo ' + i).join('\n');
    await update(text([fence + 'sh', code, fence].join('\n')));
    await finish();
    transcript.scrollTo(55, { disableFollow: true });
    draw();
    const idle = ui.getScreenLines();
    assert.ok(idle.every(line => !line.includes('╭') && !line.includes('╰')));
    ui.copySelection = async source => { assert.equal(source, code); return true; };
    for (const release of [false, true]) ui.handleSelectionMouseEvent({ button: 0, x: 5, y: 5, release });
    await Promise.resolve();
    const at = ms => { now = ms; draw(); return ui.getScreenLines(); };
    const first = at(60);
    const middle = at(90);
    const last = at(120);
    assert.notEqual(first[5], middle[5]);
    assert.notEqual(middle[16], last[16]);
    assert.deepEqual(first.map(strip), last.map(strip));
    assert.deepEqual(at(260), idle);
  });

  test(appearance + ': commentary light stays on the last four margin cells', async t => {
    const { ui, update, draw, finish, chat } = await fixture(appearance);
    t.after(() => ui.stop());
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const part = text('one\ntwo\nthree\nfour\nfive\nsix', 'commentary');
    const start = await update(part);
    const original = [...chat.render(80)];
    const lit = frame => frame.screen.filter((line, i) => line !== frame.source[i]);
    assert.deepEqual(start.screen.map(strip), start.source.map(strip));
    assert.deepEqual(lit(start).map(line => strip(line).trim()), ['┃three', '┃four', '┃five', '┃six']);
    const bar = line => line.match(/\x1b\[38;2;[\d;]+m┃/u)?.[0];
    assert.equal(new Set(lit(start).map(bar)).size, 4);
    now = 260;
    const dim = draw();
    assert.notEqual(bar(lit(dim).at(-1)), bar(lit(start).at(-1)));
    assert.deepEqual(chat.render(80), original);
    now = 520;
    clean(draw());
    clean(await finish());
  });

  test(appearance + ': copying keeps the sweep and wrapped label fade in sync', async t => {
    const { ui, mode, chat, draw, update, finish, term } = await fixture(appearance, 18, true);
    t.after(() => ui.stop());
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    mode.streamingComponent.afterTools = true;
    const part = text('**✔ Done with this unusually long label**\n\nBody', 'final_answer');
    await update(part);
    now = 120;
    const marked = await finish();
    const rows = marked.source.map(strip).map(line => line.trim());
    const divider = rows.findIndex(line => line.startsWith('─'));
    const wrapped = rows.indexOf('unusually long');
    assert.ok(divider >= 0 && wrapped > divider);
    assert.notEqual(marked.screen[wrapped], marked.source[wrapped]);
    assert.equal(marked.screen[rows.indexOf('Body')], marked.source[rows.indexOf('Body')]);
    assert.equal(chat.pulseReply(part.text), true);
    const copy = draw();
    assert.equal(copy.screen[divider], marked.screen[divider]);
    assert.notEqual(copy.screen[wrapped], marked.screen[wrapped]);
    assert.deepEqual(copy.screen.map(strip), marked.source.map(strip));
    now += 420;
    const fading = draw();
    assert.notEqual(fading.screen[divider], marked.source[divider]);
    assert.notEqual(fading.screen[wrapped], marked.source[wrapped]);
    term.rows = 6;
    const clipped = draw();
    assert.ok(!clipped.source.some(line => line.includes('✔')));
    assert.ok(clipped.screen.some((line, i) => line.includes('label') && line !== clipped.source[i]));
    now = 700;
    clean(draw());
  });

  test(appearance + ': copy tints combined foreground codes without changing other attributes', async t => {
    const { ui } = await fixture(appearance);
    t.after(() => { ui.stop(); assert.equal(ui.motionClock.timer, undefined); });
    t.mock.method(performance, 'now', () => 0);
    for (const fg of ['38;2;133;153;0', '38;5;64']) {
      const styled = '\x1b[1;4;' + fg + ';48;2;38;5;64mtext\x1b[0m';
      const lit = ui.paintCopied(styled, 0);
      assert.notEqual(lit, styled);
      if (fg.startsWith('38;2;')) assert.equal(Number(lit.split(';')[4]) > 133, appearance === 'dark');
      assert.match(lit, /^\x1b\[1;4;38;[\d;]+;48;2;38;5;64mtext\x1b\[0m$/);
      assert.equal(ui.paintCopied(styled, -420), styled);
    }
    const bg = '\x1b[48;2;38;5;64mtext\x1b[0m';
    assert.equal(ui.paintCopied(bg, 0), bg);
    assert.ok(ui.motionClock.timer);
  });

  test(appearance + ': the divider sweeps once and report labels settle without dimming prose', async t => {
    const { ui, mode, draw, update, finish, chat, term, visibleWidth } = await fixture(appearance, 80, true);
    t.after(() => ui.stop());
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    mode.streamingComponent.afterTools = true;
    const labels = ['✔ Done', '✘ Failed', '! Found', '? Decide', '» Act'];
    const part = text(labels.map(label => '**' + label + '**').join('\n\n') + '\n\nBody', 'final_answer');
    const first = await update(part);
    const divider = frame => frame.screen.find(line => /^─+$/.test(strip(line).trim()));
    const position = frame => strip(divider(frame).split(/\x1b\[38;/)[1]).split('m').at(-1).length;
    assert.deepEqual(first.screen.map(strip), first.source.map(strip));
    now = 310;
    const middle = await update(part);
    assert.ok(position(middle) > position(first));
    now = 700;
    clean(draw());
    const marked = await finish();
    assert.deepEqual(marked.screen.map(strip), marked.source.map(strip));
    const changedLabels = frame => frame.screen.filter((line, i) => line !== frame.source[i]).map(line => strip(line).trim());
    assert.deepEqual(changedLabels(marked), labels);
    now += 270;
    const fading = draw();
    assert.deepEqual(changedLabels(fading), labels);
    assert.notDeepEqual(fading.screen, marked.screen);
    now += 270;
    clean(draw());
    assert.equal(chat.pulseReply('not the copied message'), false);
    assert.equal(chat.pulseReply(part.text), true);
    const copied = draw();
    assert.notDeepEqual(copied.screen, copied.source);
    assert.deepEqual(copied.screen.map(strip), copied.source.map(strip));
    assert.equal(divider(copied), divider(marked));
    now += 420;
    clean(draw());
    for (const width of [1, 16, 38, 80]) {
      term.columns = width;
      clean(draw());
      assert.ok(ui.previousScreen.every(line => visibleWidth(line) <= width));
    }
  });
}

function compaction(mode, summary = 'First **line**\n\nSecond 🌍 [link](https://example.invalid)\n\nLast') {
  const entry = { type: 'compaction', id: 'compact', tokensBefore: 144000, summary, timestamp: new Date().toISOString() };
  Object.assign(mode.runtimeHost.session.settingsManager, { getShowTerminalProgress: () => false, getNotices: () => ({}) });
  Object.assign(mode.runtimeHost.session.sessionManager, { buildContextEntries: () => [entry], getBranch: () => [entry], getEntries: () => [] });
  Object.assign(mode, { entriesRenderedByBoundaryCompaction: new Set(), clearStatusIndicator() {}, flushCompactionQueue() {},
    loadedResourcesContainer: { children: [] }, pendingMessagesContainer: { children: [] }, showStatus() {} });
  return entry;
}

for (const appearance of ['dark', 'light']) {
  test(appearance + ': compaction waves meet on completion and collapse, never on history load', async t => {
    const { ui, mode, chat, draw, finish, term, visibleWidth } = await fixture(appearance, 40);
    t.after(() => ui.stop());
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const advance = ms => { now += ms; t.mock.timers.tick(ms); };
    await finish();
    const entry = compaction(mode);
    const title = 'compaction ›‹ ' + entry.tokensBefore.toLocaleString() + ' tokens';
    const tint = (frame, text) => frame.screen.find(line => line.includes('›')).split(text)[0].match(/\x1b\[38;2;[\d;]+m/g)?.at(-1);
    const checkWave = () => {
      advance(60);
      const first = draw();
      assert.ok(ui.motionClock.timer);
      assert.equal(changed(first).trim(), title);
      const base = { screen: first.source };
      assert.notEqual(tint(first, 'c'), tint(base, 'c'));
      assert.notEqual(tint(first, 's'), tint(base, 's'));
      assert.equal(tint(first, '›'), tint(base, '›'));
      advance(430);
      const center = draw();
      assert.equal(changed(center).trim(), title);
      assert.equal(tint(center, 'c'), tint(base, 'c'));
      assert.equal(tint(center, 's'), tint(base, 's'));
      assert.notEqual(tint(center, '›'), tint(base, '›'));
      assert.equal(tint(center, '›'), peakInk(appearance));
      assert.equal(tint(center, '‹'), tint(center, '›'));
      ui.selectionPressActive = true;
      clean(draw());
      ui.selectionPressActive = false;
      for (const width of [12, 24, 40, 100]) {
        term.columns = width;
        const { screen, source } = draw();
        assert.deepEqual(screen.map(strip), source.map(strip));
        assert.ok(screen.every(row => visibleWidth(row) <= width));
      }
      term.columns = 40;
      advance(210);
      clean(draw());
      assert.equal(ui.motionClock.timer, undefined);
      assert.deepEqual(draw().screen, first.source);
    };
    for (const event of [{ type: 'compaction_end', reason: 'threshold', result: entry }, { type: 'entry_appended', entry }]) {
      await mode.handleEvent(event);
      checkWave();
    }
    for (const expanded of [false, true]) {
      chat.clear();
      mode.toolOutputExpanded = expanded;
      mode.renderSessionEntries([entry]);
      clean(draw());
    }
    mode.setToolsExpanded(false);
    checkWave();
    chat.clear();
    await mode.handleEvent({ type: 'compaction_end', aborted: true, reason: 'threshold' });
    clean(draw());
    assert.ok(!draw().screen.some(line => line.includes('compaction')));
  });

  test(appearance + ': opening a compaction summary reveals colors downwards without delaying Markdown', async t => {
    const { ui, mode, chat, draw, finish } = await fixture(appearance);
    t.after(() => ui.stop());
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    await finish();
    const entry = compaction(mode);
    chat.clear();
    mode.renderSessionEntries([entry]);
    const idle = draw().screen;
    mode.setToolsExpanded(true);
    now += 65;
    const { source, screen } = draw();
    const row = value => screen.findIndex(s => strip(s).includes(value));
    assert.deepEqual(screen.map(strip), source.map(strip));
    assert.ok(row('First line') > row('compaction') && row('Last') > row('First line'));
    assert.match(screen[row('Second')], /\x1b\]8;;https:\/\/example\.invalid/);
    assert.equal(screen[row('compaction')], source[row('compaction')]);
    const tone = word => screen[row(word)].match(/\x1b\[38;2;[\d;]+m/)?.[0];
    assert.notEqual(tone('First'), tone('Last'));
    assert.notEqual(screen[row('Last')], source[row('Last')]);
    now += 145;
    clean(draw());
    assert.deepEqual(draw().screen, source);
    mode.setToolsExpanded(false);
    assert.deepEqual(draw().source, idle);
    now += 700;
    assert.deepEqual(draw().screen, idle);
  });
}

test('clicking a long compaction summary reveals its beginning and restores the original position', async t => {
  const { ui, mode, chat, draw, finish, transcript } = await fixture('dark', 40);
  t.after(() => ui.stop());
  await finish();
  transcript.setScrollbar('always');
  transcript.scrollbarTrackStyle = transcript.scrollbarThumbStyle = glyph => '\x1b[38;2;70;90;100m' + glyph + '\x1b[39m';
  const entry = compaction(mode, Array.from({ length: 300 }, (_, i) => 'Row ' + i).join('\n'));
  chat.clear();
  mode.renderSessionEntries([entry]);
  let time = Date.now();
  t.mock.method(Date, 'now', () => time);
  const click = async y => {
    time += 600;
    for (const release of [false, true]) ui.handleSelectionMouseEvent({ button: 0, x: 4, y, release });
    draw();
    await Promise.resolve();
    return draw();
  };
  const idle = draw().screen;
  const y = idle.findIndex(line => line.includes('compaction'));
  const first = await click(y);
  assert.ok(first.screen.some(line => line.includes('Row 0')));
  assert.equal(first.screen.findIndex(line => line.includes('compaction')), y);
  assert.deepEqual(first.screen.map(strip), first.source.map(strip));
  assert.notDeepEqual(first.screen, first.source);
  for (const line of first.screen.filter(s => s.includes('Row '))) assert.match(line, /\x1b\[38;2;70;90;100m[│┃]/);
  const closed = await click(y);
  assert.match(changed(closed), /compaction ›‹/);
  assert.deepEqual(closed.source, idle);
  assert.equal(transcript.isFollowingEnd, true);

  chat.addChild({ render: () => Array(40).fill('Later'), invalidate() {} });
  draw();
  transcript.scrollToStart();
  draw();
  await click(y);
  transcript.scrollBy(1);
  const moved = draw().screen.findIndex(line => line.includes('compaction'));
  assert.equal(moved, y - 1);
  const collapsed = await click(moved);
  assert.ok(!collapsed.screen.some(line => line.includes('Row 0')));
  assert.match(changed(collapsed), /compaction ›‹/);
  assert.equal(collapsed.screen.findIndex(line => strip(line).includes('compaction')), moved);
  assert.equal(transcript.scrollTop, 1);
});

test('copying a reply never lights thinking or an off-screen answer', async t => {
  const { ui, chat, draw, update, finish, transcript, term } = await fixture();
  t.after(() => ui.stop());
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  await update([{ type: 'thinking', thinking: 'Earlier thought' }, text('Visible answer')], 'text_delta', 'answer');
  await finish();
  now = 800;
  assert.ok(chat.pulseReply('Visible answer'));
  assert.equal(changed(draw()).trim(), 'Visible answer');
  term.rows = 7;
  draw();
  transcript.scrollTo(0, { disableFollow: true });
  const first = draw();
  assert.ok(first.source.some(line => line.includes('Earlier thought')));
  clean(first);
  assert.equal(chat.pulseReply('Visible answer'), false);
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
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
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
  now += 34;
  t.mock.timers.tick(34);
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

test('Vim keeps elapsed time live on visible collapsed tool headers', async t => {
  const { ui, mode, chat, emit, draw, update } = await fixture();
  t.after(async () => { await emit('session_shutdown'); ui.stop(); });
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await emit('session_start');
  await emit('agent_start');
  await update(tool('bash', 'sleep 60'));
  mode.pendingTools.get('tool').markExecutionStarted();
  draw();
  assert.ok(chat.enter());
  ui.setFocus(chat);
  const before = draw().screen.map(strip).find(row => row.includes('sleep 60'));
  assert.ok(before && !before.includes('12.0 s'));
  now = 12_000;
  t.mock.timers.tick(now);
  ui.doRender();
  assert.ok(ui.getScreenLines().some(row => /sleep 60.*12\.0 s/.test(strip(row))), 'elapsed time updates without leaving Vim');
});

test('motion skips history, follows scrolling and yields to content changes', async t => {
  const { ui, emit, draw, chat, transcript, update, term } = await fixture();
  t.after(async () => { await emit('session_shutdown'); ui.stop(); });
  let now = 0, renders = 0, content = 'Before';
  t.mock.method(Date, 'now', () => now);
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await emit('session_start');
  await emit('agent_start');
  chat.children.unshift({ render() { renders++; return Array(40).fill(content); }, invalidate() {} });
  const first = await update(tool('bash', 'git status -sb'));
  assert.ok(first.screen.some(row => strip(row).includes('git status')));
  const tick = () => { now += 34; t.mock.timers.tick(34); };
  renders = 0;
  tick();
  ui.doRender();
  assert.equal(renders, 0);
  assert.ok(ui.getScreenLines().some(row => strip(row).includes('git status')));
  tick();
  content = 'After';
  ui.requestRender();
  ui.doRender();
  assert.ok(renders > 0);
  assert.ok(ui.getScreenLines().some(row => strip(row).includes('After')));
  transcript.scrollTo(0, { disableFollow: true });
  draw();
  assert.equal(ui.motionClock.timer, undefined, 'offscreen calls stop requesting frames');
  tick();
  transcript.scrollToEnd();
  draw();
  assert.ok(ui.motionClock.timer, 'visible calls resume');
  renders = 0;
  tick();
  term.columns = 46;
  ui.doRender();
  assert.ok(renders > 0, 'a resize forces a new layout');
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
