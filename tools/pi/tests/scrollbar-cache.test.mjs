import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const modules = process.env.PI_TEST_MODULES ?? join(dirname(dirname(process.env.PI_TEST_BIN)), 'lib/pi/node_modules');
const load = path => import(pathToFileURL(join(modules, '@earendil-works', path)));
const { ScrollView, TuiAltScreen } = await load('pi-tui/dist/index.js');
const { renderLayoutFrame } = await load('pi-tui/dist/layout.js');
const interactive = name => load(`pi-coding-agent/dist/modes/interactive/${name}.js`);
const { VimTranscript } = await interactive('vim-transcript');
const { AssistantMessageComponent } = await interactive('components/assistant-message');
const noop = () => {};
const component = lines => ({ invalidate: noop, render: () => lines });
const paint = (view, width, height, cache) => renderLayoutFrame(view, width, height, noop, undefined, cache).lines;

test('scrollbar hits reproduce uncached ANSI, OSC links, graphemes and backgrounds across scroll and resize', () => {
  const lines = Array.from({ length: 60 }, (_, i) =>
    `\x1b[48;2;1;2;3m\x1b]8;;https://example.invalid/${i}\x07${i}界👨‍👩‍👧‍👦éПривет\x1b]8;;\x1b\\\x1b[0m`);
  let color = 31;
  const style = text => `\x1b[${color}m${text}\x1b[39m`;
  const view = new ScrollView(component(lines), { scrollbar: 'always', scrollbarThumbStyle: style, scrollbarTrackStyle: style });
  let hits = 0;
  const cache = new class extends Map {
    get(key) {
      if (this.has(key)) hits++;
      return super.get(key);
    }
  }();
  const check = width => {
    const expected = paint(view, width, 6);
    assert.deepEqual(paint(view, width, 6, cache), expected);
    hits = 0;
    assert.deepEqual(paint(view, width, 6, cache), expected);
    assert.equal(hits, view.isScrollbarVisible ? 6 : 0);
    return expected;
  };
  check(5);
  view.setScrollbarActive(true);
  const always = check(5);
  view.setScrollbar('auto');
  assert.notDeepEqual(check(5), always);
  for (const width of [1, 3, 5, 6, 9, 112, 5]) {
    for (const top of [1, 2, 8, 54, 2, 0]) {
      view.scrollTo(top);
      assert.equal(view.scrollTop, top);
      check(width);
    }
  }
  color = 35;
  check(5);
  lines[0] = 'new 界';
  assert.match(check(5)[0], /^new /);
  view.setScrollbarActive(false);
  check(5);
  view.setScrollbar('hidden');
  check(5);
});

test('FIFO is bounded, skips images and oversized inputs and does not rewrite hits', () => {
  const lines = ['\x1b_Ga=T;AA==\x1b\\', '\x1b]1337;File=:AA==\x07', 'x'.repeat(4097)];
  lines.push('offscreen');
  const view = new ScrollView(component(lines), { scrollbar: 'auto' });
  const cache = new Map();
  paint(view, 8, 3);
  view.setScrollbarActive(true);
  paint(view, 8, 3, cache);
  assert.equal(cache.size, 0);
  lines[0] = 'y'.repeat(4096);
  paint(view, 8, 1, cache);
  assert.equal(cache.size, 1);
  const first = cache.keys().next().value;
  for (let i = 0; i < 255; i++) {
    lines[0] = String(i);
    paint(view, 8, 1, cache);
  }
  lines[0] = 'y'.repeat(4096);
  paint(view, 8, 1, cache);
  assert.equal(cache.keys().next().value, first);
  lines[0] = 'last';
  paint(view, 8, 1, cache);
  assert.equal(cache.size, 256);
  assert.ok(!cache.has(first));
});

test('renderer owns and clears its scrollbar entries on invalidation and transcript replacement', () => {
  const term = { columns: 12, rows: 3, start: noop, stop: noop, write: noop, hideCursor: noop, showCursor: noop };
  const ui = new TuiAltScreen(term);
  const other = new TuiAltScreen(term);
  ui.requestRender = noop;
  let invalidations = 0;
  const child = { render: () => ['first', 'second', 'third', 'last'], invalidate: () => invalidations++ };
  ui.setLayoutRoot(new ScrollView(child, { scrollbar: 'always' }));
  ui.start();
  try {
    const before = invalidations;
    for (const reset of ['invalidate', 'resetTextSelection', 'resetRenderState']) {
      ui.doRender();
      assert.ok(ui.scrollbarCache.size > 0);
      assert.equal(other.scrollbarCache.size, 0);
      ui[reset]();
      assert.equal(ui.scrollbarCache.size, 0);
    }
    assert.equal(invalidations, before + 1);
  } finally {
    ui.stop();
  }
});

test('position rebuilds validate mutated prefixes and recompute membership and offsets', () => {
  let offset = 2;
  const chat = new VimTranscript(noop, () => offset, noop, noop, assert.fail);
  const a = Object.create(AssistantMessageComponent.prototype);
  const b = Object.create(AssistantMessageComponent.prototype);
  const lines = [' ', '\x1b[31m\x1b[0m', '界'];
  const check = (first, rows = ['one']) => {
    chat.childLines = { children: [b, a], parts: [rows, lines] };
    const positions = chat.positions();
    assert.equal(positions.at(-1).first, first);
    assert.equal(positions.at(-1).row, offset + rows.length);
    assert.equal(chat.positionIndex(b), rows.length ? 0 : -1);
  };
  check(2);
  offset = 7;
  check(2, ['one', 'two']);
  lines[1] = 'now visible';
  check(1, []);
  lines[1] = '\x1b_Ga=T;AA==\x1b\\';
  check(2);
  lines.pop();
  check(0);
  lines.push(' ', 'new');
  check(3);
  lines[0] = 'first';
  check(0);
});
