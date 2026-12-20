import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const createSession = directory => {
  const timestamp = new Date().toISOString();
  const stamp = Date.now();
  const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const text = text => ({ type: 'text', text });
  const messages = [{ role: 'user', content: [text('Saved prompt')] },
    { role: 'bashExecution', command: 'printf shell-fixture', output: 'recorded-shell-output',
      exitCode: 0, cancelled: false, truncated: false }];
  for (let i = 1; i <= 11; i++) {
    const toolCallId = `call-${i}`;
    messages.push({ role: 'user', content: [text(`Between calls: ${i}`)] });
    messages.push({ role: 'assistant', api: 'openai-responses', provider: 'openai', model: 'gpt-5',
      stopReason: 'toolUse', usage, content: [
        { type: 'toolCall', id: toolCallId, name: 'bash', arguments: { command: `printf fixture-${i}.txt` } }] });
    messages.push({ role: 'toolResult', toolCallId, toolName: 'bash', isError: false,
      content: [text(i === 9 ? Array.from({ length: 18 }, (_, j) => `selected-output-${j + 1}`).join('\n') : `output-${i}`)] });
  }
  messages.push({ role: 'assistant', api: 'openai-responses', provider: 'openai', model: 'gpt-5', stopReason: 'stop', usage,
    content: [text('Answer: alpha_beta cat-dog wide café 👩‍💻.\n\nSecond paragraph.')] });
  return writeSession(directory, messages, timestamp, stamp);
};

function writeSession(directory, messages, timestamp = new Date().toISOString(), stamp = Date.now()) {
  const id = i => (i + 1).toString(16).padStart(8, '0');
  const file = join(directory, 'session.jsonl');
  const entries = [{ type: 'session', version: 3, id: 'vim-fixture', timestamp, cwd: directory },
    ...messages.map((message, i) => ({ type: 'message', id: id(i), parentId: i === 0 ? null : id(i - 1),
      timestamp, message: { ...message, timestamp: stamp } }))];
  writeFileSync(file, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
  return file;
}

function load(path) {
  assert.ok(process.env.PI_TEST_BIN, 'PI_TEST_BIN must point to the patched Pi executable');
  const modules = process.env.PI_TEST_MODULES ?? join(dirname(dirname(process.env.PI_TEST_BIN)), 'lib', 'pi', 'node_modules');
  return import(pathToFileURL(join(modules, '@earendil-works', path)));
}

const longPrompt = tag => ['```text', ...Array.from({ length: 24 }, (_, i) => `${tag}-line-${i + 1}`), '```'].join('\n');

test('wrapping preserves exact rows and copy gaps across ASCII runs, ANSI and graphemes', async () => {
  const { wrapTextWithAnsi } = await load('pi-tui/dist/utils.js');
  const { getCopyRow } = await load('pi-tui/dist/copy-rows.js');
  const check = (text, width, expected, joins) => {
    const rows = wrapTextWithAnsi(text, width, true);
    assert.deepEqual(rows, expected);
    assert.equal(getCopyRow(rows, 0), undefined);
    assert.deepEqual(rows.slice(1).map((_, i) => getCopyRow(rows, i + 1)),
      joins.map(join => ({ start: 0, join, code: undefined })));
  };
  check('alpha beta gamma ab cd', 5, ['alpha', 'beta', 'gamma', 'ab cd'], [' ', ' ', ' ']);
  const color = '\x1b[38;2;222;224;225m';
  check(`${color}ab cde fg h\x1b[39m`, 6, [`${color}ab cde`, `${color}fg h\x1b[39m`], [' ']);
  check('\x1b[38;5;64mabcdefgh\x1b[39m', 4, ['\x1b[38;5;64mabcd', '\x1b[38;5;64mefgh\x1b[39m'], ['']);
  check('  abc  defghijk  xyz ', 4, ['', 'abc', 'defg', 'hijk', 'xyz'], ['  ', '  ', '', '  ']);
  check('\x1b[4mabc defghijkl mn\x1b[24m', 4,
    ['abc', 'defg', 'hijk', 'l mn'].map(line => `\x1b[4m${line}\x1b[24m`), [' ', '', '']);
  check('ab  \x1b[31mcd ef\x1b[0m gh', 5, ['ab', '\x1b[31mcd ef\x1b[0m', 'gh'], ['  ', ' ']);
  check('a界 e\u0301 👩‍💻  end', 4, ['a界', 'e\u0301 👩‍💻', 'end'], [' ', '  ']);
});

test('user message folds rendered rows without touching the Markdown or terminal zones', async () => {
  const { UserMessageComponent } = await load('pi-coding-agent/dist/modes/interactive/components/user-message.js');
  const { initTheme, theme } = await load('pi-coding-agent/dist/modes/interactive/theme/theme.js');
  const { visibleWidth } = await load('pi-tui/dist/index.js');
  initTheme('dark', false);
  const component = new UserMessageComponent(longPrompt('prompt'));
  const width = 62;
  const preview = component.render(width);
  assert.equal(preview.length, 12, 'six head rows, divider, three tail rows, and two padding rows');
  assert.match(preview[0], /^\x1b\]133;A\x07/);
  assert.match(preview.at(-1), /^\x1b\]133;B\x07\x1b\]133;C\x07/);
  assert.match(stripVTControlCharacters(preview[7]), /^─+ 17 hidden lines ─+$/);
  const dimDivider = line => theme.bg('userMessageBg', theme.fg('dim', stripVTControlCharacters(line)));
  assert.equal(preview[7], dimDivider(preview[7]));
  assert.ok(preview.every(line => visibleWidth(line) <= width));
  assert.equal(component.render(width), preview, 'return the cached rows until the view changes');

  component.toggleFold();
  const expanded = component.render(width);
  assert.doesNotMatch(expanded.join('\n'), /Collapse|hidden lines/);
  assert.deepEqual(expanded.slice(0, 7), preview.slice(0, 7));
  assert.deepEqual(expanded.slice(-4), preview.slice(-4));
  assert.deepEqual(expanded.slice(7, -4).map(line => stripVTControlCharacters(line).trim()),
    Array.from({ length: 17 }, (_, i) => `prompt-line-${i + 6}`));
  component.toggleFold();
  assert.deepEqual(component.render(width), preview);

  const wrapped = new UserMessageComponent('界🙂 '.repeat(60));
  assert.doesNotMatch(wrapped.render(340).join('\n'), /hidden lines/);
  const narrow = wrapped.render(26);
  assert.match(stripVTControlCharacters(narrow[7]), /\d+ hidden lines/);
  assert.ok(narrow.every(line => visibleWidth(line) <= 26));
  assert.equal(new UserMessageComponent('Short prompt').render(width).length, 3);
});

test('an expanded prompt folds after 20 continuous seconds fully offscreen without moving visible text', async t => {
  const { UserMessageComponent } = await load('pi-coding-agent/dist/modes/interactive/components/user-message.js');
  const { VimTranscript } = await load('pi-coding-agent/dist/modes/interactive/vim-transcript.js');
  const { initTheme } = await load('pi-coding-agent/dist/modes/interactive/theme/theme.js');
  const { ScrollView, Text } = await load('pi-tui/dist/index.js');
  initTheme('dark', false);
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tick = ms => { now += ms; t.mock.timers.tick(ms); };
  let renders = 0;
  const offset = 4;
  const height = 8;
  const transcript = new VimTranscript(() => viewport, () => offset, () => { renders++; }, () => {}, assert.fail);
  const viewport = new ScrollView(transcript);
  const prompt = new UserMessageComponent(longPrompt('prompt'));
  transcript.addChild(prompt);
  transcript.addChild(new Text(Array.from({ length: 30 }, (_, i) => `after-${i}`).join('\n'), 0, 0));
  const draw = () => {
    const rows = transcript.render(80).map(stripVTControlCharacters);
    viewport.updateLayout(offset + rows.length, height, () => {});
    transcript.updatePromptFolds();
    return rows;
  };
  const visible = rows => rows.slice(viewport.scrollTop - offset, viewport.scrollTop - offset + height);

  prompt.toggleFold();
  transcript.trackPromptFold(prompt);
  draw();
  const end = offset + prompt.renderedHeight;
  viewport.scrollTo(end - 2);
  draw();
  tick(21_000);
  assert.equal(renders, 0, 'a visible tail is enough to keep it open');

  viewport.scrollTo(end);
  draw();
  tick(19_999);
  assert.equal(renders, 0);
  viewport.scrollTo(end - 2);
  draw();
  tick(1);
  assert.equal(renders, 0, 'returning before expiry cancels the timer');
  assert.ok(prompt.isExpanded);

  viewport.scrollTo(end + 1);
  const before = visible(draw());
  tick(19_999);
  assert.equal(renders, 0, 'scrolling away again starts a fresh timer');
  tick(1);
  assert.equal(renders, 1, 'expiry requests a frame without needing input');
  draw();
  await Promise.resolve();
  assert.equal(renders, 2, 'folding invalidates the transcript');
  assert.ok(!prompt.isExpanded);
  assert.deepEqual(visible(draw()), before, 'folding above the viewport preserves the visible rows');
  viewport.scrollTo(offset);
  assert.match(visible(draw()).join('\n'), /17 hidden lines/);

  prompt.toggleFold();
  transcript.trackPromptFold(prompt);
  draw();
  viewport.scrollTo(end);
  draw();
  transcript.pausePromptFolds();
  tick(20_000);
  assert.equal(renders, 2, 'leaving fullscreen cancels the timer');
  draw();
  transcript.clear();
  tick(20_000);
  assert.equal(renders, 2, 'clearing the transcript cancels the timer');
});

