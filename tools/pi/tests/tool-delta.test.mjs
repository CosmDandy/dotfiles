import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const modules = process.env.PI_TEST_MODULES ?? join(dirname(dirname(process.env.PI_TEST_BIN)), 'lib/pi/node_modules');
const interactive = name => import(pathToFileURL(join(modules, '@earendil-works/pi-coding-agent/dist/modes/interactive', `${name}.js`)));
const { InteractiveMode } = await interactive('interactive-mode');
const { initTheme } = await interactive('theme/theme');
initTheme('dark', false);

const call = (id, command = id) => ({ type: 'toolCall', id, name: 'fixture', arguments: { command } });
const message = content => ({ role: 'assistant', content, stopReason: 'toolUse' });
const noop = () => {};

async function fixture(content) {
  const cards = [];
  const progress = [];
  const counts = { updateArgs: 0, updateDisplay: 0 };
  const mode = Object.assign(Object.create(InteractiveMode.prototype), {
    isInitialized: true, footer: { invalidate: noop }, programStatus: { handleEvent: noop },
    runtimeHost: { session: { retryAttempt: 0, sessionManager: { getCwd: process.cwd },
      settingsManager: { getShowImages: () => false, getImageWidthCells: () => 60 } } },
    ui: { requestRender: noop }, streamingComponent: { updateContent: noop }, pendingTools: new Map(),
    outputPad: 0, toolOutputExpanded: false, getRegisteredToolDefinition: noop,
    maybeShowThinkingDropNotice: noop, maybeShowCacheMissNotice: noop, maybeSuggestBugReport: noop,
    maybeShowInstallChangeWarning: noop,
    chatContainer: { addChild(card) {
      cards.push(card);
      for (const key of Object.keys(counts)) {
        const original = card[key].bind(card);
        card[key] = (...args) => { counts[key]++; return original(...args); };
      }
      const update = card.updateResult.bind(card);
      card.updateResult = (result, partial = false) => {
        progress.push([card.toolCallId, partial, result]);
        update(result, partial);
      };
    } },
  });
  const send = event => mode.handleEvent(event);
  const update = (index, type = 'toolcall_delta', partial = content) => send({ type: 'message_update',
    message: message(content), assistantMessageEvent: { type, contentIndex: index, partial: message(partial), delta: 'x' } });
  await update(0, 'toolcall_start');
  const render = () => cards.flatMap(card => card.render(112));
  render();
  counts.updateArgs = counts.updateDisplay = 0;
  return { cards, counts, send, update, render, progress, mode };
}

async function replay(size, full) {
  const content = Array.from({ length: size }, (_, i) => call(String(i), 'x'.repeat(1024)));
  const { update, render, counts } = await fixture(content);
  const frames = [];
  for (let frame = 0; frame < 61; frame++) {
    for (let j = 0; j < 4; j++) {
      const index = (frame + 1) % size;
      content[index].arguments = { command: `${frame}:${j} 界 ${'x'.repeat(1024)}` };
      await update(index, full ? 'toolcall_end' : 'toolcall_delta');
    }
    frames.push(render());
  }
  return { frames, counts };
}

for (const size of [1, 16]) test(`delta frames match full scans for ${size} calls`, async () => {
  const full = await replay(size, true);
  const fast = await replay(size, false);
  assert.deepEqual(fast.frames, full.frames);
  assert.notDeepEqual(fast.frames[0], fast.frames[1]);
  assert.deepEqual(full.counts, { updateArgs: 244 * size, updateDisplay: 61 * size });
  assert.deepEqual(fast.counts, { updateArgs: 244, updateDisplay: 61 });
});

