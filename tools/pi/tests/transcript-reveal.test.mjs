import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const modules = process.env.PI_TEST_MODULES ?? join(dirname(dirname(process.env.PI_TEST_BIN)), 'lib/pi/node_modules');
const load = path => import(pathToFileURL(join(modules, '@earendil-works', path)));
const interactive = path => load(`pi-coding-agent/dist/modes/interactive/${path}.js`);
const { Container, Spacer, TuiAltScreen } = await load('pi-tui/dist/index.js');
const { AssistantMessageComponent } = await interactive('components/assistant-message');
const { BashExecutionComponent } = await interactive('components/bash-execution');
const { createChatViewport } = await interactive('chat-viewport');
const { paintVimFrame } = await interactive('vim-dock');
const { VimTranscript } = await interactive('vim-transcript');
const { initTheme } = await interactive('theme/theme');
initTheme('dark', false);

async function replay(deferred) {
  const term = { columns: 64, rows: 24, start(fn) { this.input = fn; }, stop() {}, hideCursor() {}, showCursor() {}, write() {} };
  const ui = new TuiAltScreen(term);
  const document = new Container();
  const editor = new Container();
  const { transcript, root } = createChatViewport({ document, editor, pendingMessages: new Container(),
    status: new Container(), footer: new Container() });
  const chat = new VimTranscript(() => transcript, () => document.getRenderedChildRow(chat),
    () => ui.requestRender(), () => ui.setFocus(editor), assert.fail);
  if (deferred) chat.prepareViewRender = undefined;
  document.addChild(new Spacer(2));
  document.addChild(chat);
  const message = text => ({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] });
  for (let i = 0; i < 80; i++) chat.addChild(new AssistantMessageComponent(message(`Reply ${i} 界`)));
  const tool = new BashExecutionComponent('echo test', ui);
  tool.appendOutput('tool row\n'.repeat(50));
  tool.setComplete(0, false);
  chat.addChild(tool);
  let frames = 0;
  let renders = 0;
  const render = chat.render.bind(chat);
  chat.render = width => { renders++; return render(width); };
  ui.decorateFrame = (screen, layout) => {
    frames++;
    chat.updatePromptFolds();
    if (chat.mode) chat.paintVisible(screen, layout.width, paintVimFrame(screen, layout, editor, chat.mode, chat.openRows()));
  };
  const states = [];
  async function step(keys, change, expected) {
    frames = renders = 0;
    const before = transcript.scrollTop;
    for (const key of keys) term.input(key);
    change?.();
    await setImmediate();
    for (let i = 0; ui.renderRequested && i < 10; i++) await setTimeout(20);
    assert.ok(!ui.renderRequested && frames > 0);
    if (expected) {
      assert.notEqual(transcript.scrollTop, before, keys);
      assert.equal(frames, deferred ? 2 : expected, keys);
      if (expected === 1) assert.equal(renders, 0, keys);
    }
    states.push({ keys, screen: [...ui.getScreenLines()], top: transcript.scrollTop,
      selected: chat.children.indexOf(chat.selected), anchor: chat.children.indexOf(chat.anchor), mode: chat.mode });
  }
  ui.setLayoutRoot(root);
  ui.start();
  try {
    ui.renderNow();
    assert.ok(chat.enter());
    ui.setFocus(chat);
    ui.renderNow();
    await setImmediate();
    await step('12k', undefined, 1);
    await step('k', undefined, 1);
    await step('kkk');
    await step('v');
    await step('14k', undefined, 1);
    await step('16j', undefined, 1);
    await step('18k', () => { term.rows += 3; }, 2);
    await step('12k', () => { term.columns -= 10; }, 2);
    await step('12k', () => { editor.addChild(new Spacer(6)); ui.requestDockRender(); }, 2);
    await step('10k', () => {
      chat.children[0].updateContent(message('Streamed reply '.repeat(24)));
      ui.requestRender();
    }, 2);
    chat.children.splice(1, 1, new AssistantMessageComponent(message('Replacement '.repeat(24))));
    ui.requestRender();
    await step('6k', undefined, 2);
    await step('j', () => { ui.setFocus(editor); ui.requestRender(); });
    await step('', () => { ui.setFocus(chat); ui.requestRender(); });
    await step('99j', undefined, 1);
    await step('\r');
    assert.ok(tool.isExpanded);
    await step('\x1b');
    assert.ok(!tool.isExpanded);
    const scrollTo = transcript.scrollTo.bind(transcript);
    transcript.scrollTo = (...args) => { scrollTo(...args); ui.requestRender(); };
    await step('20k', undefined, 2);
    assert.equal(renders, 1);
    return states;
  } finally {
    ui.stop({ preserveScreen: true });
  }
}

test('coalesced Vim reveals cross an unchanged viewport in one cached frame and match deferred screens', async () => {
  assert.deepEqual(await replay(false), await replay(true));
});