test('Markdown wraps prose on a hard line following an inline image', async () => {
  const { Markdown, isImageLine, visibleWidth } = await load('pi-tui/dist/index.js');
  const { initTheme, getMarkdownTheme } = await load('pi-coding-agent/dist/modes/interactive/theme/theme.js');
  initTheme('dark', false);
  const image = '\x1b_Ga=T,f=100,q=2,c=20,r=3,C=1;AAAA\x1b\\';
  const inlineCode = String.fromCharCode(96) + image + String.fromCharCode(96);
  const prose = 'Long ordinary prose that must wrap next to the image.';
  const lines = new Markdown(inlineCode + '  \n' + prose, 0, 0, getMarkdownTheme()).render(20);
  assert.ok(isImageLine(lines[0]));
  assert.ok(lines.every(row => !row.includes('\n') && visibleWidth(row) <= 20));
  assert.equal(lines.slice(1).map(row => stripVTControlCharacters(row).trim()).join(' '), prose);
});

test('assistant commentary uses the margin and only a final answer gets a horizontal rule', async () => {
  const { AssistantMessageComponent } = await load('pi-coding-agent/dist/modes/interactive/components/assistant-message.js');
  const themes = await load('pi-coding-agent/dist/modes/interactive/theme/theme.js');
  const { visibleWidth } = await load('pi-tui/dist/index.js');
  const text = (text, phase) => ({ type: 'text', text, textSignature: phase && JSON.stringify({ v: 1, id: 'm', phase }) });
  const message = (stopReason, ...content) => ({ role: 'assistant', stopReason, content });
  const plain = rows => rows.map(row => stripVTControlCharacters(row).trimEnd());
  const comment = text('Checking 界 and wrapping.', 'commentary');
  const answer = text('Found `it`.', 'final_answer');
  const call = { type: 'toolCall', id: 'a', name: 'read', arguments: {} };
  const component = new AssistantMessageComponent(undefined, true, undefined, '');
  for (const mode of ['dark', 'light']) {
    const path = fileURLToPath(new URL(`../themes/solarized-${mode}.json`, import.meta.url));
    themes.setThemeInstance(themes.loadThemeFromPath(path, 'truecolor'));
    component.invalidate();
    assert.equal(themes.theme.getFgAnsi('toolTitle'), mode === 'dark' ? '\x1b[38;2;120;140;144m' : '\x1b[38;2;112;132;137m');
    component.updateContent(message('pending', text(comment.text)), true);
    const pending = component.render(16);
    assert.ok(pending.length >= 3 && plain(pending).slice(1).every(row => row.startsWith('┃')));
    assert.ok(pending.every(row => visibleWidth(row) <= 16));
    assert.equal(component.render(16), pending);
    component.updateContent(message('toolUse', comment, call), false);
    const progress = component.render(44);
    assert.deepEqual(plain(progress), ['', '┃' + comment.text]);
    assert.ok(progress[1].includes(themes.theme.getFgAnsi('text')));
    assert.doesNotMatch(progress.join(''), /\x1b\]133;/);
    component.updateContent(message('stop', comment, answer, text('Next.')));
    const mixed = component.render(44);
    assert.deepEqual(plain(mixed), ['', '┃' + comment.text, '', ' Found it.', ' Next.']);
    assert.ok(mixed[4].includes(mode === 'dark' ? '\x1b[38;2;169;180;180m' : '\x1b[38;2;62;77;82m'));
    assert.ok(mixed[3].includes(themes.theme.fg('mdCode', 'it')));
    assert.ok(!mixed[4].includes(themes.theme.getFgAnsi('text')));
    component.updateContent(message('stop', { type: 'thinking', thinking: 'hidden' }, answer));
    const final = component.render(24);
    assert.deepEqual(plain(final), ['', ' Found it.']);
    assert.match(final[0], /^\x1b\]133;A\x07/);
    assert.match(final[1], /^\x1b\]133;B\x07\x1b\]133;C\x07/);
    assert.equal(plain(component.render(40))[0], '');
    for (const reason of ['toolUse', 'stop']) {
      component.updateContent(message(reason, text('See [docs](https://example.com) now.')));
      const row = component.render(64)[1];
      const label = row.slice(0, row.indexOf('docs'));
      const fg = label.match(/\x1b\[(?:38;[\d;]+|39|0)m/g)?.at(-1);
      assert.equal(fg, themes.theme.getFgAnsi('mdLink'), mode + ': link color must win over prose');
    }
  }
  component.setOutputPad(0);
  component.updateContent(message('stop', text('Untagged')));
  assert.deepEqual(plain(component.render(12)), ['', 'Untagged']);
  for (const reason of ['error', 'aborted', 'length']) {
    component.updateContent(message(reason, answer));
    assert.match(plain(component.render(40))[1], /^┃Found/);
    assert.doesNotMatch(plain(component.render(40)).join(''), /──/);
  }
  component.updateContent(message('toolUse', call));
  assert.deepEqual(component.render(40), []);
});

