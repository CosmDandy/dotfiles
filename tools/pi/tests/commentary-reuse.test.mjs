import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const modules = process.env.PI_TEST_MODULES ?? join(dirname(dirname(process.env.PI_TEST_BIN)), 'lib/pi/node_modules');
async function load(root) {
  const dist = name => import(pathToFileURL(join(root, '@earendil-works', name)));
  const interactive = name => dist(`pi-coding-agent/dist/modes/interactive/${name}.js`);
  const { AssistantMessageComponent } = await interactive('components/assistant-message');
  const { initTheme } = await interactive('theme/theme');
  const { getCopyRow } = await dist('pi-tui/dist/copy-rows.js');
  initTheme('dark', false);
  return { AssistantMessageComponent, initTheme, getCopyRow };
}
const { AssistantMessageComponent, initTheme, getCopyRow } = await load(modules);
const text = value => ({ type: 'text', text: value, textSignature: '{"v":1,"phase":"commentary"}' });
const message = (...content) => ({ role: 'assistant', content, stopReason: 'stop' });
const copy = lines => lines.map((_, i) => getCopyRow(lines, i));

test('stream decorations match cold rows, zones and copy metadata across transforms and layout changes', () => {
  let prefix = 'prefix';
  let padding = 1;
  const transform = (body, ctx) => `${prefix}\n\n${body}\n\n${ctx.isStreaming ? 'stream' : 'done'}`;
  const create = () => {
    const component = new AssistantMessageComponent(undefined, false, undefined, undefined, padding, [transform]);
    component.afterTools = true;
    return component;
  };
  const live = create();
  const check = (input, width, streaming = true) => {
    const cold = create();
    cold.updateContent(input, streaming);
    live.updateContent(input, streaming);
    const expected = cold.render(width);
    const actual = live.render(width);
    assert.deepEqual(actual, expected);
    assert.deepEqual(copy(actual), copy(expected));
    assert.deepEqual(live.undecoratedLines, cold.undecoratedLines);
    assert.equal(live.render(width), actual);
    return actual;
  };
  const head = text('**bold** [界👩‍💻é](https://example.invalid)\n\n```js\nconst x = 1;\n```');
  const input = message(head, { type: 'thinking', thinking: 'hidden?' }, text('tail'));
  const first = check(input, 52);
  assert.match(first.join(''), /┃/);
  assert.match(first.at(-1), /^\x1b\]133;B\x07\x1b\]133;C\x07/);
  prefix = 'two\n\nparagraphs';
  check(message(head, text('tail grows'), { type: 'toolCall' }), 52);
  for (const width of [21, 1, 52]) check(input, width);
  padding = 3;
  live.setOutputPad(padding);
  const dark = check(input, 52);
  initTheme('light', false);
  live.invalidate();
  assert.notDeepEqual(check(input, 52), dark);
  initTheme('dark', false);
  live.invalidate();
  check(message(head, { type: 'text', text: 'answer' }), 52, false);
  assert.equal(live.commentaryFrame, undefined);
});

test('unchanged rows hit the previous frame only; completion drops it before render', () => {
  const live = new AssistantMessageComponent();
  const body = Array.from({ length: 300 }, (_, i) => `paragraph ${i}`).join('\n\n');
  live.updateContent(message(text(body)), true);
  live.render(80);
  const previous = live.commentaryFrame.rows;
  let hits = 0;
  previous.get = key => {
    if (previous.has(key)) hits++;
    return Map.prototype.get.call(previous, key);
  };
  live.updateContent(message(text(`${body}\n\nextra`)), true);
  const second = live.render(80);
  assert.equal(hits, second.length - 2);
  live.updateContent(message(text('small')), true);
  live.render(80);
  assert.equal(live.commentaryFrame.rows.size, 1);
  live.updateContent(message(text('small')), false);
  assert.equal(live.commentaryFrame, undefined);
  live.render(80);
  assert.equal(live.commentaryFrame, undefined);
});

const baseline = process.env.PI_COMMENTARY_BASELINE_MODULES;
test('paired 21 KB streaming commentary benchmark', { skip: !baseline }, async t => {
  const before = await load(baseline);
  const body = Array.from({ length: 300 }, (_, i) => `${String(i).padStart(3, '0')} **stream** ${'0123456789 '.repeat(5)}`).join('\n\n');
  const timings = [[], []];
  for (let round = 0; round < 6; round++) {
    const pair = [new before.AssistantMessageComponent(), new AssistantMessageComponent()];
    for (let frame = 0; frame < 21; frame++) {
      const input = message(text(`${body}tail${'x'.repeat(frame)}`));
      const output = [];
      for (const i of (round + frame) % 2 ? [0, 1] : [1, 0]) {
        const start = performance.now();
        pair[i].updateContent(input, true);
        output[i] = pair[i].render(100);
        if (round && frame) timings[i].push(performance.now() - start);
      }
      assert.deepEqual(output[1], output[0]);
    }
  }
  const medians = timings.map(values => values.sort((a, b) => a - b)[values.length >> 1].toFixed(3));
  t.diagnostic(`${body.length} bytes, 100 paired updates, median ms: baseline ${medians[0]}, candidate ${medians[1]}`);
});