test('ambiguous and non-delta events still visit the entire message in order', async () => {
  const content = [call('a'), { type: 'text', text: '界' }, call('b')];
  const { counts, update, cards } = await fixture(content);
  async function full(...args) {
    counts.updateArgs = 0;
    await update(...args);
    assert.equal(counts.updateArgs, 2);
  }
  for (const index of [undefined, -1, 1, 1.5, 3, '2']) await full(index);
  for (const type of ['toolcall_start', 'toolcall_end', 'text_delta']) await full(2, type);
  await full(2, 'toolcall_delta', [content[0], content[1], call('other')]);
  content[0].arguments = { command: 'changed too' };
  await full(2);
  assert.equal(cards[0].args.command, 'changed too');
  content.push(call('c'));
  await full(2);
  assert.deepEqual(cards.map(card => card.toolCallId), ['a', 'b', 'c']);
  content.push(call('b', 'last'));
  counts.updateArgs = 0;
  await update(2);
  assert.equal(counts.updateArgs, 4);
  assert.equal(cards[1].args.command, 'last');
});

test('changed index identity, missing cards and a truncated finish never start execution', async () => {
  const content = [call('a'), call('b')];
  const { mode, cards, counts, update, send } = await fixture(content);
  mode.streamingMessage = message([content[1], content[0]]);
  await update(1);
  assert.equal(counts.updateArgs, 2);
  counts.updateArgs = 0;
  content.push(call('c'));
  await update(2);
  assert.equal(counts.updateArgs, 2);
  assert.equal(cards.length, 3);
  await send({ type: 'message_end', message: { ...message(content), stopReason: 'length' } });
  assert.ok(cards.every(card => !card.executionStarted));
  assert.equal(mode.streamingMessage, undefined);
});

test('final arguments precede completion; interleaved progress, failures and late events retain order', async () => {
  const content = [call('a'), call('b')];
  const { send, cards, mode, progress } = await fixture(content);
  const final = [call('a', 'replacement'), call('b')];
  const complete = cards[0].setArgsComplete.bind(cards[0]);
  cards[0].setArgsComplete = () => { assert.equal(cards[0].args.command, 'replacement'); complete(); };
  await send({ type: 'message_end', message: message(final) });
  assert.ok(cards.every(card => card.argsComplete));
  assert.equal(mode.streamingComponent, undefined);
  const execute = (phase, toolCallId, extra) => send({ type: `tool_execution_${phase}`, toolCallId, toolName: 'fixture', ...extra });
  for (const id of ['a', 'b']) await execute('start', id);
  await execute('start', 'child', { parentToolCallId: 'a' });
  assert.equal(cards.length, 2);
  assert.ok(cards.every(card => card.executionStarted));
  const result = text => ({ content: [{ type: 'text', text }] });
  for (const id of ['a', 'b', 'a', 'child']) await execute('update', id, { partialResult: result(id) });
  await execute('end', 'b', { result: result('failed'), isError: true, durationMs: 7 });
  await execute('update', 'b', { partialResult: result('late') });
  await execute('end', 'a', { result: result('done'), isError: false, durationMs: 9 });
  assert.deepEqual(progress, [
    ...['a', 'b', 'a'].map(id => [id, true, { ...result(id), isError: false }]),
    ['b', false, { ...result('failed'), isError: true, durationMs: 7 }],
    ['a', false, { ...result('done'), isError: false, durationMs: 9 }],
  ]);
  assert.equal(mode.pendingTools.size, 0);
});

for (const stopReason of ['aborted', 'error']) test(`${stopReason} clears every pending card`, async () => {
  const content = [call('a'), call('b')];
  const { send, update, mode, cards, progress } = await fixture(content);
  await update(1);
  await send({ type: 'message_end', message: { ...message(content), stopReason } });
  assert.equal(mode.pendingTools.size, 0);
  assert.equal(mode.streamingMessage, undefined);
  assert.ok(cards.every(card => !card.argsComplete && !card.executionStarted));
  assert.deepEqual(progress.map(([id, partial, result]) => [id, partial, result.isError]), [['a', false, true], ['b', false, true]]);
});