test('only tool turns get a divider; notices are not prompts', async () => {
  const component = name => load('pi-coding-agent/dist/modes/interactive/components/' + name + '.js');
  const { AssistantMessageComponent } = await component('assistant-message');
  const { UserMessageComponent } = await component('user-message');
  const { ToolExecutionComponent } = await component('tool-execution');
  const { CompactionSummaryMessageComponent } = await component('compaction-summary-message');
  const { BranchSummaryMessageComponent } = await component('branch-summary-message');
  const { SkillInvocationMessageComponent } = await component('skill-invocation-message');
  const { CustomMessageComponent } = await component('custom-message');
  const { VimTranscript } = await load('pi-coding-agent/dist/modes/interactive/vim-transcript.js');
  const themes = await load('pi-coding-agent/dist/modes/interactive/theme/theme.js');
  const answer = { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Done' }] };
  const tool = () => new ToolExecutionComponent('read', 'id', { path: 'file' }, { outputPad: 1 }, undefined, { requestRender() {} }, '/tmp');
  const chat = new VimTranscript(() => undefined, () => 0, () => {}, () => {}, assert.fail);
  const first = item => stripVTControlCharacters(item.render(32)[0]);
  for (const mode of ['dark', 'light']) {
    themes.setThemeInstance(themes.loadThemeFromPath(fileURLToPath(new URL('../themes/solarized-' + mode + '.json', import.meta.url)), 'truecolor'));
    chat.clear();
    chat.addChild(tool());
    const notice = new CustomMessageComponent({ customType: 'notice', content: 'Details' });
    chat.addChild(notice);
    const live = new AssistantMessageComponent();
    chat.addChild(live);
    live.updateContent(answer, false);
    assert.equal(first(live), ' ' + '─'.repeat(30));
    assert.equal(stripVTControlCharacters(live.render(12)[0]), ' ' + '─'.repeat(10));
    const next = new AssistantMessageComponent(answer);
    chat.addChild(next);
    assert.equal(first(next), '');
    chat.addChild(tool());
    const { InteractiveMode } = await load('pi-coding-agent/dist/modes/interactive/interactive-mode.js');
    const modeUI = Object.create(InteractiveMode.prototype);
    modeUI.chatContainer = chat;
    modeUI.addMessageToChat({ role: 'user', content: [{ type: 'image', data: '', mimeType: 'image/png' }] });
    const imageAnswer = new AssistantMessageComponent(answer);
    chat.addChild(imageAnswer);
    assert.equal(first(imageAnswer), '');
    chat.addChild(tool());
    chat.startTurn();
    const prompt = new UserMessageComponent('New question');
    chat.addChild(prompt);
    assert.match(prompt.render(48).join(''), /\x1b\[48;2;/);
    const direct = new AssistantMessageComponent(answer);
    chat.addChild(direct);
    assert.equal(first(direct), '');
    chat.addChild(tool());
    const restored = new AssistantMessageComponent(answer);
    chat.addChild(restored);
    assert.equal(first(restored), ' ' + '─'.repeat(30));
    for (const item of [notice, new CompactionSummaryMessageComponent({ tokensBefore: 1200, summary: 'Details' }),
      new BranchSummaryMessageComponent({ summary: 'Details' }), new SkillInvocationMessageComponent({ name: 'probe', content: 'Details' })]) {
      const rows = item.render(60);
      assert.doesNotMatch(rows.join(''), /\x1b\[48;2;/);
      assert.match(stripVTControlCharacters(rows.join('')), item instanceof CompactionSummaryMessageComponent ? /compaction ›‹ / : /◇ /);
      if (item !== notice) assert.equal(rows.length, 1);
      item.setExpanded(true);
      assert.match(stripVTControlCharacters(item.render(60).join('')), /Details/);
    }
  }
});

test('Vim yanks assistant text, not its margin or divider', async () => {
  const { AssistantMessageComponent } = await load('pi-coding-agent/dist/modes/interactive/components/assistant-message.js');
  const { VimTranscript } = await load('pi-coding-agent/dist/modes/interactive/vim-transcript.js');
  const { initTheme } = await load('pi-coding-agent/dist/modes/interactive/theme/theme.js');
  initTheme('dark', false);
  const viewport = { scrollTop: 0, viewportHeight: 20, scrollTo() {} };
  const chat = new VimTranscript(() => viewport, () => 0, () => {}, () => {}, assert.fail);
  const copies = [];
  chat.copyText = text => copies.push(text.trim());
  for (const [stopReason, text] of [['toolUse', 'Checking'], ['stop', 'Done']]) {
    chat.addChild(new AssistantMessageComponent({ role: 'assistant', stopReason, content: [{ type: 'text', text }] }));
  }
  chat.render(32);
  assert.equal(chat.enter(), true);
  chat.focused = true;
  for (const key of ['y', 'k', 'y', '\r', 'y']) chat.handleInput(key);
  assert.deepEqual(copies, ['Done', 'Checking', 'Checking']);
});

test('Vim yanks code without the bracket or its extra indent', async () => {
  const { AssistantMessageComponent } = await load('pi-coding-agent/dist/modes/interactive/components/assistant-message.js');
  const { VimTranscript } = await load('pi-coding-agent/dist/modes/interactive/vim-transcript.js');
  const { initTheme } = await load('pi-coding-agent/dist/modes/interactive/theme/theme.js');
  initTheme('dark', false);
  const viewport = { scrollTop: 0, viewportHeight: 20, scrollTo() {} };
  const chat = new VimTranscript(() => viewport, () => 0, () => {}, () => {}, assert.fail);
  const copies = [];
  chat.copyText = text => copies.push(text);
  const fence = String.fromCharCode(96).repeat(3);
  const code = 'x = 1\n    print(x) + print(x) + print(x)';
  const content = [{ type: 'text', text: [fence + 'python', code, fence].join('\n') }];
  chat.addChild(new AssistantMessageComponent({ role: 'assistant', stopReason: 'stop', content }));
  chat.render(32);
  assert.equal(chat.enter(), true);
  chat.focused = true;
  for (const key of ['y', '\r', 'j', 'y', 'V', '2', 'j', 'y']) chat.handleInput(key);
  assert.deepEqual(copies, [code, 'x = 1\n', code + '\n']);
});

test('Vim counts and paging repaint the same frame without rendering transcript children', async () => {
  const interactive = path => load(`pi-coding-agent/dist/modes/interactive/${path}.js`);
  const { AssistantMessageComponent } = await interactive('components/assistant-message');
  const { createChatViewport } = await interactive('chat-viewport');
  const { paintVimFrame } = await interactive('vim-dock');
  const { VimTranscript } = await interactive('vim-transcript');
  const { initTheme } = await interactive('theme/theme');
  const { Container, TuiAltScreen } = await load('pi-tui/dist/index.js');
  initTheme('dark', false);
  const term = { columns: 64, rows: 24, start(fn) { this.input = fn; }, stop() {}, hideCursor() {}, showCursor() {}, write() {} };
  const ui = new TuiAltScreen(term);
  const document = new Container();
  const editor = new Container();
  const { transcript, root } = createChatViewport({ document, editor, pendingMessages: new Container(),
    status: new Container(), footer: new Container(), scrollbar: 'hidden' });
  const chat = new VimTranscript(() => transcript, () => document.getRenderedChildRow(chat),
    () => ui.requestRender(), () => ui.setFocus(editor), assert.fail);
  document.addChild(chat);
  const message = text => ({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] });
  let renders = 0;
  for (let i = 0; i < 40; i++) {
    const child = new AssistantMessageComponent(message(`Reply ${i} 界`));
    const render = child.render.bind(child);
    child.render = width => { renders++; return render(width); };
    chat.addChild(child);
  }
  ui.decorateFrame = (screen, layout) => {
    if (chat.mode) chat.paintVisible(screen, layout.width, paintVimFrame(screen, layout, editor, chat.mode, chat.openRows()));
  };
  async function press(key, dirty = false) {
    renders = 0;
    term.input(key);
    await new Promise(setImmediate);
    assert.equal(renders, dirty ? chat.children.length : 0, JSON.stringify(key));
    const screen = [...ui.getScreenLines()];
    ui.renderNow();
    assert.deepEqual(ui.getScreenLines(), screen, JSON.stringify(key));
  }
  ui.setLayoutRoot(root);
  ui.start();
  try {
    ui.renderNow();
    assert.ok(chat.enter());
    ui.setFocus(chat);
    ui.renderNow();
    await press('2');
    await press('k');
    assert.equal(chat.selected, chat.children.at(-3));
    await press('v', true);
    const anchor = chat.selected;
    const bottom = transcript.scrollTop;
    await press('\x15');
    assert.equal(transcript.scrollTop, bottom - Math.ceil(transcript.viewportHeight / 2));
    await press('\x04');
    await press('2');
    await press('\x02');
    assert.equal(transcript.scrollTop, bottom - 2 * transcript.viewportHeight);
    await press('\x06');
    assert.equal(transcript.scrollTop, bottom - transcript.viewportHeight);
    assert.equal(chat.anchor, anchor);
    assert.equal(chat.mode, 'VISUAL');
    chat.children.at(-1).updateContent(message('Updated: Streamed reply'));
    ui.requestRender();
    await press('\x06', true);
    assert.match(ui.getScreenLines().join('\n'), /Streamed reply/);
  } finally {
    ui.stop({ preserveScreen: true });
  }
});

test('fullscreen drag copies text across display wraps without copying margins', async t => {
  const { AssistantMessageComponent } = await load('pi-coding-agent/dist/modes/interactive/components/assistant-message.js');
  const { CustomMessageComponent } = await load('pi-coding-agent/dist/modes/interactive/components/custom-message.js');
  const { UserMessageComponent } = await load('pi-coding-agent/dist/modes/interactive/components/user-message.js');
  const { initTheme } = await load('pi-coding-agent/dist/modes/interactive/theme/theme.js');
  const { Container, Text, TuiAltScreen, visibleWidth } = await load('pi-tui/dist/index.js');
  const { getActiveBackgroundAnsi, sliceByColumn } = await load('pi-tui/dist/utils.js');
  initTheme('dark', false);
  const term = { columns: 34, rows: 32, start(fn) { this.input = fn; }, stop() {}, hideCursor() {}, showCursor() {}, write() {} };
  const copies = [];
  const ui = new TuiAltScreen(term, undefined, undefined, { copySelection: async text => { copies.push(text); return true; } });
  const transcript = new Container();
  ui.addChild(transcript);
  const point = (needle, last = false) => {
    const lines = ui.getScreenLines().map(stripVTControlCharacters);
    const row = lines.findIndex(line => line.includes(needle));
    assert.notEqual(row, -1, 'Cannot find ' + needle + ' in ' + lines.join(' | '));
    const start = lines[row].indexOf(needle);
    return [visibleWidth(lines[row].slice(0, start)) + (last ? visibleWidth(needle) : 1), row + 1].join(';');
  };
  function drag(from, to, expected) {
    ui.resetTextSelection();
    const count = copies.length;
    term.input('\x1b[<0;' + from + 'M');
    term.input('\x1b[<32;' + to + 'M');
    term.input('\x1b[<0;' + to + 'm');
    assert.equal(copies.length, count + 1);
    assert.equal(copies.at(-1), expected);
  }
  function show(component) {
    transcript.clear();
    transcript.addChild(component);
    ui.requestRender();
    ui.doRender();
  }
  const longWord = 'abcdefghijklmnopqrs1234567890abcdefghijklm';
  const paragraph = 'Start alpha beta gamma delta epsilon **' + longWord + '** 界界界界界界 end.';
  const plain = paragraph.replaceAll('**', '');
  const second = 'Final paragraph.';
  ui.start();
  try {
    const content = [{ type: 'text', text: paragraph + '\n\n' + second }];
    const assistant = new AssistantMessageComponent({ role: 'assistant', stopReason: 'toolUse', content });
    show(assistant);
    drag(point('┃Start'), point(second, true), plain + '\n\n' + second);
    assistant.updateContent({ role: 'assistant', stopReason: 'stop', content });
    show(assistant);
    assert.notEqual(point('Start').split(';')[1], point('end.').split(';')[1], 'the paragraph spans screen rows');
    drag(point('Start'), point(second, true), plain + '\n\n' + second);
    drag(point('end.', true), point('beta'), plain.slice(plain.indexOf('beta')));
    const conversation = new Container();
    conversation.addChild(new AssistantMessageComponent({ role: 'assistant', stopReason: 'toolUse', content: [{ type: 'text', text: 'Progress' }] }));
    conversation.addChild(assistant);
    show(conversation);
    drag(point('Progress'), point(second, true), 'Progress\n\n' + plain + '\n\n' + second);
    term.columns = 96;
    show(assistant);
    drag(point('Start'), point(second, true), plain + '\n\n' + second);

    term.columns = 34;
    const longUserText = 'Prompt start ' + 'café wide 界 and beta gamma '.repeat(15) + 'prompt end.';
    const longUserMessage = new UserMessageComponent(longUserText);
    show(longUserMessage);
    assert.match(ui.getScreenLines().join('\n'), /hidden lines/);
    longUserMessage.toggleFold();
    show(longUserMessage);
    drag(point('Prompt start'), point('prompt end.', true), longUserText);

    const fence = String.fromCharCode(96).repeat(3);
    show(new UserMessageComponent('- Item alpha beta gamma delta epsilon zeta eta.\n- Item two.'));
    drag(point('- Item alpha'), point('Item two.', true), '- Item alpha beta gamma delta epsilon zeta eta.\n- Item two.');
    show(new UserMessageComponent('> Quote alpha beta gamma delta epsilon zeta.'));
    drag(point('│ Quote'), point('zeta.', true), '│ Quote alpha beta gamma delta epsilon zeta.');
    show(new UserMessageComponent([fence + 'text', 'let value = "' + longWord + '";', '    keep indentation', fence].join('\n')));
    drag(point('let value'), point('keep indentation', true), 'let value = "' + longWord + '";\n    keep indentation');

    term.columns = 28;
    const code = ['from here', longWord, '    ' + longWord, 'last'].join('\n');
    show(new UserMessageComponent([fence + 'text', code, fence].join('\n')));
    drag(point('from here'), point('last', true), code);
    function click(needle, expected) {
      const pos = point(needle);
      const count = copies.length;
      term.input('\x1b[<0;' + pos + 'M');
      term.input('\x1b[<0;' + pos + 'm');
      assert.equal(copies.length, count + 1);
      assert.equal(copies.at(-1), expected);
      assert.equal(ui.hasActiveSelection(), false);
      ui.doRender();
    }
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const flashes = [];
    ui.flash = message => flashes.push(message);
    ui.resetTextSelection();
    const frame = () => { ui.doRender(); return ui.getScreenLines(); };
    const plainFrame = () => frame().map(stripVTControlCharacters);
    const idle = frame();
    const head = idle.findIndex(line => line.includes('╭─ text'));
    const foot = idle.findIndex(line => line.includes('⧉'));
    assert.ok(head >= 0 && foot > head + 1);
    const background = (line, glyph) => getActiveBackgroundAnsi(sliceByColumn(line, stripVTControlCharacters(line).indexOf(glyph), 1));
    const panel = background(idle[head], '╭');
    assert.ok(panel);
    assert.equal(background(idle[foot], '⧉'), panel);
    click('from here', code);
    await Promise.resolve();
    const first = frame();
    assert.notEqual(first[head], idle[head]);
    assert.equal(background(first[head], '╭'), panel);
    assert.deepEqual(first.slice(head + 1, foot), idle.slice(head + 1, foot));
    assert.notEqual(first[foot], idle[foot]);
    assert.equal(background(first[foot], '⧉'), panel);
    now = 120;
    assert.equal(frame()[head], idle[head]);
    now = 150;
    const wave = frame();
    const edge = wave.map(stripVTControlCharacters);
    assert.ok(edge.slice(head + 1, foot).every(line => line.includes('│')));
    assert.equal(background(wave[head + 1], '│'), panel);
    assert.equal(background(wave[foot], '╰'), panel);
    assert.equal(edge[foot], stripVTControlCharacters(idle[foot]));
    now = 210;
    const pulse = frame()[foot];
    assert.equal(stripVTControlCharacters(pulse), stripVTControlCharacters(idle[foot]));
    assert.equal(background(pulse, '⧉'), panel);
    now = 420;
    assert.deepEqual(frame(), idle);
    click('⧉', code);
    await Promise.resolve();
    now += 210;
    assert.equal(frame()[foot], pulse);
    drag(point('from here'), point('last', true), code);
    await Promise.resolve();
    const lit = frame();
    now += 210;
    const fading = frame();
    now += 210;
    const steady = frame();
    assert.deepEqual(flashes, []);
    assert.notDeepEqual(lit, fading);
    assert.notDeepEqual(fading, steady);
    assert.deepEqual(lit.map(stripVTControlCharacters), steady.map(stripVTControlCharacters));
    assert.ok(lit.filter((line, i) => line !== steady[i]).every(line => line.includes('\x1b[7m')));
    const copy = ui.copySelection;
    ui.copySelection = async () => 'Clipboard unavailable';
    assert.equal(await ui.copyActiveSelectionToClipboard(), false);
    assert.deepEqual(flashes, ['Clipboard unavailable']);
    assert.deepEqual(frame(), steady);
    let complete;
    ui.copySelection = () => new Promise(resolve => { complete = resolve; });
    const delayed = ui.copyActiveSelectionToClipboard();
    ui.resetTextSelection();
    complete(true);
    assert.equal(await delayed, true);
    assert.equal(ui.copiedSelection, undefined);
    ui.copySelection = copy;
    drag(point('from here'), point('last', true), code);
    const source = ['if ready:', '\tprint("' + longWord + '")', '', '    next_step()'].join('\n');
    for (const language of ['python', 'bash', 'not-a-language', '']) {
      const text = ['Before', '', fence + language, source, fence, '', 'After', '', fence, 'separate', fence].join('\n');
      show(new AssistantMessageComponent({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] }));
      const screen = ui.getScreenLines().map(stripVTControlCharacters);
      assert.ok(!screen.join('\n').includes(fence));
      const column = needle => screen.find(line => line.includes(needle)).indexOf(needle);
      assert.equal(column('if ready:'), column('Before') + 3);
      assert.equal(column('    next_step()'), column('Before') + 3);
      assert.ok(screen.some(line => line.trim() === (language ? '╭─ ' + language : '╭─')));
      assert.equal(column('⧉'), column('if ready:'));
      click('print', source);
      const painted = ui.getScreenLines();
      for (const needle of ['if ready:', 'print', 'next_step']) {
        assert.doesNotMatch(painted[Number(point(needle).split(';')[1]) - 1], /\x1b\[(?:7|48;[25];[\d;]+)m/);
      }
      assert.ok(!painted[Number(point('Before').split(';')[1]) - 1].includes('\x1b[7m'));
      assert.equal(await ui.copyActiveSelectionToClipboard(), false);
      assert.equal(copies.at(-1), source);
      click('separate', 'separate');
      drag(point('next_step'), point('next_step', true), 'next_step');
    }
    for (const prefix of ['> ', '  ']) {
      const block = [fence + 'sh', 'echo hello', '  echo deep', fence].map(line => prefix + line).join('\n');
      show(new UserMessageComponent(prefix === '> ' ? block : '- title\n\n' + block));
      const original = plainFrame();
      const rail = original.find(line => line.includes('╭─ sh')).indexOf('╭');
      click('echo deep', 'echo hello\n  echo deep');
      await Promise.resolve();
      now += 100;
      const animated = plainFrame();
      const row = original.findIndex(line => line.includes('echo deep'));
      assert.equal(animated[row], original[row].slice(0, rail) + '│' + original[row].slice(rail + 1));
    }
    const tallCode = Array.from({ length: 60 }, (_, i) => 'echo line-' + i).join('\n');
    const tallText = [fence + 'bash', tallCode, fence].join('\n');
    show(new AssistantMessageComponent({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: tallText }] }));
    assert.ok(!ui.getScreenLines().join('\n').includes('line-0'));
    const tallIdle = frame();
    click('line-55', tallCode);
    await Promise.resolve();
    assert.notEqual(frame().find(line => line.includes('⧉')), tallIdle.find(line => line.includes('⧉')));
    now += 80;
    assert.ok(plainFrame().some(line => line.includes('│')), 'a clipped header starts the wave at the visible margin');
    now += 220;
    const tallPulse = frame();
    assert.deepEqual(tallPulse.map(stripVTControlCharacters), tallIdle.map(stripVTControlCharacters));
    assert.notEqual(tallPulse.find(line => line.includes('⧉')), tallIdle.find(line => line.includes('⧉')));
    now += 120;
    assert.deepEqual(frame(), tallIdle);
    ui.resetTextSelection();
    show(new UserMessageComponent(tallText));
    assert.ok(!plainFrame().some(line => line.includes('⧉')), 'a folded block has no copy target');
    const collapsedPoint = point('line-0');
    const countBefore = copies.length;
    term.input('\x1b[<0;' + collapsedPoint + 'M');
    term.input('\x1b[<0;' + collapsedPoint + 'm');
    assert.equal(copies.length, countBefore, 'hidden source is not copied from a folded prompt');
    const custom = 'One two three four five six seven eight nine ten eleven twelve.';
    show(new CustomMessageComponent({role: 'custom', customType: 'fixture', content: custom, display: true}));
    drag(point('One two'), point('twelve.', true), custom);

    term.columns = 34;
    show(new Text('Start alpha beta gamma delta    epsilon zeta.\n    keep indentation', 1, 0));
    drag(point('Start'), point('keep indentation', true), 'Start alpha beta gamma delta    epsilon zeta.\n    keep indentation');

    const line = 'Start alpha beta gamma delta';
    const next = 'Epsilon zeta.';
    const changing = new Text(line + ' ' + next, 1, 0);
    show(changing);
    const wrapped = ui.getScreenLines().map(stripVTControlCharacters);
    drag(point('Start'), point(next, true), line + ' ' + next);
    ui.resetTextSelection();
    changing.setText(line + '\n' + next);
    ui.requestRender();
    ui.doRender();
    assert.deepEqual(ui.getScreenLines().map(stripVTControlCharacters), wrapped);
    drag(point('Start'), point(next, true), line + '\n' + next);
  } finally {
    ui.stop({ preserveScreen: true });
  }
});

test('clicking a long message toggles its fold in fullscreen and Alt+O works in regular', async () => {
  assert.ok(process.env.PI_TEST_BIN, 'PI_TEST_BIN must point to the patched Pi executable');
  const directory = mkdtempSync(join(tmpdir(), 'pi-fold-'));
  const socket = `pi-fold-${process.pid}`;
  const tmux = (...args) => execFileSync('tmux', ['-f', '/dev/null', '-L', socket, ...args], { encoding: 'utf8' });
  const agent = join(directory, 'agent');
  const messages = ['first', 'second'].map(tag => ({ role: 'user', content: [{ type: 'text', text: longPrompt(tag) }] }));
  const session = writeSession(directory, [...messages, { role: 'user', content: 'short prompt stays visible' }]);
  mkdirSync(agent);
  const start = mode => tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-c', directory, '-x', '100', '-y', '53',
    '-e', `PI_CODING_AGENT_DIR=${agent}`, process.env.PI_TEST_BIN,
    '--offline', '--no-extensions', '--no-skills', '--no-mcp', '--tui-mode', mode, '--session', session).trim();
  let pane;
  const send = (...keys) => tmux('send-keys', '-t', pane, ...keys);
  async function waitFor(condition, includeScrollback = false) {
    const deadline = Date.now() + 8000;
    let frame;
    do {
      frame = tmux('capture-pane', '-p', ...(includeScrollback ? ['-S', '-'] : []), '-t', pane);
      if (condition(frame)) return frame;
      await delay(40);
    } while (Date.now() < deadline);
    assert.fail(`Expected prompt frame was not rendered:\n${frame}`);
  }
  const point = (frame, label) => {
    const lines = frame.split('\n');
    const row = lines.findIndex(line => line.includes(label));
    assert.notEqual(row, -1);
    return [lines[row].indexOf(label) + 1, row + 1];
  };
  const mouse = (point, button = 0, phase = 'M') => `\x1b[<${button};${point.join(';')}${phase}`;
  const click = (frame, label) => {
    const where = point(frame, label);
    send('-l', mouse(where) + mouse(where, 0, 'm'));
  };
  const hidden = '17 hidden lines';
  const bothFolded = frame => frame.split(hidden).length === 3 && !/first-line-10|second-line-10/.test(frame);
  try {
    pane = start('fullscreen');
    const preview = await waitFor(bothFolded);
    assert.match(preview, /first-line-1\b/);
    assert.match(preview, /first-line-24\b/);
    assert.match(preview, /short prompt stays visible/);
    const dragStart = point(preview, 'first-line-1');
    const dragEnd = point(preview, 'first-line-3');
    send('-l', mouse(dragStart) + mouse(dragEnd, 32) + mouse(dragEnd, 0, 'm'));
    click(preview, 'short prompt stays visible');
    await delay(100);
    assert.ok(bothFolded(tmux('capture-pane', '-p', '-t', pane)), 'drag and short-message click must not toggle a fold');

    click(preview, 'first-line-1');
    const expanded = await waitFor(frame => frame.includes('first-line-10'));
    assert.doesNotMatch(expanded, / Collapse /);
    assert.equal(expanded.split(hidden).length, 2, 'only the other prompt still has a divider');
    assert.equal(point(expanded, 'first-line-6')[1], point(preview, hidden)[1]);
    assert.doesNotMatch(expanded, /second-line-10/);
    const clickPadding = (frame, tag) => {
      const [x, y] = point(frame, tag + '-line-1');
      const where = [x, y - 2];
      send('-l', mouse(where) + mouse(where, 0, 'm'));
    };
    clickPadding(expanded, 'first');
    const folded = await waitFor(bothFolded);

    click(folded, 'second-line-24');
    const second = await waitFor(frame => frame.includes('second-line-10'));
    assert.doesNotMatch(second, /first-line-10| Collapse /);
    clickPadding(second, 'second');
    await waitFor(bothFolded);

    send('-l', 'keep this draft');
    send('M-o');
    const keyed = await waitFor(frame => frame.includes('second-line-10') && frame.includes('keep this draft'));
    assert.doesNotMatch(keyed, /first-line-10/);
    send('M-o');
    await waitFor(bothFolded);

    pane = start('regular');
    await waitFor(bothFolded, true);
    send('M-o');
    const regular = await waitFor(frame => frame.includes('second-line-10'), true);
    assert.doesNotMatch(regular, / Collapse /);
    send('M-o');
    await waitFor(bothFolded, true);
    const persisted = readFileSync(session, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(persisted.slice(1, 3).map(entry => entry.message.content), messages.map(message => message.content));
  } finally {
    try { tmux('kill-server'); } catch {}
    rmSync(directory, { recursive: true, force: true });
  }
});

test('word motions distinguish words and WORDs and preserve Unicode graphemes', async () => {
  const { VimText } = await load('pi-coding-agent/dist/modes/interactive/vim-text.js');
  const text = new VimText(['', ' Alpha βeta foo-bar 👩‍💻', ' Résumé end'], 1);
  const alpha = text.firstNonblank(1);
  const beta = text.word(alpha, 'w', false, 1);
  const foo = text.word(alpha, 'w', false, 2);
  const hyphen = text.word(foo, 'w', false, 1);
  const emoji = text.word(foo, 'w', true, 1);
  assert.equal(text.text(beta, text.word(beta, 'e', false, 1), false), 'βeta');
  assert.equal(text.text(hyphen, hyphen, false), '-');
  assert.equal(text.text(foo, text.word(foo, 'e', true, 1), false), 'foo-bar');
  assert.equal(text.text(emoji, emoji, false), '👩‍💻');
  assert.deepEqual(text.word(text.firstNonblank(2), 'b', true, 1), emoji);
  assert.equal(text.columns(emoji)[1] - text.columns(emoji)[0], 2);
});

test('the Vim frame softens transcript colors and mutes the dock more strongly', async () => {
  const { setCapabilityOverrides } = await load('pi-tui/dist/index.js');
  const { initTheme } = await load('pi-coding-agent/dist/modes/interactive/theme/theme.js');
  const { paintVimFrame } = await load('pi-coding-agent/dist/modes/interactive/vim-dock.js');
  setCapabilityOverrides({ trueColor: true });
  initTheme('dark', false);
  const editor = {};
  const width = 54;
  const transcript = '\x1b[38;2;255;0;0mred\x1b[0m and \x1b[38;2;0;255;0mgreen\x1b[0m';
  const screen = [transcript, ' EXECUTE · PAIR'.padEnd(width - 5) + 'Ready', ' draft',
    ' \x1b[2;38;5;11mGPT\x1b[0m · \x1b[2;38;5;9mxhigh\x1b[0m'];
  const readyColumn = screen[1].indexOf('Ready');
  const clip = (y, height) => ({ x: 0, y, width, height });
  const dock = { clip: clip(1, 3), children: [{ component: editor, clip: clip(1, 2) }] };
  const primaryScrollView = { scrollTop: 0 };
  const view = { scrollView: primaryScrollView, rect: clip(0, 1), clip: clip(0, 1), children: [] };
  paintVimFrame(screen, { width, primaryScrollView, root: { children: [view, dock] } }, editor, 'NORMAL');
  const status = stripVTControlCharacters(screen[1]);
  assert.match(status, /^ EXECUTE · PAIR  +NORMAL/);
  assert.equal(status.indexOf('Ready'), readyColumn);
  assert.equal(stripVTControlCharacters(screen[0]), stripVTControlCharacters(transcript));
  assert.notEqual(screen[0], transcript);
  assert.doesNotMatch(screen[3], /\x1b\[2m/, 'terminal faint must not vary by footer field');
  const color = (row, text) => [...screen[row].slice(0, screen[row].indexOf(text)).matchAll(/\x1b\[38;2;(\d+);(\d+);(\d+)m/g)]
    .at(-1).slice(1).map(Number);
  const gpt = color(3, 'GPT');
  const red = color(0, 'red');
  const green = color(0, 'green');
  assert.ok(color(3, 'xhigh').every((channel, i) => Math.abs(channel - gpt[i]) < 20));
  assert.ok(red.every(channel => channel === red[0]) && green.every(channel => channel === green[0]));
  assert.ok(Math.abs(red[0] - green[0]) < 25);
  assert.ok(red.reduce((sum, n) => sum + n, 0) > gpt.reduce((sum, n) => sum + n, 0) + 60);
});

test('an open block retains its syntax and backgrounds while neighboring rows are monochrome', async () => {
  const { setCapabilityOverrides } = await load('pi-tui/dist/index.js');
  const { initTheme } = await load('pi-coding-agent/dist/modes/interactive/theme/theme.js');
  const { paintVimFrame } = await load('pi-coding-agent/dist/modes/interactive/vim-dock.js');
  setCapabilityOverrides({ trueColor: true });
  initTheme('dark', false);
  const syntax = '\x1b[38;2;35;190;105mconst value\x1b[39m';
  const diff = '\x1b[48;2;17;63;29m+\x1b[38;2;137;220;99mvalue\x1b[0m';
  const original = ['untouched', syntax, syntax, diff, diff, 'untouched'];
  const screen = [...original];
  const viewport = { scrollTop: 12 };
  const rect = { x: 0, y: 1, width: 30, height: 4 };
  const view = { scrollView: viewport, rect, clip: rect, children: [] };
  const frame = { width: 30, primaryScrollView: viewport, root: { children: [view] } };
  const editor = {};
  paintVimFrame(screen, frame, editor, 'NORMAL', [13, 15]);
  assert.equal(screen[2], syntax);
  assert.equal(screen[3], diff);
  assert.notEqual(screen[1], syntax);
  assert.notEqual(screen[4], diff);
  assert.equal(screen[0], original[0]);
  assert.equal(screen[5], original[5]);
  const closed = [...original];
  paintVimFrame(closed, frame, editor, 'NORMAL');
  assert.equal(closed[2], screen[1]);
  assert.equal(closed[3], screen[4]);
});

test('colored two-digit labels stay on the left over tables and wrapped continuations', async () => {
  const { setCapabilityOverrides } = await load('pi-tui/dist/index.js');
  const { initTheme, theme } = await load('pi-coding-agent/dist/modes/interactive/theme/theme.js');
  const { AssistantMessageComponent } = await load('pi-coding-agent/dist/modes/interactive/components/assistant-message.js');
  const { VimTranscript } = await load('pi-coding-agent/dist/modes/interactive/vim-transcript.js');
  const { paintVimFrame } = await load('pi-coding-agent/dist/modes/interactive/vim-dock.js');
  setCapabilityOverrides({ trueColor: true });
  initTheme('dark', false);
  const block = new AssistantMessageComponent();
  const rows = ['Heading', ...Array(9).fill(' paragraph'), '│ data │ row │', 'wrapped continuation'];
  block.render = () => rows;
  const viewport = { scrollTop: 0, viewportHeight: rows.length, isFollowingEnd: false, scrollTo() {} };
  let chatRow = 0;
  const transcript = new VimTranscript(() => viewport, () => chatRow, () => {}, () => {}, () => {});
  transcript.addChild(block);
  const width = 30;
  transcript.render(width);
  assert.equal(transcript.enter(), true);
  transcript.focused = true;
  transcript.handleInput('\r');
  transcript.render(width);
  const screen = [...rows];
  const rect = { x: 0, y: 0, width, height: rows.length };
  const view = { scrollView: viewport, rect, clip: rect, children: [] };
  assert.deepEqual(transcript.openRows(), [0, rows.length]);
  const region = paintVimFrame(screen, { width, primaryScrollView: viewport, root: { children: [view] } }, {}, 'NORMAL', transcript.openRows());
  transcript.paintVisible(screen, width, region);
  assert.match(stripVTControlCharacters(screen[10]), /^10data │ row │/);
  assert.match(stripVTControlCharacters(screen[11]), /^11apped continuation/);
  assert.ok(screen[10].includes(theme.getFgAnsi('error').slice(2, -1)), 'the badge retains the theme accent');
  assert.equal(rows[10], '│ data │ row │', 'post-layout painting never edits the document text');
  chatRow = 4;
  assert.deepEqual(transcript.openRows(), [4, 4 + rows.length], 'the index follows the document offset');
  block.render = () => [...rows, 'new line'];
  transcript.render(width);
  assert.deepEqual(transcript.openRows(), [4, 5 + rows.length], 'the index is rebuilt when the layout changes');
});

test('a theme notification retries stale terminal colors once', async () => {
  const { InteractiveThemeController } = await load('pi-coding-agent/dist/modes/interactive/theme/theme-controller.js');
  const { theme } = await load('pi-coding-agent/dist/modes/interactive/theme/theme.js');
  const dark = { background: { r: 0, g: 43, b: 54 } };
  const light = { background: { r: 253, g: 246, b: 227 } };
  let reply = dark;
  let notify;
  let queries = 0;
  const ui = {
    onTerminalColorSchemeChange(callback) { notify = callback; return () => {}; },
    async queryTerminalColors() { queries++; return reply; },
    setTerminalColorSchemeNotifications() {}, invalidate() {}, requestRender() {},
  };
  const controller = new InteractiveThemeController(ui, {
    initialThemeSetting: 'light/dark', getSettingsManager: () => ({}),
    showError: assert.fail, onChanged() {},
  });
  try {
    controller.applyFromSettings();
    await controller.waitForTerminalColors();
    assert.equal(theme.name, 'dark');
    notify('light');
    await controller.waitForTerminalColors();
    assert.equal(theme.name, 'dark');
    assert.equal(queries, 2);
    reply = light;
    await delay(400);
    assert.equal(theme.name, 'light');
    assert.equal(queries, 3);
    reply = dark;
    notify('dark');
    await controller.waitForTerminalColors();
    assert.equal(theme.name, 'dark');
    await delay(400);
    assert.equal(queries, 4, 'a matching response does not need a retry');
    notify('light');
    await controller.waitForTerminalColors();
    controller.setThemeName('dark');
    await delay(400);
    assert.equal(queries, 5, 'disabling auto-sync cancels the retry');
  } finally {
    controller.dispose();
  }
});

test('opening a tool at the end of the fullscreen transcript reveals the start of its output', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'pi-tool-open-'));
  const socket = `pi-tool-open-${process.pid}`;
  const tmux = (...args) => execFileSync('tmux', ['-f', '/dev/null', '-L', socket, ...args], { encoding: 'utf8' });
  const text = text => ({ type: 'text', text });
  const header = 'status --short';
  const session = writeSession(directory, [
    { role: 'user', content: [text(Array.from({ length: 55 }, (_, i) => `Before ${i + 1}`).join('\n\n'))] },
    { role: 'assistant', api: 'openai-responses', provider: 'openai', model: 'gpt-5', stopReason: 'toolUse',
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      content: [{ type: 'toolCall', id: 'tool-open', name: 'bash', arguments: { command: "git --no-pager " + header } }] },
    { role: 'toolResult', toolCallId: 'tool-open', toolName: 'bash', isError: false,
      content: [text(Array.from({ length: 80 }, (_, i) => `output-row-${i + 1}`).join('\n'))] },
  ]);
  const agent = join(directory, 'agent');
  mkdirSync(agent);
  let pane;
  async function waitFor(condition) {
    const deadline = Date.now() + 8000;
    let frame;
    do {
      frame = tmux('capture-pane', '-p', '-t', pane);
      if (condition(frame)) return frame;
      await delay(40);
    } while (Date.now() < deadline);
    assert.fail(`Expected tool frame was not rendered:\n${frame}`);
  }
  const clickHeader = frame => {
    const lines = frame.split('\n');
    const row = lines.findIndex(line => line.includes(header));
    assert.notEqual(row, -1);
    const coords = `${lines[row].indexOf(header) + 1};${row + 1}`;
    tmux('send-keys', '-t', pane, '-l', `\x1b[<0;${coords}M\x1b[<0;${coords}m`);
  };
  const showsStart = frame => frame.includes(header) && /output-row-1\b/.test(frame);
  try {
    const extension = fileURLToPath(new URL('../extensions/compact-tools.ts', import.meta.url));
    pane = tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-c', directory, '-x', '100', '-y', '36',
      '-e', `PI_CODING_AGENT_DIR=${agent}`, process.env.PI_TEST_BIN,
      '--offline', '--no-extensions', '-e', extension, '--no-skills', '--no-mcp', '--tui-mode', 'fullscreen', '--session', session).trim();
    const collapsed = frame => frame.includes('git ' + header) && frame.includes('↑1 ↓1') && !frame.includes('output-row-');
    const commandOnly = frame => frame.includes('git --no-pager ' + header) && !frame.includes('output-row-');
    await waitFor(collapsed);
    await delay(200); // The startup warnings can change the scroll offset after the first frame.
    const initial = await waitFor(collapsed);
    const rowOf = frame => frame.split('\n').findIndex(line => line.includes(header));
    clickHeader(initial);
    clickHeader(await waitFor(commandOnly));
    const opened = await waitFor(showsStart);
    assert.doesNotMatch(opened, /output-row-80/);
    clickHeader(opened);
    await waitFor(frame => collapsed(frame) && rowOf(frame) === rowOf(initial));
    tmux('send-keys', '-t', pane, 'C-o');
    await waitFor(frame => frame.includes('output-row-80'));
    tmux('send-keys', '-t', pane, 'C-o');
    clickHeader(await waitFor(collapsed));
    clickHeader(await waitFor(commandOnly));
    await waitFor(showsStart);
    tmux('send-keys', '-t', pane, '-l', '\x1b[<65;5;10M'.repeat(24));
    const pinned = await waitFor(frame => rowOf(frame) === 0 && frame.includes('git ' + header) && /output-row-\d\d/.test(frame));
    assert.doesNotMatch(pinned, /--no-pager/);
    clickHeader(pinned);
    await waitFor(collapsed);
    tmux('send-keys', '-t', pane, 'C-o');
    await waitFor(frame => frame.includes('output-row-80'));
    tmux('send-keys', '-t', pane, 'C-o');
    await waitFor(collapsed);
    tmux('send-keys', '-t', pane, 'Escape');
    await waitFor(frame => frame.includes('NORMAL'));
    tmux('send-keys', '-t', pane, 'Right');
    await waitFor(commandOnly);
    tmux('send-keys', '-t', pane, 'Right');
    await waitFor(showsStart);
    tmux('send-keys', '-t', pane, 'Left');
    await waitFor(collapsed);
    tmux('send-keys', '-t', pane, 'Enter');
    const keyed = await waitFor(showsStart);
    assert.doesNotMatch(keyed, /output-row-80/);
    tmux('resize-window', '-t', pane, '-x', '40', '-y', '20');
    tmux('send-keys', '-t', pane, '4', '0', 'j');
    const scrolled = await waitFor(frame => rowOf(frame) === 0 && frame.includes('output-row-35'));
    assert.doesNotMatch(scrolled, /--no-pager/);
    tmux('send-keys', '-t', pane, 'v');
    await waitFor(frame => frame.includes('VISUAL') && !frame.includes(header));
    tmux('send-keys', '-t', pane, 'v');
    clickHeader(await waitFor(frame => rowOf(frame) === 0 && frame.includes('NORMAL')));
    await waitFor(frame => frame.includes('git ' + header) && !frame.includes('output-row-'));
  } finally {
    try { tmux('kill-server'); } catch {}
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the folded status editor frees two rows and Jump to latest uses the existing gap', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'pi-frame-fold-'));
  const socket = `pi-frame-fold-${process.pid}`;
  const tmux = (...args) => execFileSync('tmux', ['-f', '/dev/null', '-L', socket, ...args], { encoding: 'utf8' });
  const agent = join(directory, '.pi', 'agent');
  let pane;
  const send = (...keys) => tmux('send-keys', '-t', pane, ...keys);
  async function waitFor(condition) {
    const deadline = Date.now() + 8000;
    let frame;
    do {
      frame = tmux('capture-pane', '-p', '-t', pane);
      if (condition(frame)) return frame;
      await delay(40);
    } while (Date.now() < deadline);
    assert.fail(`Unexpected editor frame:\n${frame}`);
  }
  const row = (frame, text) => frame.split('\n').findIndex(line => line.includes(text)) + 1;
  const click = y => {
    assert.ok(y > 0);
    send('-l', `\x1b[<0;6;${y}M\x1b[<0;6;${y}m`);
  };
  const open = frame => frame.includes('╭─') && frame.includes('╰─');
  const editorRow = frame => row(frame, 'Pane fixture') - 1;
  const folded = frame => !open(frame) && frame.split('\n')[editorRow(frame) - 1]?.includes('─'.repeat(12));
  try {
    mkdirSync(join(agent, 'bin'), { recursive: true });
    symlinkSync(process.env.PI_TEST_STATUSLINE ?? join(homedir(), '.pi', 'agent', 'bin', 'solarized-statusline'),
      join(agent, 'bin', 'solarized-statusline'));
    writeFileSync(join(agent, 'keybindings.json'), readFileSync(new URL('../keybindings.json', import.meta.url)));
    const extension = fileURLToPath(new URL('../extensions/solarized-status.ts', import.meta.url));
    const provider = fileURLToPath(new URL('../bench/pane-provider.ts', import.meta.url));
    pane = tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-c', directory, '-x', '36', '-y', '26',
      '-e', `HOME=${directory}`, '-e', `PI_CODING_AGENT_DIR=${agent}`, process.env.PI_TEST_BIN,
      '--offline', '--no-extensions', '-e', extension, '-e', provider, '--model', 'pane-fixture/local',
      '--no-skills', '--no-mcp', '--tui-mode', 'fullscreen', '--session', createSession(directory)).trim();
    const initial = await waitFor(frame => folded(frame) && frame.includes('Second paragraph.') && frame.includes('Pane fixture'));
    assert.doesNotMatch(initial, /Pane fixture .*%|Ready/);
    send('-l', 'x');
    const expanded = await waitFor(frame => open(frame) && frame.includes('│ x'));
    assert.equal(row(initial, 'Second paragraph.'), row(expanded, 'Second paragraph.') + 2);
    send('BSpace');
    const narrow = await waitFor(folded);
    assert.equal(row(narrow, 'Second paragraph.'), row(initial, 'Second paragraph.'));
    send('-l', '\x1b[<64;5;4M');
    const scrolled = await waitFor(frame => folded(frame) && row(frame, 'Answer:') > row(narrow, 'Answer:'));
    const label = 'Jump to latest ↓';
    const y = row(scrolled, label);
    assert.equal(y, editorRow(scrolled) - 1, scrolled);
    assert.equal(scrolled.split('\n')[y - 1], label.padStart(36));
    assert.equal(editorRow(scrolled), editorRow(narrow));
    assert.equal(narrow.split('\n')[y - 1].trim(), '');
    const styled = () => tmux('capture-pane', '-e', '-p', '-t', pane).split('\n')[y - 1];
    const muted = styled();
    send('-l', '\x1b[<35;35;' + y + 'M');
    await waitFor(frame => frame.includes(label) && styled() !== muted);
    send('-l', '\x1b[<35;1;' + y + 'M');
    await waitFor(frame => frame.includes(label) && styled() === muted);
    send('-l', '\x1b[<0;36;' + y + 'M\x1b[<0;36;' + y + 'm');
    await waitFor(frame => !frame.includes(label) && row(frame, 'Answer:') === row(initial, 'Answer:'));
    send('-l', '\x1b[<64;5;4M');
    const again = await waitFor(frame => folded(frame) && frame.includes(label));
    click(editorRow(again));
    send('-l', 'x');
    const restored = await waitFor(frame => open(frame) && frame.includes('│ x'));
    assert.equal(row(restored, 'Answer:'), row(again, 'Answer:'));
    send('BSpace', 'C-End');
    await waitFor(frame => folded(frame) && row(frame, 'Answer:') === row(initial, 'Answer:') && !frame.includes('Jump to latest'));
    send('Escape');
    await waitFor(frame => folded(frame) && frame.includes('NORMAL'));
    send('v');
    await waitFor(frame => folded(frame) && frame.includes('VISUAL'));
    send('i');
    await waitFor(frame => folded(frame) && !frame.includes('VISUAL') && !frame.includes('NORMAL'));
    send('Escape');
    click(editorRow(await waitFor(frame => folded(frame) && frame.includes('NORMAL'))));
    await waitFor(frame => folded(frame) && !frame.includes('NORMAL') && frame.includes('Second paragraph.'));
    send('-l', '\x1b[<64;5;4M');
    await waitFor(frame => frame.includes(label));
    tmux('resize-window', '-t', pane, '-x', '15');
    const arrow = '↓'.padStart(15);
    const tiny = await waitFor(frame => frame.split('\n').includes(arrow));
    const arrowRow = row(tiny, arrow);
    send('-l', '\x1b[<0;15;' + arrowRow + 'M\x1b[<0;15;' + arrowRow + 'm');
    await waitFor(frame => !frame.includes(arrow) && frame.includes('paragraph.'));
    tmux('resize-window', '-t', pane, '-x', '115');
    await waitFor(frame => folded(frame) && frame.split('\n')[editorRow(frame) - 1].includes('─'.repeat(100)));
    send('-l', 'draft');
    const draft = await waitFor(frame => open(frame) && frame.includes('│ draft'));
    click(row(draft, 'Second paragraph.'));
    send('Escape');
    await waitFor(frame => open(frame) && frame.includes('NORMAL') && frame.includes('│ draft'));
    send('i');
    send('C-u');
    send('-l', '/reload');
    send('Enter');
    await waitFor(frame => folded(frame) && /[Rr]eloaded/.test(frame));
  } finally {
    try { tmux('kill-server'); } catch {}
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Escape enters Vim during an active response and Ctrl+C still interrupts', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'pi-vim-stream-'));
  const socket = 'pi-vim-stream-' + process.pid;
  const tmux = (...args) => execFileSync('tmux', ['-f', '/dev/null', '-L', socket, ...args], { encoding: 'utf8' });
  const agent = join(directory, 'agent');
  const traceFile = join(directory, 'trace');
  mkdirSync(agent);
  writeFileSync(traceFile, '');
  writeFileSync(join(agent, 'keybindings.json'), readFileSync(new URL('../keybindings.json', import.meta.url)));
  const provider = fileURLToPath(new URL('../bench/pane-provider.ts', import.meta.url));
  const testPrompt = 'LATENCY_CHILD_1';
  const trace = () => readFileSync(traceFile, 'utf8');
  const ticks = () => trace().split('tick ' + testPrompt).length - 1;
  const stillStreaming = () => !trace().includes('end ' + testPrompt);
  let pane;
  const send = (...keys) => tmux('send-keys', '-t', pane, ...keys);
  async function waitFor(condition) {
    const deadline = Date.now() + 8000;
    let frame;
    do {
      frame = tmux('capture-pane', '-p', '-t', pane);
      if (condition(frame)) return frame;
      await delay(40);
    } while (Date.now() < deadline);
    assert.fail('Unexpected frame:\n' + frame + '\nTrace:\n' + trace());
  }
  try {
    pane = tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-c', directory, '-x', '100', '-y', '36',
      '-e', 'HOME=' + directory, '-e', 'PI_CODING_AGENT_DIR=' + agent, '-e', 'PANE_CHILDREN=0', process.env.PI_TEST_BIN,
      '--offline', '--no-extensions', '--no-approve', '-e', provider, '--no-skills', '--no-mcp', '--tui-mode', 'fullscreen',
      '--model', 'pane-fixture/local', '--session', createSession(directory)).trim();
    await waitFor(frame => frame.includes('Answer: alpha_beta'));
    send('-l', testPrompt);
    send('Enter');
    await waitFor(() => ticks() > 0);
    send('-l', 'keep the streaming draft');
    await waitFor(frame => frame.includes('keep the streaming draft'));
    send('Escape');
    await waitFor(frame => frame.includes('NORMAL'));
    const before = ticks();
    send('Up');
    await waitFor(frame => /▸.*Answer: alpha_beta/.test(frame) && ticks() > before);
    assert.ok(stillStreaming());
    send('C-c');
    await waitFor(frame => !stillStreaming() && !frame.includes('NORMAL') && frame.includes('keep the streaming draft'));
  } finally {
    try { tmux('kill-server'); } catch {}
    rmSync(directory, { recursive: true, force: true });
  }
});

test('fullscreen Vim navigation operates on the real transcript and preserves the prompt draft', async () => {
  assert.ok(process.env.PI_TEST_BIN, 'PI_TEST_BIN must point to the patched Pi executable');
  const directory = mkdtempSync(join(tmpdir(), 'pi-vim-'));
  const socket = `pi-vim-${process.pid}`;
  const tmux = (...args) => execFileSync('tmux', ['-f', '/dev/null', '-L', socket, ...args], { encoding: 'utf8' });
  let pane;
  const send = (...keys) => tmux('send-keys', '-t', pane, ...keys);
  const screen = (ansi = false) => tmux('capture-pane', '-p', ...(ansi ? ['-e'] : []), '-t', pane);
  const verifyClipboard = process.platform === 'linux' || process.env.PI_TEST_OSC52 === '1';
  async function waitFor(condition) {
    const deadline = Date.now() + 8000;
    let frame;
    do {
      frame = screen();
      if (condition(frame)) return frame;
      await delay(40);
    } while (Date.now() < deadline);
    assert.fail(`Expected frame was not rendered:\n${frame}`);
  }
  const marker = (prefix, path) => new RegExp(`^[ \\t]*${prefix}(?![0-9])[^\\n]*fixture-${path}\\.txt`, 'm');
  const answer = prefix => new RegExp(`^ *${prefix} *Answer:`, 'm');
  try {
    const session = createSession(directory);
    const agent = join(directory, 'agent');
    mkdirSync(agent);
    writeFileSync(join(agent, 'keybindings.json'), readFileSync(new URL('../keybindings.json', import.meta.url)));
    pane = tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-c', directory, '-x', '105', '-y', '42',
      '-e', `PI_CODING_AGENT_DIR=${agent}`, '-e', 'PI_CLIPBOARD_OSC52=1', process.env.PI_TEST_BIN,
      '--no-extensions', '--no-skills', '--no-mcp', '--tui-mode', 'fullscreen', '--session', session).trim();
    if (verifyClipboard) tmux('set-option', '-s', 'set-clipboard', 'on');
    tmux('set-option', '-w', '-t', pane, 'remain-on-exit', 'on');
    await waitFor(frame => frame.includes('output-11'));
    send('-l', 'keep this draft');
    send('-l', '\x1b[13;2u');
    send('-l', 'shift-enter line');
    send('C-j');
    send('-l', 'ctrl-j line');
    const insert = await waitFor(frame => /keep this draft[^\n]*\n *shift-enter line[^\n]*\n *ctrl-j line/.test(frame));
    const draftStyle = frame => frame.split('\n').find(line => line.includes('keep this draft'));
    const footerStyle = frame => frame.split('\n').find(line => line.includes('↑12 ↓12'));
    const insertDock = screen(true);
    const header = frame => frame.split('\n').find(line => line.includes('fixture-11.txt'));
    assert.match(insert, /^ *─{90,} *\n +Answer: alpha_beta/m, 'restored answers reuse the leading spacer');
    const blockColumn = header(insert).indexOf('$');
    assert.ok(blockColumn >= 0 && blockColumn <= 1, 'the transcript uses its native left padding');
    const insertHeader = header(screen(true));
    const insertTitle = insertHeader.slice(insertHeader.indexOf('$'));
    send('C-c');
    await delay(100);
    assert.doesNotMatch(screen(), marker('▸', 11));
    send('Escape');
    await waitFor(frame => answer('▸').test(frame) && marker('1', 11).test(frame) && frame.includes('NORMAL'));
    const normalDock = screen(true);
    assert.notEqual(draftStyle(normalDock), draftStyle(insertDock), 'Escape mutes the draft immediately');
    assert.notEqual(footerStyle(normalDock), footerStyle(insertDock), 'Escape mutes the footer immediately');
    send('Right');
    await waitFor(frame => answer('│').test(frame));
    send('$', '0', '^', 'W', 'W', 'v', 'E');
    await waitFor(frame => answer('│').test(frame) && frame.includes('VISUAL'));
    if (verifyClipboard) {
      send('y');
      await waitFor(frame => answer('✓').test(frame));
      assert.equal(tmux('show-buffer'), 'cat-dog');
    }
    send('Left');
    await waitFor(frame => answer('▸').test(frame));
    send('Up');
    const normal = await waitFor(frame => marker('▸', 11).test(frame) && marker('1', 10).test(frame));
    assert.equal(header(normal).indexOf('$'), blockColumn);
    assert.doesNotMatch(normal, /^ +output-11 *$/m, 'tool output is hidden before entering');
    const selectedHeader = header(screen(true));
    assert.match(selectedHeader, /\x1b\[[\d;]*(?:4[0-7]|48;[25];[\d;]+)m[^\n]*▸/);
    assert.notEqual(selectedHeader.slice(selectedHeader.indexOf('$')), insertTitle);
    send('2', 'Up');
    await waitFor(frame => marker('▸', 9).test(frame) && marker('1', 10).test(frame) && marker('2', 11).test(frame));
    assert.doesNotMatch(screen(), /selected-output-|13 earlier lines/);
    send('Right');
    const opened = await waitFor(frame => marker('│', 9).test(frame) && frame.includes('selected-output-1'));
    assert.doesNotMatch(opened, /^ +output-(?:10|11) *$/m, 'only the entered call exposes its output');
    send('2', 'Down');
    const details = await waitFor(frame => /^ *│ *selected-output-1\b/m.test(frame));
    assert.match(details, /^10elected-output-11\b/m, 'two-digit badges stay pinned to the left');
    send('V', 'Down');
    await waitFor(frame => /^ *│ *selected-output-2\b/m.test(frame) && frame.includes('VISUAL'));
    assert.equal(draftStyle(screen(true)), draftStyle(normalDock), 'the draft stays muted in VISUAL');
    if (verifyClipboard) {
      send('y');
      await waitFor(frame => /^ *✓ *selected-output-2\b/m.test(frame));
      assert.equal(tmux('show-buffer').trim().replace(/^ +/gm, ''), 'selected-output-1\nselected-output-2');
    }
    send('Left');
    await waitFor(frame => marker('▸', 9).test(frame) && !frame.includes('selected-output-') && frame.includes('NORMAL'));
    send('Enter');
    await waitFor(frame => marker('│', 9).test(frame));
    send('Escape');
    await waitFor(frame => marker('▸', 9).test(frame) && !frame.includes('selected-output-'));
    send('2', 'C-u');
    const scrolled = await waitFor(frame => /^ *▸[^\n]*fixture-[2-8]\.txt/m.test(frame));
    const pageAnchor = Number(scrolled.match(/^ *▸[^\n]*fixture-([2-8])\.txt/m)[1]);
    send('Up');
    await waitFor(frame => marker('▸', pageAnchor - 1).test(frame));
    send('C-a');
    const start = await waitFor(frame => frame.includes('shell-fixture') && /^ *▸[^\n]*fixture-[1-4]\.txt/m.test(frame));
    assert.doesNotMatch(start, /recorded-shell-output/, 'direct shell output is hidden too');
    assert.match(start, /v\d+\.\d+\.\d+\/cosm/);
    const selectedAtTop = Number(start.match(/^ *▸[^\n]*fixture-([1-4])\.txt/m)[1]);
    send(String(9 - selectedAtTop), 'Down');
    const down = await waitFor(frame => marker('▸', 9).test(frame));
    assert.ok(down.split('\n').findIndex(line => marker('▸', 9).test(line)) >= 30, 'downward jump reveals the item at the bottom edge');
    send('i');
    await waitFor(frame => frame.includes('keep this draft') && !frame.includes('NORMAL') && /^ +output-11 *$/m.test(frame));
    assert.equal(draftStyle(screen(true)), draftStyle(insertDock), 'leaving Vim restores the original draft colors');
    send('Escape');
    await waitFor(frame => answer('▸').test(frame));
    const paneStatus = () => tmux('display-message', '-p', '-t', pane, '#{pane_dead}:#{pane_dead_status}').trim();
    send('C-c');
    await waitFor(frame => frame.includes('keep this draft') && !frame.includes('▸'));
    await delay(700);
    send('C-c');
    await delay(700);
    assert.equal(paneStatus().split(':')[0], '0', 'single and spaced interrupts do not quit');
    send('C-c', 'C-c');
    const deadline = Date.now() + 5000;
    while (!paneStatus().startsWith('1:') && Date.now() < deadline) await delay(40);
    assert.equal(paneStatus(), '1:0', 'two quick interrupts exit gracefully');
  } finally {
    try { tmux('kill-server'); } catch {}
    rmSync(directory, { recursive: true, force: true });
  }
});
